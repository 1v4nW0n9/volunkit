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
test('closed events with pending credits can change owners, retain the closing snapshot and transfer paper evidence', () => {
  const f = fixture()
  f.open()
  f.act('publisher', 'enroll')
  f.change('newcomer', { roles: ['owner'] })
  f.tick(parseTime(f.event().start) - f.now() - 30 * 60000)
  f.act('owner', 'start')
  const actual = localTime(f.now())
  for (const id of ['a', 'b', 'member']) check(f, id)
  f.tick(30 * 60000)
  f.act('owner', 'begin')
  f.tick(120 * 60000)
  f.act('owner', 'close')
  f.tick(24 * 60 * 60000)
  f.act('owner', 'backfill', { userId: 'publisher', actual, reason: '当日现场纸质名单' })
  const staff = f.event().status.staff
  assert.deepEqual([staff.arrived, staff.checked, staff.confirmed], [4, 4, 4])
  for (const id of f.ids.slice(1)) f.act('owner', 'cancel', { reason: '演练收尾' }, id)
  f.change('owner', { status: 'suspended', roles: [] })
  assert.equal(f.event('admin').can.takeover, true)
  f.act('admin', 'takeover', {
    userId: 'newcomer',
    previous: 'owner',
    ownerVersion: 0,
    reason: '原负责人已离队',
  })
  const ownerVersion = f.event('newcomer').ownerVersion
  for (const userId of ['a', 'b', 'member', 'publisher'])
    f.act('newcomer', 'settle', { userId, minutes: 105, ownerVersion })
  assert.equal(f.event('admin').can.takeover, false)
  f.throws(
    () =>
      f.act('admin', 'takeover', {
        userId: 'owner',
        previous: 'newcomer',
        ownerVersion,
        reason: '已结算',
      }),
    'STAGE',
  )
  const { project } = request(f.state(), demoContext(f.config, 'admin', f.now()), {
    type: 'projectExport',
    eventId: f.family,
  }).reply
  const slot = project.batches[0].shifts[0].slots.find((s) => s.attendance)
  assert.equal(slot.checkedAt, parseTime(actual))
  assert.equal(slot.attendance.recordedAt, f.now())
  assert.equal(slot.attendance.reason, '当日现场纸质名单')
  assert.equal(slot.minutes, 105)
  assert.equal(f.view('publisher').totalMinutes, 105)
})
test('relief after a checked-in member loses eligibility preserves both histories even for a capped shift', () => {
  const f = onsite()
  const event = f.state().events.find((e) => e.id === f.family)
  event.rules.staff.maximum = 3
  check(f, 'a')
  f.change('a', { qualifications: {} })
  f.act('owner', 'substitute', { out: 'a', userId: 'publisher', reason: '临时换班' })
  for (const id of ['b', 'member', 'publisher']) check(f, id)
  f.tick(30 * 60000)
  f.act('owner', 'begin')
  f.act('owner', 'settle', { userId: 'a', minutes: 10 })
  const { project } = request(f.state(), demoContext(f.config, 'admin', f.now()), {
    type: 'projectExport',
    eventId: f.family,
  }).reply
  const batch = project.batches[0]
  assert.deepEqual(
    batch.shifts.map((s) => [s.minimum, s.slots.length]),
    [
      [3, 3],
      [0, 1],
    ],
  )
  assert.equal(batch.shifts.at(-1).slots[0].minutes, 10)
})
test('a full outage can be reconciled after the planned end without opening live attendance or counting a later arrival at kickoff', async () => {
  const { team, prepare, helpers, stored } = require('./pilot')
  const { who } = require('./cloud-simulator')
  for (const started of [false, true]) {
    const c = await team()
    const eventId = await prepare(c)
    const start = c.now() + 3600000
    const cmd = (type, fields = {}, actor = 'leader') => c.send(actor, type, { eventId, ...fields })
    const reason = '核实当日纸质原件'
    const first = await cmd('openPaper', { reason })
    assert.equal(first.code, 'STAGE')
    c.tick(0.5)
    if (started) assert.equal((await cmd('start')).ok, true)
    const actual = localTime(start)
    assert.equal((await cmd('beginPaper', { reason, actual })).code, 'STAGE')
    c.tick(24)
    if (!started) {
      assert.equal((await cmd('start')).code, 'LATE')
      assert.equal((await cmd('openPaper', { reason }, 'publisher')).code, 'FORBIDDEN')
      assert.equal((await cmd('openPaper', { reason })).ok, true)
    }
    assert.equal((await cmd('renewCode')).code, 'LATE')
    assert.equal((await cmd('checkin', { code: '123456' }, 'helper1')).code, 'LATE')
    assert.equal((await cmd('beginPaper', { reason, actual })).code, 'SHORTAGE')
    for (const [index, name] of helpers.entries()) {
      const arrival = localTime(start + (index - 1) * 60000)
      assert.equal((await cmd('backfill', { reason, actual: arrival, userId: who(name) })).ok, true)
    }
    assert.equal((await cmd('begin')).code, 'LATE')
    assert.equal((await cmd('beginPaper', { reason, actual })).code, 'SHORTAGE')
    assert.equal(
      (await cmd('beginPaper', { reason, actual: localTime(start + 7200000) })).code,
      'WINDOW',
    )
    const time = localTime(start + 60000)
    const recorded = await cmd('beginPaper', { reason, actual: time })
    assert.equal(recorded.ok, true)
    assert.equal(recorded.view.events[0].began, time)
    assert.equal(recorded.view.events[0].paperStart.reason, reason)
    const guest = (await c.ok('family1', 'view')).view.events[0]
    assert.equal(guest.paperStart, undefined)
    assert.equal(guest.paperRoster, undefined)
    assert.equal((await cmd('beginPaper', { reason, actual: time })).code, 'STAGE')
    assert.equal(
      (
        await cmd('deliver', {
          bookingId: recorded.view.events[0].reservations[0].id,
          stage: 'done',
          confirmedBy: '随行人',
        })
      ).ok,
      true,
    )
    assert.equal((await cmd('settle', { userId: who(helpers[0]), minutes: 105 })).ok, true)
    assert.equal((await cmd('close')).ok, true)
    assert.equal(stored(c).events[0].shift.checkin, null)
    assert.equal((await cmd('openPaper', { reason })).code, 'STAGE')
  }
})
test('administrator can review routine and emergency changes, replacements and late evidence without publishing them to families or participants', () => {
  const f = onsite()
  f.change('newcomer', { roles: ['owner'] })
  f.act('owner', 'offerHandoff', { userId: 'newcomer', reason: '原班交接' })
  f.tick(60000)
  f.act('admin', 'reviewHandoff', { proposal: f.event('admin').handoff.version, accept: true })
  const summary = f.event('admin').lastTakeover.summary
  assert.match(summary, /常规交接 · 乔安 → 夏天 · 申请于 .* · 审批人 .* · 原班交接/)
  f.tick(60000)
  f.act('admin', 'takeover', {
    userId: 'owner',
    previous: 'newcomer',
    ownerVersion: f.event('newcomer').ownerVersion,
    reason: '临时失联',
  })
  const ownerVersion = f.event().ownerVersion
  f.act('owner', 'substitute', { out: 'member', userId: 'publisher', ownerVersion, reason: '现场缺员' })
  const actual = localTime(f.now())
  f.tick(60000)
  f.act('owner', 'backfill', { userId: 'publisher', actual, ownerVersion, reason: '现场纸质依据' })
  for (const id of ['guest', 'a', 'publisher', 'newcomer']) {
    assert.doesNotMatch(JSON.stringify(f.event(id)), /现场缺员|现场纸质依据|临时失联|原班交接|审批人/)
  }
  f.act('owner', 'cancel', { reason: '停办', ownerVersion })
  const admin = demoContext(f.config, 'admin', f.now())
  const { state } = request(f.state(), admin, {
    type: 'archiveEvent',
    eventId: f.family,
    revision: f.state().revision,
    requestId: 'save-history',
  })
  const view = { type: 'archiveView', eventId: f.family, revision: state.revision }
  const { rows } = request(state, admin, view).reply.archive
  assert.deepEqual(
    rows.slice(0, 2).map((row) => row.kind),
    ['常规交接', '应急接管'],
  )
  assert.match(rows[1].detail, /经办人 .* · 临时失联/)
  assert.ok(rows.some((row) => row.detail.includes('替补人') && row.detail.endsWith('现场缺员')))
  const paper = rows.find((row) => row.detail.endsWith('现场纸质依据'))
  assert.ok(paper.detail.includes('签到 ' + actual))
  assert.ok(paper.detail.includes('补录于 ' + localTime(f.now())))
  for (const id of ['guest', 'owner', 'publisher'])
    assert.throws(() => request(state, demoContext(f.config, id, f.now()), view), { code: 'FORBIDDEN' })
})

test('交接申请被替换、退回或因活动进度变化终止，申请双方有通知且旧表单失效', () => {
  const f = fixture()
  f.change('newcomer', { roles: ['owner'] })
  f.change('publisher', { roles: ['publisher', 'owner'] })
  const offer = { userId: 'newcomer', reason: '临时调整' }
  f.act('owner', 'offerHandoff', offer)
  const first = f.event('admin').handoff.version
  const next = { userId: 'publisher', reason: '当班人员已调整' }
  f.throws(() => f.act('owner', 'offerHandoff', next), 'STALE')
  f.act('owner', 'offerHandoff', { ...next, proposal: first })
  f.throws(() => f.act('admin', 'reviewHandoff', { proposal: first, accept: true }), 'STALE')
  const second = f.event('admin').handoff.version
  assert.notEqual(first, second)
  assert.match(f.view('newcomer').messages[0].body, /交接申请已结束/)
  f.act('admin', 'reviewHandoff', { proposal: second, accept: false })
  assert.match(f.view('publisher').messages[0].body, /审批未通过/)
  const rejected = f.event('admin')
  assert.match(rejected.lastEndedHandoff, /审批未通过/)
  assert.equal(f.event('publisher').lastEndedHandoff, undefined)
  for (const proposal of [0, second])
    f.throws(() => f.act('owner', 'offerHandoff', { ...offer, proposal }), 'STALE')
  const ref = require('../client/submission').references(f.event(), 'offerHandoff', offer)
  assert.ok(ref.proposal > second)
  f.act('owner', 'offerHandoff', { ...offer, ...ref })
  const third = f.event('admin').handoff.version
  f.act('owner', 'cancel', { reason: '停办' })
  const saved = f.state().events.find((e) => e.id === f.family)
  assert.equal(saved.handoff, undefined)
  assert.deepEqual(
    saved.endedHandoffs.map((r) => [r.version, r.result]),
    [
      [first, 'replaced'],
      [second, 'rejected'],
      [third, 'stage_changed'],
    ],
  )
  assert.match(f.view('newcomer').messages[0].body, /进度已变化/)
  assert.equal(f.event('publisher').endedHandoffs, undefined)
})
