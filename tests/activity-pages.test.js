const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture')
const { present } = require('../client/present')
const { copy } = require('../core/validate')
function screen(f, actor, options = {}, token) {
  return f.send(actor, 'view', { screen: { kind: 'home', ...options }, ...(token ? { token } : {}) })
    .view
}
test('native cards preserve badge and task decisions, including archived unfinished minutes, without sending role details', () => {
  const f = fixture()
  const token = f.open()
  const site = { config: f.config, images: {} }
  const compare = () => {
    for (const actor of ['admin', 'owner', 'member', 'publisher', 'newcomer', 'guest']) {
      const old = present(f.view(actor), site)
      const now = present(screen(f, actor), site)
      assert.equal(now.tasks, old.tasks)
      assert.equal(now.enrolled, old.enrolled)
      assert.equal(now.currentCount, old.currentCount)
      assert.equal(now.applications, old.applications)
      const tasks = screen(f, actor, { filter: 'task' }).events
      assert.deepEqual(
        tasks.map((e) => e.id).sort(),
        old.events
          .filter((e) => e.task)
          .map((e) => e.id)
          .sort(),
      )
      for (const row of now.events) {
        const full = old.events.find((e) => e.id === row.id)
        assert.equal(row.badge, full.badge)
        assert.equal(row.when, full.when)
        for (const key of [
          'shareToken',
          'roster',
          'reservations',
          'checkin',
          'successors',
          'ownerId',
          'candidates',
          'note',
          'substitutes',
        ])
          assert.equal(key in row, false)
      }
    }
  }
  compare()
  f.reserve(token)
  f.act('owner', 'start')
  compare()
  f.kickoff()
  f.act('owner', 'close')
  compare()
  const home = screen(f, 'owner')
  assert.ok(home.tasks > 0)
  assert.ok(!home.events.find((e) => e.id === f.family))
  assert.ok(screen(f, 'owner', { filter: 'task' }).events.some((e) => e.id === f.family))
})

test('event scope reauthorizes each read, never returns other events or inboxes and does not change write identity', () => {
  const f = fixture()
  const token = f.open()
  const focus = { kind: 'event', id: f.family }
  assert.deepEqual(screen(f, 'guest', focus).events, [])
  const invited = screen(f, 'guest', focus, token)
  assert.equal(invited.events.length, 1)
  assert.equal(invited.events[0].roster, undefined)
  const detail = screen(f, 'owner', focus)
  assert.deepEqual(detail.events, [f.event()])
  assert.deepEqual(detail.messages, [])
  const command = { token, name: '一户', adults: 1, children: 2, screen: focus }
  const first = f.act('guest', 'book', command, f.family, 'native_page_a')
  assert.equal(first.view.events.length, 1)
  const retry = f.act(
    'guest',
    'book',
    { ...command, screen: { kind: 'home' } },
    f.family,
    'native_page_a',
  )
  assert.equal(retry.replayed, true)
  assert.equal(retry.view.events[0].myBooking, true)
  assert.equal(f.event().reservations.length, 1)
  f.throws(() => f.act('guest', 'book', { ...command, adults: 2 }, f.family, 'native_page_a'), 'REPLAY')
  const admin = screen(f, 'admin', focus)
  assert.equal(admin.members, undefined)
  assert.deepEqual(admin.records, [])
  assert.deepEqual(screen(f, 'member', { kind: 'members' }).members, undefined)
  assert.deepEqual(screen(f, 'owner', { kind: 'compose' }).events, [])
  f.act('guest', 'release')
  assert.equal(screen(f, 'guest', focus).events.length, 0)
  for (const scope of [
    null,
    [],
    { kind: 'events' },
    { kind: 'event', id: '' },
    { kind: 'event', id: f.family, admin: true },
    { kind: 'members', members: -1 },
    { kind: 'home', events: 0.1 },
    { kind: 'home', filter: 'everything' },
  ]) {
    f.throws(() => f.act('owner', 'start', { screen: scope }), 'INVALID')
  }
  f.throws(() => f.send('admin', 'view', { screen: focus, activeOnly: true }), 'INVALID')
})
test('native message, service ledger, activity and member pages are independent and totals cover every page', () => {
  const f = fixture()
  f.open()
  f.act('owner', 'start')
  f.kickoff()
  f.act('owner', 'settle', { userId: 'member', minutes: 90 })
  const s = f.state()
  const record = copy(s.records[0]),
    participant = copy(s.members.find((m) => m.id === 'member'))
  const template = copy(s.events.find((e) => e.id === f.family))
  const rows = Array.from({ length: 42 }, (_, i) => i)
  s.messages = rows.map((i) => ({
    id: 'm' + i,
    to: 'member',
    title: '消息' + i,
    eventId: f.family,
    at: f.now(),
    body: '通知' + i,
    read: i === 0,
  }))
  s.records = rows.map((i) => ({ ...record, number: 'N' + i }))
  s.members.push(
    ...rows.map((i) => ({
      ...participant,
      id: 'test_' + i,
      name: '成员' + i,
      status: i < 2 ? 'applying' : 'active',
    })),
  )
  s.events = rows.map((i) => ({ ...template, id: 'e_' + i, title: '活动' + i }))
  const home = screen(f, 'member', { records: 1, events: 2, messages: 0 })
  assert.equal(home.events.length, 2)
  assert.equal(home.currentCount, 42)
  assert.equal(home.unread, 41)
  assert.equal(home.messages[0].title, '消息0')
  assert.equal(home.records[0].number, 'N20')
  assert.equal(home.totalMinutes, 42 * 90)
  assert.deepEqual(home.paging.records, { total: 42, pages: 3, page: 1 })
  const last = screen(f, 'member', { records: 99, messages: 2, events: 1 })
  assert.equal(last.messages.length, 2)
  assert.equal(last.records.at(-1).number, 'N41')
  assert.equal(last.events[0].title, '活动20')
  const members = screen(f, 'admin', { kind: 'members' })
  assert.equal(members.paging.members.total, s.members.length)
  assert.equal(members.members[0].status, 'applying')
  assert.equal(members.members.length, 20)
  assert.equal(members.events.length, 0)
  assert.equal(screen(f, 'admin').applications, 2)
  assert.equal(screen(f, 'admin').members, undefined)
  assert.ok(
    screen(f, 'admin', { kind: 'members', members: 1 }).members.every((m) => m.status !== 'applying'),
  )
  assert.equal(f.send('member', 'read', { screen: { kind: 'home', messages: 2 } }).view.unread, 0)
})
