const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture')
const { copy } = require('../core/validate')
const rules = require('../core/rules')
const { scenario, act } = require('../labs/reuse/trial')
const { fromSingle, inspect, match, propose } = require('../labs/reuse/positions')

const fail = (fn, code) => assert.throws(fn, (e) => e.code === code)
const join = (state, id, positionId, transferFrom) =>
  act(state, id, { type: 'join', positionId, transferFrom })
const approve = (state, userId) => act(state, 'owner', { type: 'approve', userId })
const confirm = (state, who) => act(state, who, { type: 'confirm' })
const grant = (state) => confirm(confirm(state, 'owner'), 'publisher')
const reserve = (state, invite = state.event.shift.invite) =>
  act(state, 'family', { type: 'book', invite, adults: 1, children: 2 })
const ready = () =>
  approve(join(join(scenario(), 'lin', 'safety', 'assistant'), 'an', 'assistant'), 'lin')

test('a v1 view retains the four existing single-role policies and never edits their snapshots', () => {
  const f = fixture()
  f.open()
  const original = copy(f.state())
  for (const event of f.state().events) {
    const snapshot = fromSingle(event)
    const { rows, opening, audience } = inspect({
      event: snapshot,
      members: f.state().members,
      now: f.now(),
    })
    const status = rules.status(f.state(), event, f.now())
    assert.equal(rows.length, 1)
    assert.equal(rows[0].id, 'primary')
    assert.equal(rows[0].confirmed.length, status.staff.confirmed)
    assert.equal(rows[0].missing, status.staff.missing)
    assert.equal(rows[0].pending.length, status.staff.pending)
    assert.equal(rows[0].signup, event.rules.staff.signup)
    assert.deepEqual(audience, status.audience)
    assert.equal(opening, status.opening)
    snapshot.rules.positions[0].requires.push('new')
  }
  assert.deepEqual(f.state(), original)
})

test('one volunteer cannot fill two requirements, and an offer neither transfers nor approves', () => {
  const s = scenario()
  const before = copy(s)
  assert.deepEqual(
    inspect(s).rows.map((r) => [r.confirmed.length, r.missing]),
    [
      [1, 0],
      [3, 0],
      [1, 0],
      [0, 1],
    ],
  )
  assert.deepEqual(propose(s), {
    remaining: 0,
    changes: [
      { userId: 'lin', from: 'assistant', to: 'safety' },
      { userId: 'an', from: null, to: 'assistant' },
    ],
  })
  assert.deepEqual(s, before)
  fail(() => confirm(s, 'owner'), 'FORBIDDEN')
  fail(() => join(s, 'lin', 'safety'), 'DUPLICATE')
  fail(
    () =>
      act(s, 'owner', { type: 'join', positionId: 'safety', userId: 'lin', transferFrom: 'assistant' }),
    'FORBIDDEN',
  )
  const pending = join(s, 'lin', 'safety', 'assistant')
  assert.equal(inspect(pending).missing, 2)
  assert.deepEqual(inspect(pending).rows[3].pending, ['lin'])
  assert.deepEqual(propose(pending).changes, [{ userId: 'an', from: null, to: 'assistant' }])
  fail(() => act(pending, 'lin', { type: 'approve', userId: 'lin' }), 'FORBIDDEN')
  const full = join(pending, 'an', 'assistant')
  assert.equal(inspect(full).missing, 1)
  fail(() => confirm(full, 'owner'), 'FORBIDDEN')
  assert.equal(inspect(approve(full, 'lin')).opening, 'event_owner')
})

test('certificates must cover the end, qualifications combine with AND, willingness is independent of permission', () => {
  for (const option of [{ standby: false }, { willing: false }, { valid: false }]) {
    assert.deepEqual(propose(scenario(option)), { remaining: 1, changes: [] })
  }
  fail(() => join(scenario({ willing: false }), 'lin', 'safety', 'assistant'), 'CONSENT')
  fail(() => join(scenario({ valid: false }), 'lin', 'safety', 'assistant'), 'INELIGIBLE')
  const s = scenario({ photographer: false })
  const lin = rules.memberOf(s, 'lin')
  lin.qualifications.first_aid = rules.endTime(s.event)
  assert.equal(propose(s).remaining, 0)
  s.event.rules.positions[3].requires.push('photo')
  assert.equal(propose(s).remaining, 1)
  lin.qualifications.photo = null
  assert.equal(propose(s).remaining, 0)
  lin.status = 'declined'
  assert.equal(inspect(s).missing, 2)
  assert.equal(propose(s).remaining, 1)
  const owner = rules.memberOf(s, 'owner')
  owner.qualifications.leader = rules.endTime(s.event) - 1
  assert.equal(inspect(s).missing, 3)
  assert.equal(propose(s).remaining, 2)
  owner.qualifications.leader = null
  owner.roles = []
  assert.equal(inspect(s).rows[0].missing, 1)
  const b = scenario()
  b.event.shift.bookings.push({ userId: 'an', status: 'confirmed', adults: 1, children: 1 })
  assert.equal(propose(b).remaining, 1)
  fail(() => join(b, 'an', 'assistant'), 'INELIGIBLE')
})

test('optional roles do not gate opening, fixed roles and maximums cannot be circumvented', () => {
  const s = scenario({ photographer: false })
  assert.equal(inspect(s).rows[2].missing, 0)
  fail(() => join(s, 'lin', 'lead'), 'POSITION')
  const assign = (state, who, id) =>
    act(state, who, { type: 'join', positionId: 'photographer', userId: id })
  fail(() => assign(s, 'lin', 'yan'), 'FORBIDDEN')
  const a = assign(s, 'owner', 'yan')
  for (const id of ['an', 'shen']) {
    const user = rules.memberOf(a, id)
    user.choices.push('photographer')
    user.qualifications.photo = null
  }
  const b = assign(a, 'owner', 'an')
  fail(() => assign(b, 'owner', 'shen'), 'FULL')
  const duplicate = copy(s)
  duplicate.event.shift.participants.push({ userId: 'lin', positionId: 'safety', status: 'pending' })
  fail(() => inspect(duplicate), 'DUPLICATE')
  for (const [fields, code] of [
    [{ id: 'lead' }, 'DUPLICATE'],
    [{ minimum: -1 }, 'INVALID'],
    [{ maximum: 0 }, 'INVALID'],
    [{ minimum: 3, maximum: 2 }, 'INVALID'],
    [{ requires: ['no_such_cert'] }, 'INVALID'],
    [{ requires: ['trained', 'trained'] }, 'REQUIRES'],
    [{ signup: 'owner' }, 'OWNER'],
  ]) {
    const bad = copy(s)
    Object.assign(bad.event.rules.positions[1], fields)
    fail(() => inspect(bad), code)
  }
  const stale = copy(s)
  stale.now = stale.event.startsAt
  assert.equal(inspect(stale).opening, 'closed')
  assert.deepEqual(propose(stale).changes, [])
  fail(() => join(stale, 'an', 'assistant'), 'CLOSED')
})

test('mandatory shortage pauses new bookings, preserves old ones, and requires two fresh, distinct confirmations', () => {
  const s = ready()
  fail(() => confirm(s, 'publisher'), 'FORBIDDEN')
  rules.memberOf(s, 'owner').roles.push('publisher')
  const first = confirm(s, 'owner')
  fail(() => confirm(first, 'owner'), 'FORBIDDEN')
  const open = confirm(first, 'publisher')
  const invite = open.event.shift.invite
  fail(() => reserve(open, 'wrong'), 'INVITE')
  const booked = reserve(open)
  fail(() => reserve(booked), 'CONFLICT')
  const pause = act(booked, 'lin', { type: 'withdraw' })
  assert.equal(inspect(pause).opening, 'paused')
  assert.equal(inspect(pause).audience.people, 3)
  assert.equal(pause.event.shift.confirmations.length, 0)
  assert.deepEqual(propose(pause).changes, [])
  fail(() => act(pause, 'visitor', { type: 'book', invite, adults: 1, children: 1 }), 'CLOSED')
  const relief = act(pause, 'shen', { type: 'volunteer' })
  const assigned = approve(join(relief, 'shen', 'safety'), 'shen')
  assert.equal(inspect(assigned).opening, 'event_owner')
  const restored = grant(assigned)
  assert.equal(restored.event.shift.invite, invite)
  assert.equal(inspect(restored).opening, 'open')
  assert.equal(inspect(restored).audience.count, 1)
  const next = act(restored, 'visitor', { type: 'book', invite, adults: 1, children: 1 })
  assert.equal(inspect(next).audience.people, 5)
  const withdrawn = act(booked, 'yan', { type: 'withdraw' })
  assert.equal(inspect(withdrawn).opening, 'open')
  assert.equal(withdrawn.event.shift.confirmations.length, 2)
})

test('a revoked credential invalidates the slot and prior confirmations on the next change', () => {
  const s = reserve(grant(ready()))
  delete rules.memberOf(s, 'lin').qualifications.first_aid
  assert.equal(inspect(s).missing, 1)
  const paused = act(s, 'yan', { type: 'withdraw' })
  assert.equal(inspect(paused).opening, 'paused')
  assert.equal(paused.event.shift.confirmations.length, 0)
  assert.equal(paused.event.shift.participants.at(4).status, 'disqualified')
  assert.equal(inspect(paused).audience.count, 1)
})

test('only feasible scenarios can fill every role under all 48 combinations of demo controls', () => {
  for (const minimum of [2, 3, 4]) {
    for (let mask = 0; mask < 16; mask++) {
      const willing = !!(mask & 1),
        valid = !!(mask & 2),
        standby = !!(mask & 4),
        photographer = !!(mask & 8)
      const state = scenario({ minimum, willing, valid, standby, photographer })
      const plan = propose(state)
      // Lin is the only willing first aider. At most two other incumbents
      // and the available reserve can cover the assistant slots.
      const possible = willing && valid && minimum <= 2 + Number(standby)
      assert.equal(plan.remaining === 0, possible)
      let candidate = state
      for (const move of plan.changes) {
        candidate = join(candidate, move.userId, move.to, move.from)
        if (rules.participant(candidate.event, move.userId).status === 'pending')
          candidate = approve(candidate, move.userId)
      }
      assert.equal(inspect(candidate).missing, plan.remaining)
      assert.equal(inspect(candidate).opening, possible ? 'event_owner' : 'staffing')
    }
  }
})

test('a second pending approval cannot exceed the role limit or drop the first approval', () => {
  const s = scenario()
  s.event.rules.positions.find((p) => p.id === 'safety').maximum = 1
  rules.memberOf(s, 'shen').choices = ['safety']
  const pending = join(join(s, 'lin', 'safety', 'assistant'), 'shen', 'safety')
  const first = approve(pending, 'lin')
  assert.equal(inspect(first).rows[3].confirmed.length, 1)
  const before = copy(first)
  fail(() => approve(first, 'shen'), 'FULL')
  assert.deepEqual(first, before)
  assert.equal(rules.participant(first.event, 'shen').status, 'pending')
})

test('the matcher agrees with exhaustive search for every 3 × 3 eligibility matrix', () => {
  function best([slot, ...rest], used = []) {
    if (!slot) return 0
    const alternatives = slot
      .filter((id) => !used.includes(id))
      .map((id) => 1 + best(rest, [...used, id]))
    return Math.max(best(rest, used), ...alternatives)
  }
  for (let mask = 0; mask < 512; mask++) {
    const slots = [0, 1, 2].map((n) => [0, 1, 2].filter((person) => mask & (1 << (n * 3 + person))))
    const result = match(slots)
    assert.equal(result.size, best(slots))
    assert.equal(new Set(result.values()).size, result.size)
    for (const [id, index] of result) assert.ok(slots[index].includes(id))
  }
})
