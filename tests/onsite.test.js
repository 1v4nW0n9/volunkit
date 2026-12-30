const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture')
const { demoContext } = require('../demo/local')
const { request } = require('../core/request')
const { localTime, parseTime } = require('../core/validate')

function onsite() {
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  const planned = parseTime(f.event().start)
  f.tick(planned - f.now() - 30 * 60000)
  f.act('owner', 'start')
  return f
}
const check = (f, id) => f.act(id, 'checkin', { code: '628316' })
test('opening attendance preserves initial rosters, recalculates eligibility and requires actual coverage for kickoff', () => {
  const f = onsite()
  assert.equal(f.event().stage, 'checkin')
  f.change('member', { status: 'suspended' })
  const staffing = f.event().status.staff
  assert.deepEqual(
    [staffing.registered, staffing.confirmed, staffing.missing, staffing.checked],
    [3, 2, 1, 0],
  )
  assert.equal(f.event().roster.length, 3)
  f.throws(() => check(f, 'member'), 'INELIGIBLE')
  f.throws(() => f.act('owner', 'begin'), 'SHORTAGE')
  const replace = { out: 'member', userId: 'publisher', reason: '临时无法到岗' }
  f.throws(() => f.act('publisher', 'substitute', replace), 'FORBIDDEN')
  f.throws(() => f.act('owner', 'substitute', { ...replace, userId: 'newcomer' }), 'INELIGIBLE')
  f.act('owner', 'substitute', replace)
  assert.equal(f.event().status.staff.confirmed, 3)
  assert.equal(f.event().status.staff.registered, 3)
  assert.ok(f.event().roster.some((r) => r.status === 'replaced' && r.reason === replace.reason))
  assert.equal(f.event('guest').myBooking.children, 2)
  assert.equal(f.event('guest').roster, undefined)
  f.change('member', { status: 'active', qualifications: { trained: null } })
  f.throws(() => check(f, 'member'), 'FORBIDDEN')
  for (const id of ['a', 'b']) check(f, id)
  assert.equal(f.event().status.staff.checked, 2)
  f.throws(() => f.act('owner', 'begin'), 'SHORTAGE')
  check(f, 'publisher')
  const until = localTime(f.now() + 40 * 60000)
  f.act('owner', 'delay', { until, reason: '等待大巴' })
  f.throws(() => f.act('owner', 'begin'), 'EARLY')
  f.tick(40 * 60000)
  f.act('owner', 'begin')
  assert.equal(f.event().stage, 'running')
  f.throws(() => f.act('owner', 'begin'), 'STAGE')
  f.act('owner', 'abort', { reason: '突发雷雨' })
  assert.equal(f.event().stage, 'closed')
  assert.equal(f.event().feedback, '突发雷雨')
  assert.match(f.view('guest').messages[0].body, /中止/)
  f.act('owner', 'settle', { userId: 'publisher', minutes: 15 })
  assert.equal(f.view('publisher').totalMinutes, 15)
})
test('on-site cancellation, paper continuation and late qualification changes do not invent attendance', () => {
  const f = onsite()
  check(f, 'a')
  f.change('a', { qualifications: {} })
  assert.equal(f.event().status.staff.checked, 0)
  assert.equal(f.event().status.staff.arrived, 1)
  f.act('owner', 'cancel', { reason: '人员不足' })
  assert.equal(f.event().stage, 'cancelled')
  assert.equal(f.event('member').can.checkin, false)
  const g = onsite()
  const backfill = { userId: 'a', actual: localTime(g.now()), reason: '现场断网，核对纸质签到表' }
  g.throws(
    () => g.act('owner', 'backfill', { ...backfill, actual: localTime(g.now() + 60000) }),
    'WINDOW',
  )
  g.throws(() => g.act('member', 'backfill', backfill), 'FORBIDDEN')
  g.tick(60000)
  g.act('owner', 'backfill', backfill)
  g.throws(() => g.act('owner', 'backfill', backfill), 'DUPLICATE')
  const paper = g.event().roster.find((r) => r.userId === 'a')
  assert.equal(paper.checkedAt, g.now() - 60000)
  assert.equal(paper.amendment.recordedAt, g.now())
  assert.equal(paper.amendment.reason, backfill.reason)
  check(g, 'b')
  check(g, 'member')
  const ctx = { ...demoContext(g.config, 'owner', g.now()), demo: false }
  assert.throws(
    () => request(g.state(), ctx, { type: 'begin', eventId: g.family, requestId: 'early-start' }),
    (e) => e.code === 'EARLY',
  )
  g.throws(() => g.act('owner', 'settle', { userId: 'a', minutes: 90 }), 'STAGE')
  g.throws(
    () => g.act('owner', 'deliver', { bookingId: g.event().reservations[0].id, stage: 'done' }),
    'STAGE',
  )
})
test('routine handoff requires an independently approved live proposal and fences outdated owner commands', () => {
  const f = onsite()
  f.change('newcomer', { roles: ['owner'] })
  const offer = { userId: 'newcomer', reason: '约定换班' }
  f.act('owner', 'offerHandoff', offer)
  const pending = f.event('admin').handoff
  assert.ok(pending.version)
  assert.equal(f.event('guest').handoff, undefined)
  f.throws(
    () => f.act('newcomer', 'reviewHandoff', { proposal: pending.version, accept: true }),
    'FORBIDDEN',
  )
  f.throws(
    () => f.act('admin', 'reviewHandoff', { proposal: pending.version + 1, accept: true }),
    'STALE',
  )
  f.change('newcomer', { roles: [] })
  f.throws(() => f.act('admin', 'reviewHandoff', { proposal: pending.version, accept: true }), 'OWNER')
  f.change('newcomer', { roles: ['owner'] })
  f.act('admin', 'reviewHandoff', { proposal: pending.version, accept: true })
  const current = f.event('newcomer')
  assert.equal(current.own, true)
  const last = f.event('admin').lastTakeover
  assert.equal(last.kind, 'routine')
  assert.equal(last.by, 'admin')
  assert.equal(last.reason, offer.reason)
  f.throws(() => f.act('owner', 'renewCode'), 'FORBIDDEN')
  f.throws(() => f.act('newcomer', 'renewCode', { ownerVersion: 0 }), 'STALE')
  f.act('newcomer', 'renewCode', { ownerVersion: current.ownerVersion })
  f.act('newcomer', 'cancel', { ownerVersion: current.ownerVersion, reason: '无法安全开场' })
  assert.equal(f.event().stage, 'cancelled')
})
