const { test } = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture')
const { copy } = require('../core/validate')

test('a guest has no public directory and cannot inspect a guessed event', () => {
  const f = fixture()
  assert.deepEqual(f.view('guest').events, [])
  f.throws(() => f.act('guest', 'enroll'), 'NOT_FOUND')
  f.throws(() => f.reserve('bogus'), 'NOT_FOUND')
  assert.deepEqual(f.view('guest', 'bogus').events, [])
})

test('only active, qualified members can join irrespective of management permission', () => {
  const f = fixture()
  f.throws(() => f.act('newcomer', 'enroll'), 'INELIGIBLE')
  f.throws(() => f.act('admin', 'enroll'), 'INELIGIBLE')
  f.throws(() => f.act('owner', 'enroll'), 'INELIGIBLE')
  f.act('member', 'enroll')
  f.throws(() => f.act('member', 'enroll'), 'DUPLICATE')
  f.act('publisher', 'enroll')
  assert.equal(f.event().status.staff.confirmed, 4)
  assert.equal(f.event().status.opening, 'event_owner')
})

test('two confirmations in order, restricted share capability and roster', () => {
  const f = fixture()
  f.throws(() => f.act('owner', 'confirm'), 'FORBIDDEN')
  f.act('member', 'enroll')
  f.throws(() => f.act('publisher', 'confirm'), 'FORBIDDEN')
  f.act('owner', 'confirm')
  assert.equal(f.event().status.opening, 'publisher')
  assert.equal(f.event('publisher').shareToken, undefined)
  f.act('publisher', 'confirm')
  const token = f.event('publisher').shareToken
  assert.ok(token)
  for (const id of ['guest', 'member', 'owner', 'admin'])
    assert.equal(f.event(id, f.family, token).shareToken, undefined)
  const guest = f.event('guest', f.family, token)
  assert.equal(guest.can.book, true)
  for (const k of ['roster', 'reservations', 'checkin', 'ownerName', 'requirements', 'role'])
    assert.equal(k in guest, false)
  assert.equal(guest.status.staff, undefined)
  assert.equal(f.view('guest', token).events.length, 1)
  assert.equal(f.event('member').roster, undefined)
  assert.equal(f.event().roster.length, 3)
  f.throws(() => f.act('newcomer', 'book', { name: '甲', adults: 1, children: 1 }), 'INVITE')
  f.throws(() => f.reserve(token, 'member'), 'CONFLICT')
})

test('one household per account, atomic reservation and release, participant notification', () => {
  const f = fixture(),
    token = f.open()
  const { view } = f.reserve(token)
  assert.equal(view.events[0].myBooking.children, 2)
  f.throws(() => f.reserve(token), 'DUPLICATE')
  assert.deepEqual(f.event().status.audience, {
    count: 1,
    adults: 1,
    children: 2,
    people: 3,
    peopleLeft: 13,
    childrenLeft: 6,
    remaining: 6,
    full: false,
  })
  f.throws(() => f.reserve(token, 'other', { adults: 1, children: 7 }), 'CHILD_CAPACITY')
  f.throws(() => f.reserve(token, 'other', { adults: 13, children: 1 }), 'PEOPLE_CAPACITY')
  f.act('guest', 'release')
  assert.equal(f.event().status.audience.count, 0)
  assert.equal(f.view('guest').events.length, 0)
  assert.match(f.view('owner').messages[0].body, /释放 3 人/)
  f.reserve(token)
})

test('invalid family sizes are rejected without touching counters', () => {
  const f = fixture(),
    token = f.open()
  for (const value of [-1, 0, 1.5, '1', true, Infinity, null, [], {}]) {
    f.throws(() => f.reserve(token, 'guest', { adults: value, children: 1 }), 'INVALID')
    f.throws(() => f.reserve(token, 'guest', { adults: 1, children: value }), 'INVALID')
  }
})

test('people limit also marks booking full when only one place remains', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token, 'guest', { adults: 9, children: 6 })
  assert.equal(f.event().status.opening, 'full')
  assert.equal(f.event().status.audience.remaining, 0)
  f.throws(() => f.reserve(token, 'other'), 'FULL')
  f.act('guest', 'release')
  assert.equal(f.event().status.opening, 'open')
})

test('dropping below minimum pauses new bookings, preserves prior guests, and reuses invitation only after reapproval', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  f.act('member', 'withdraw')
  assert.equal(f.event().status.opening, 'paused')
  assert.equal(f.event().status.recruiting, 'urgent')
  assert.equal(f.event().status.staff.missing, 1)
  assert.equal(f.event('guest').myBooking.children, 2)
  f.throws(() => f.reserve(token, 'second'), 'CLOSED')
  f.throws(() => f.act('owner', 'start'), 'SHORTAGE')
  f.act('member', 'enroll')
  assert.equal(f.event().status.opening, 'event_owner')
  const openingVersion = f.event().openingVersion
  f.throws(() => f.act('owner', 'confirm', { openingVersion: 0 }), 'STALE')
  f.act('owner', 'confirm', { openingVersion })
  f.throws(() => f.reserve(token, 'second'), 'CLOSED')
  f.throws(() => f.act('publisher', 'confirm'), 'STALE')
  f.act('publisher', 'confirm', { openingVersion })
  assert.equal(f.event('publisher').shareToken, token)
  f.reserve(token, 'second')
  assert.equal(f.event().status.audience.count, 2)
  f.act('publisher', 'enroll')
  f.throws(() => f.act('member', 'withdraw'), 'STALE')
  f.act('member', 'withdraw', { participationId: f.event('member').myParticipation.id })
  assert.equal(f.event().status.opening, 'open')
})

test('revocation preserves historical facts, removes invalid staffing and requires a fresh signup', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  f.change('member', { qualifications: {} })
  assert.equal(f.event().status.opening, 'paused')
  assert.equal(f.event('member').myParticipation, null)
  assert.equal(
    f
      .state()
      .events.find((e) => e.id === f.family)
      .shift.participants.at(-1).status,
    'disqualified',
  )
  f.change('member', { qualifications: { trained: null } })
  assert.equal(f.event().status.staff.confirmed, 2)
  f.act('member', 'enroll')
  assert.equal(f.event().status.opening, 'event_owner')
})

test('a qualification expiring before the scheduled end does not count', () => {
  const f = fixture()
  f.change('member', { qualifications: { trained: f.now() + 1000 } })
  f.throws(() => f.act('member', 'enroll'), 'INELIGIBLE')
  const e = f.state().events.find((row) => row.id === f.family)
  f.change('member', { qualifications: { trained: e.startsAt + e.rules.minutes * 60000 } })
  f.act('member', 'enroll')
})

test('cancellation notifies guests and staff, closes registrations and invalidates the invite', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  f.throws(() => f.act('admin', 'cancel', { reason: '不便出行' }), 'FORBIDDEN')
  f.act('owner', 'cancel', { reason: '天气变化' })
  assert.equal(f.event().stage, 'cancelled')
  assert.equal(f.event().status.audience.count, 0)
  assert.equal(f.view('guest', token).events.length, 0)
  for (const id of ['member', 'guest', 'a', 'b']) assert.match(f.view(id).messages[0].body, /天气变化/)
  f.send('guest', 'read')
  assert.equal(f.view('guest').unread, 0)
  assert.ok(f.view('member').unread > 0)
})

test('owner starts attendance, codes are scoped, minutes require check-in and one authorized approval', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  f.throws(() => f.act('publisher', 'start'), 'FORBIDDEN')
  f.act('owner', 'start')
  for (const id of ['member', 'guest', 'admin', 'publisher']) {
    assert.ok(!JSON.stringify(f.view(id)).includes('628316'))
  }
  assert.equal(f.event().checkin.code, '628316')
  f.throws(() => f.act('member', 'withdraw'), 'STAGE')
  f.throws(() => f.act('guest', 'checkin', { code: '628316' }), 'FORBIDDEN')
  f.throws(() => f.act('owner', 'settle', { userId: 'member', minutes: 100 }), 'ATTENDANCE')
  f.act('member', 'checkin', { code: '628316' })
  f.throws(() => f.act('member', 'checkin', { code: '628316' }), 'DUPLICATE')
  assert.equal(f.view('member').totalMinutes, 0)
  f.throws(() => f.act('member', 'settle', { userId: 'member', minutes: 90 }), 'FORBIDDEN')
  f.throws(() => f.act('owner', 'settle', { userId: 'owner', minutes: 90 }), 'FORBIDDEN')
  f.kickoff()
  for (const minutes of [0, 121, 15.2])
    f.throws(() => f.act('owner', 'settle', { userId: 'member', minutes }), 'INVALID')
  f.act('owner', 'close')
  f.act('owner', 'settle', { userId: 'member', minutes: 90 })
  f.throws(() => f.act('owner', 'settle', { userId: 'member', minutes: 90 }), 'DUPLICATE')
  f.change('member', { status: 'suspended' })
  const result = f.view('member')
  assert.equal(result.totalMinutes, 90)
  assert.equal(result.records.length, 1)
  assert.match(result.records[0].number, /^VK-[A-Z0-9]{6}/)
  assert.equal(f.view('guest').records.length, 0)
})

test('invalid code attempts persist, retries do not double count, expiration and rotation', () => {
  const f = fixture()
  f.open()
  f.act('owner', 'start')
  for (let i = 0; i < 5; i++) {
    const a = f.act('member', 'checkin', { code: '111111' }, f.family, 'wrongcode' + i)
    assert.equal(a.ok, false)
    assert.equal(a.code, 'WRONG_CODE')
    assert.equal(
      f.act('member', 'checkin', { code: '111111' }, f.family, 'wrongcode' + i).replayed,
      true,
    )
  }
  f.throws(() => f.act('member', 'checkin', { code: '628316' }), 'LOCKED')
  f.tick(15 * 60000)
  f.throws(() => f.act('a', 'checkin', { code: '628316' }), 'EXPIRED')
  f.act('owner', 'renewCode')
  f.act('member', 'checkin', { code: '628316' })
  assert.ok(!JSON.stringify(f.state().audit).includes('111111'))
})

test('replays are idempotent and return a current projection', () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token, 'guest', undefined, 'booking-1')
  const revision = f.state().revision
  assert.equal(f.reserve(token, 'guest', undefined, 'booking-1').replayed, true)
  assert.equal(f.state().revision, revision)
  f.throws(() => f.act('guest', 'release', {}, f.family, 'booking-1'), 'REPLAY')
  f.act('guest', 'release')
  assert.equal(f.reserve(token, 'guest', undefined, 'booking-1').view.events[0].myBooking, null)
})

test('event approval, return with a reason, edit, resubmit and publish', () => {
  const f = fixture()
  const form = { title: '周日巡护', start: '2027-04-11 08:00', location: '东门' }
  f.throws(() => f.send('member', 'create', { ...form, templateId: 'patrol' }), 'FORBIDDEN')
  const id = f.send('owner', 'create', {
    ...form,
    templateId: 'patrol',
    overrides: { minimum: 4, minutes: 80 },
  }).eventId
  assert.equal(f.event('member', id), undefined)
  f.throws(() => f.act('admin', 'review', { accept: false }, id), 'INVALID')
  f.act('admin', 'review', { accept: false, reason: '集合点需要确认' }, id)
  assert.equal(f.event('owner', id).feedback, '集合点需要确认')
  f.act('owner', 'resubmit', { ...form, location: '东门 1 号入口' }, id)
  const refreshed = f.event('admin', id)
  f.throws(() => f.act('admin', 'review', { accept: true }, id), 'STALE')
  f.act('admin', 'review', { accept: true, reviewVersion: refreshed.reviewVersion }, id)
  const published = f.event('member', id)
  assert.equal(published.location, '东门 1 号入口')
  assert.equal(published.status.staff.minimum, 4)
  assert.equal(published.minutes, 80)
  f.throws(() => f.act('admin', 'review', { accept: true }, id), 'STAGE')
})

test('template mutations affect only new events and not the stored policy snapshot', () => {
  const f = fixture()
  const existing = copy(f.event())
  Object.assign(f.config.templates[0].staff, { minimum: 5, signup: 'review' })
  f.config.templates[0].version = 2
  f.config.templates[0].audience.capacity.children = 12
  f.config.templates[0].publication.review = false
  assert.deepEqual(f.event(), existing)
  const { eventId } = f.send('owner', 'create', {
    templateId: 'family_tour',
    title: '下一场',
    location: '东门',
    start: '2027-05-01 10:00',
  })
  const next = f.event('member', eventId)
  assert.equal(next.status.staff.minimum, 5)
  assert.equal(next.version, 2)
  assert.equal(next.audience.capacity.children, 12)
  assert.equal(next.stage, 'published')
})

test('an administrator with multiple roles cannot approve their own event, privileges or both opening steps', () => {
  const f = fixture()
  const { request } = require('../core/request')
  const { demoContext } = require('../demo/local')
  const admin = { ...demoContext(f.config, 'owner', f.now()), admin: true }
  const { eventId } = f.send('owner', 'create', {
    templateId: 'patrol',
    title: '巡护',
    start: '2027-05-01 09:00',
    location: '驿站',
  })
  const op = (input) => request(f.state(), admin, { requestId: 'admin-test', ...input })
  f.throws(() => op({ type: 'review', accept: true, eventId }), 'FORBIDDEN')
  f.throws(
    () =>
      op({
        type: 'member',
        userId: 'owner',
        status: 'active',
        roles: ['owner', 'publisher'],
        qualifications: {},
      }),
    'FORBIDDEN',
  )
  f.change('owner', { roles: ['owner', 'publisher'] })
  f.act('member', 'enroll')
  f.act('owner', 'confirm')
  assert.equal(f.event('owner').can.confirm, false)
  f.throws(() => f.act('owner', 'confirm'), 'FORBIDDEN')
  f.act('publisher', 'confirm')
  assert.equal(f.event().status.opening, 'open')
})

test('shortage before the second approval also invalidates the first approval', () => {
  const f = fixture()
  f.act('member', 'enroll')
  f.act('owner', 'confirm')
  f.act('member', 'withdraw')
  assert.equal(f.event().confirmedSteps, 0)
  assert.equal(f.event().urgent, true)
  assert.equal(f.event('publisher').can.confirm, false)
  f.act('member', 'enroll')
  assert.equal(f.event().status.opening, 'event_owner')
  f.throws(() => f.act('publisher', 'confirm'), 'FORBIDDEN')
  const openingVersion = f.event().openingVersion
  assert.ok(openingVersion > 0)
  assert.equal(
    f.state().events.find((e) => e.id === f.family).shift.previousOpenings[0].confirmations[0].by,
    'owner',
  )
  f.act('owner', 'confirm', { openingVersion })
  f.act('publisher', 'confirm', { openingVersion })
  assert.ok(f.event('publisher').shareToken)
})

test('attendance ends at the planned end even when a code was issued in the final minute', () => {
  const f = fixture()
  const { parseTime } = require('../core/validate')
  f.open()
  f.act('publisher', 'enroll')
  const end = parseTime(f.event().end)
  f.tick(end - f.now() - 60000)
  f.act('owner', 'start')
  assert.equal(f.event('owner').checkin.expires, f.event().end)
  f.act('member', 'checkin', { code: '628316' })
  f.act('b', 'checkin', { code: '628316' })
  f.act('publisher', 'checkin', { code: '628316' })
  f.act('owner', 'begin')
  f.tick(60000)
  f.throws(() => f.act('a', 'checkin', { code: '628316' }), 'LATE')
  f.throws(() => f.act('owner', 'renewCode'), 'LATE')
  assert.equal(f.event().can.renewCode, false)
  assert.equal(f.event('a').can.checkin, false)
  assert.equal(f.event().checkin.code, '')
  f.act('owner', 'close')
  f.act('owner', 'settle', { userId: 'member', minutes: 1 })
  assert.equal(f.view('member').totalMinutes, 1)
  const late = fixture()
  late.open()
  late.tick(end - late.now())
  late.throws(() => late.act('owner', 'start'), 'LATE')
})

test('interleaved household bookings, withdrawals and pauses agree with an independent capacity model', () => {
  const f = fixture()
  const token = f.open()
  const expected = new Map()
  let random = 101
  function pick(total) {
    random = (random * 48271) % 2147483647
    return random % total
  }
  let successes = 0,
    releases = 0
  for (let i = 0; i < 180; i++) {
    if (i % 30 === 12)
      f.act('member', 'withdraw', { participationId: f.event('member').myParticipation.id })
    if (i % 30 === 17) {
      f.act('member', 'enroll')
      const openingVersion = f.event().openingVersion
      f.act('owner', 'confirm', { openingVersion })
      f.act('publisher', 'confirm', { openingVersion })
    }
    const paused = i % 30 >= 12 && i % 30 < 17
    const id = 'family' + pick(8)
    if (expected.has(id) && pick(3) !== 0) {
      f.act(id, 'release', { bookingId: f.event(id).myBooking.id })
      expected.delete(id)
      releases++
    } else {
      const adults = 1 + pick(4),
        children = 1 + pick(3)
      const usedChildren = [...expected.values()].reduce((sum, b) => sum + b.children, 0)
      const usedPeople = [...expected.values()].reduce((sum, b) => sum + b.adults + b.children, 0)
      const success =
        !expected.has(id) &&
        !paused &&
        usedChildren + children <= 8 &&
        usedPeople + adults + children <= 16
      const book = () => f.reserve(token, id, { adults, children })
      if (!success) {
        const revision = f.state().revision
        assert.throws(book, (err) =>
          ['DUPLICATE', 'CLOSED', 'FULL', 'CHILD_CAPACITY', 'PEOPLE_CAPACITY'].includes(err.code),
        )
        assert.equal(f.state().revision, revision)
      } else {
        assert.equal(book().ok, true)
        expected.set(id, { adults, children })
        successes++
      }
    }
    const status = f.event().status
    assert.equal(status.audience.count, expected.size)
    assert.equal(
      status.audience.adults,
      [...expected.values()].reduce((sum, b) => sum + b.adults, 0),
    )
    assert.equal(
      status.audience.children,
      [...expected.values()].reduce((sum, b) => sum + b.children, 0),
    )
    assert.ok(status.audience.children <= 8 && status.audience.people <= 16)
    if (paused) assert.equal(status.opening, 'paused')
  }
  assert.ok(successes > 20 && releases > 20)
})
test('activity and work labels reject control, directional and invisible characters before trimming', () => {
  const { label } = require('../core/service')
  const { inspect } = require('../core/work/inspect')
  const f = fixture(),
    token = f.open()
  const event = { templateId: 'family_tour', title: '课程', location: '河畔', start: '2027-04-10 09:00' }
  for (const mark of [
    '\t',
    '\n',
    '\r',
    '\u0085',
    '\u202e',
    '\u200f',
    '\u200b',
    '\u200d',
    '\u2066',
    '\u2060',
    '\ufeff',
    '\u2028',
  ]) {
    const name = '甲' + mark + '乙'
    f.throws(() => f.send('fresh-guest', 'apply', { name }), 'INVALID')
    f.throws(() => f.reserve(token, 'outsider', { name, adults: 1, children: 1 }), 'INVALID')
    f.throws(() => f.send('owner', 'create', { ...event, title: name }), 'INVALID')
    f.throws(() => f.send('owner', 'create', { ...event, location: mark + '河畔' }), 'INVALID')
    assert.throws(() => label(name, '称呼'), { code: 'TEXT' })
    assert.equal(
      inspect(
        {
          volunteers: [{ id: 1, values: { code: 'v1', name, skills: '', from: '', until: '' } }],
          plan: { shifts: true },
        },
        'volunteers',
      ).issues.length,
      1,
    )
  }
  f.throws(() => f.send('owner', 'create', { ...event, note: '\u202e危险' }), 'INVALID')
  assert.equal(f.send('owner', 'create', { ...event, note: '第一段\r\n第二段' }).ok, true)
})
test('legacy names never block participation receipts or project export; stored originals remain intact', () => {
  const { fromActivity } = require('../core/work/activity')
  const { demoContext } = require('../demo/local')
  const { inspect } = require('../core/work/inspect')
  const f = fixture(),
    token = f.open()
  f.reserve(token)
  const stored = f.state().events.find((e) => e.id === f.family)
  stored.title = '春\u200b游'
  stored.location = '河\t岸'
  stored.shift.bookings[0].name = '甲\u202e\n乙'
  stored.shift.bookings[0].parties = {
    requester: '甲\u202e\n乙',
    beneficiary: '\t',
    notify: '甲\u200b乙',
    confirmer: '甲',
  }
  f.state().members.find((m) => m.id === 'owner').name = '领\t队'
  f.state().members.find((m) => m.id === 'member').name = '员\n工'
  f.act('owner', 'start')
  f.kickoff()
  f.act('owner', 'deliver', {
    bookingId: stored.shift.bookings[0].id,
    stage: 'done',
    note: '到场\n确认',
  })
  const before = copy(f.state())
  const p = fromActivity(f.state(), demoContext(f.config, 'owner', f.now()), f.family)
  const report = inspect(p.batches[0])
  assert.equal(report.done, 1)
  assert.equal(report.issues.length, 0)
  assert.ok(report.ready[0].parties.beneficiary)
  assert.doesNotMatch(JSON.stringify(p), /[\u202e\u200b]|\\t/)
  assert.deepEqual(f.state(), before)
})
test('activity exports split more than 500 confirmed volunteers across simultaneous shifts', () => {
  const { fromActivity } = require('../core/work/activity')
  const { demoContext } = require('../demo/local')
  const f = fixture()
  f.open()
  const e = f.state().events.find((e) => e.id === f.family)
  e.rules.staff.maximum = null
  const entry = e.shift.participants.find((p) => p.status === 'confirmed')
  e.shift.participants = Array.from({ length: 501 }, (_, i) => {
    const userId = 'large' + i
    f.state().members.push({ id: userId, name: userId })
    return { ...entry, id: 'p' + i, userId }
  })
  const b = fromActivity(f.state(), demoContext(f.config, 'owner', f.now()), f.family).batches[0]
  assert.equal(b.volunteers.length, 501)
  assert.deepEqual(
    b.shifts.map((s) => s.slots.length),
    [500, 1],
  )
  assert.equal(b.shifts[1].slots[0].person, 501)
})
test('activity replay compares all parameters and ignores object key order', () => {
  const f = fixture(),
    token = f.open()
  const values = { token, name: '小禾', adults: 1, children: 1 }
  const send = (fields) => f.act('guest', 'book', fields, f.family, 'same-request')
  send(values)
  assert.ok(send({ children: 1, adults: 1, name: '小禾', token }).replayed)
  f.throws(() => send({ ...values, children: 2 }), 'REPLAY')
  f.throws(() => send({ ...values, name: '他人' }), 'REPLAY')
  assert.equal(JSON.stringify(f.state().audit).includes(token), false)
})
test('admission has a bounded pending queue and summarizing old activity history retains unread messages', () => {
  const f = fixture(),
    state = f.state()
  state.members = state.members.filter((m) => m.status !== 'applying')
  for (let i = 0; i < 100; i++)
    state.members.push({
      id: 'waiting-' + i,
      status: 'applying',
      roles: [],
      name: '等待',
      qualifications: {},
    })
  f.throws(() => f.send('extra', 'apply', { name: '新增' }), 'PENDING_LIMIT')
  f.change('waiting-0', { status: 'declined' })
  const old = f.state()
  old.messages = Array.from({ length: 80 }, (_, i) => ({
    id: 'm' + i,
    to: 'visitor',
    at: f.now(),
    read: i !== 79,
  }))
  old.audit.push({
    at: f.now() - 1000 * 60 * 60 * 49,
    type: 'enroll',
    actorId: 'former',
    requestId: 'long-ago',
    revision: 0,
    result: { ok: true },
  })
  const r = f.send('extra', 'apply', { name: '新增' }, 'join-most-recent')
  assert.ok(r.ok)
  assert.ok(f.send('extra', 'apply', { name: '新增' }, 'join-most-recent').replayed)
  assert.equal(
    f.state().audit.some((a) => a.requestId === 'long-ago'),
    false,
  )
  assert.ok(f.state().auditSummary.count >= 1)
  assert.equal(f.state().messages.filter((m) => m.read).length, 20)
  assert.equal(f.state().messages.find((m) => m.id === 'm79').read, false)
  assert.ok(f.state().messages.some((m) => m.id === 'm0'))
})
test('administrator reassignment is explicit, guarded by current ownership and leaves reservations intact', () => {
  const f = fixture()
  const token = f.open()
  f.reserve(token)
  const fields = { userId: 'newcomer', previous: 'owner', ownerVersion: 0, reason: '当班负责人失联' }
  const transfer = (changes = {}) => f.act('admin', 'takeover', { ...fields, ...changes })
  f.throws(() => f.act('member', 'takeover', fields), 'FORBIDDEN')
  f.throws(() => transfer(), 'OWNER')
  f.change('newcomer', { roles: ['owner'] })
  f.change('member', { roles: ['owner'] })
  f.throws(() => transfer({ userId: 'member' }), 'OWNER')
  f.throws(() => transfer({ reason: '' }), 'INVALID')
  f.throws(() => transfer({ previous: 'other' }), 'STALE')
  assert.deepEqual(
    f.event('admin').successors.map((m) => m.id),
    ['newcomer'],
  )
  assert.equal(f.event('member').successors, undefined)
  transfer()
  const latest = f.event('admin')
  assert.equal(latest.ownerId, 'newcomer')
  assert.equal(latest.lastTakeover.reason, fields.reason)
  assert.equal(f.event('guest').lastTakeover, undefined)
  assert.equal(f.event('guest').myBooking.children, 2)
  assert.equal(f.event('newcomer').can.confirm, true)
  assert.equal(f.event('publisher').can.share, false)
  assert.equal(f.state().audit.at(-1).handover.from, 'owner')
  assert.ok(f.view('newcomer').messages.some((m) => m.body.includes('接任')))
  f.throws(() => f.act('owner', 'cancel', { reason: '旧操作' }), 'FORBIDDEN')
  f.throws(() => transfer(), 'STALE')
  transfer({ userId: 'owner', previous: 'newcomer', ownerVersion: latest.ownerVersion })
  f.throws(() => transfer(), 'STALE')
  f.throws(() => f.act('owner', 'cancel', { reason: '旧表单' }), 'STALE')
  f.act('owner', 'cancel', { reason: '场地变更', ownerVersion: f.event().ownerVersion })
  f.throws(() => transfer({ ownerVersion: f.state().revision - 1 }), 'STAGE')
})
test('running activity takeover expires the old check-in code and preserves completed attendance', () => {
  const f = fixture()
  f.open()
  f.change('newcomer', { roles: ['owner'] })
  f.act('owner', 'start')
  f.act('a', 'checkin', { code: '628316' })
  f.act('admin', 'takeover', {
    userId: 'newcomer',
    previous: 'owner',
    ownerVersion: 0,
    reason: '须更换现场负责人',
  })
  assert.equal(f.event('owner').checkin, undefined)
  assert.equal(f.event('newcomer').checkin.expired, true)
  f.throws(() => f.act('member', 'checkin', { code: '628316' }), 'EXPIRED')
  const ownerVersion = f.event('newcomer').ownerVersion
  f.act('newcomer', 'renewCode', { ownerVersion })
  f.act('member', 'checkin', { code: '628316' })
  f.kickoff()
  f.act('newcomer', 'settle', { userId: 'a', minutes: 50, ownerVersion })
  f.throws(() => f.act('newcomer', 'settle', { userId: 'a', minutes: 50, ownerVersion }), 'DUPLICATE')
  f.act('newcomer', 'close', { ownerVersion })
  assert.equal(f.view('a').totalMinutes, 50)
})

test('报名和预约撤回后重报，旧页面不能审核或取消新记录', () => {
  const f = fixture()
  const who = 'newcomer'
  const apply = () => f.act(who, 'enroll', {}, f.training)
  const old = (actor) => f.event(actor, f.training)
  apply()
  const initial = old(who).myParticipation.id
  f.act(who, 'withdraw', { participationId: initial }, f.training)
  apply()
  const participationId = old(who).myParticipation.id
  assert.notEqual(initial, participationId)
  for (const previous of [undefined, initial]) {
    f.throws(
      () =>
        f.act('owner', 'decide', { userId: who, accept: true, participationId: previous }, f.training),
      'STALE',
    )
    f.throws(() => f.act(who, 'withdraw', { participationId: previous }, f.training), 'STALE')
  }
  f.act('owner', 'decide', { userId: who, accept: true, participationId }, f.training)
  assert.equal(old(who).myParticipation.status, 'confirmed')
  const token = f.open()
  f.reserve(token)
  const bookingId = f.event('guest').myBooking.id
  f.act('guest', 'release', { bookingId })
  f.reserve(token)
  f.throws(() => f.act('guest', 'release', { bookingId }), 'STALE')
  f.throws(() => f.act('guest', 'release'), 'STALE')
  f.act('guest', 'release', { bookingId: f.event('guest').myBooking.id })
})
test('更正参与结果需匹配上次回执，完整更正记录仅留在活动端', () => {
  const f = fixture()
  f.reserve(f.open())
  f.act('owner', 'start')
  f.kickoff()
  const bookingId = f.event().reservations[0].id
  const cmd = { bookingId, stage: 'done', confirmedBy: '陪同人员' }
  f.act('owner', 'deliver', cmd)
  const first = f.event().reservations[0].receiptVersion
  const correction = {
    bookingId,
    stage: 'issue',
    correct: true,
    note: '需再次核对',
    receiptVersion: first,
  }
  f.act('owner', 'deliver', correction)
  f.throws(() => f.act('owner', 'deliver', { ...cmd, receiptVersion: first }), 'STALE')
  f.throws(() => f.act('owner', 'deliver', cmd), 'STALE')
  f.act('owner', 'deliver', { ...cmd, receiptVersion: f.event().reservations[0].receiptVersion })
  const row = f.state().events.find((e) => e.id === f.family).shift.bookings[0]
  assert.deepEqual(
    row.previousReceipts.map((r) => [r.stage, r.actor]),
    [
      ['done', 'owner'],
      ['issue', 'owner'],
    ],
  )
  assert.equal(row.receivedBy, 'owner')
  assert.doesNotMatch(JSON.stringify(f.view('guest')), /需再次核对|previousReceipts|receivedBy/)
})

test('第一步确认前人员短缺再补足，也不能沿用原人员齐备时的表单', () => {
  const f = fixture()
  f.act('member', 'enroll')
  const first = f.event().openingVersion
  assert.ok(f.event().can.confirm)
  f.act('member', 'withdraw')
  assert.equal(f.event().can.confirm, false)
  f.act('member', 'enroll')
  const openingVersion = f.event().openingVersion
  assert.ok(openingVersion > first)
  f.throws(() => f.act('owner', 'confirm', { openingVersion: first }), 'STALE')
  f.act('owner', 'confirm', { openingVersion })
  assert.equal(f.event().status.opening, 'publisher')
})
