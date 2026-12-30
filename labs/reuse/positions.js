// An opt-in experiment for a published shift. Never read or rewrite deployment data.
const rules = require('../../core/rules')
const { ensure, identifier, integer, keys, oneOf, text, copy } = require('../../core/validate')

// A view over a v1 snapshot. An owner is not a new required slot in old events.
function fromSingle(event) {
  const snapshot = copy(event)
  snapshot.rules.positions = [{ ...snapshot.rules.staff, id: 'primary' }]
  delete snapshot.rules.staff
  for (const row of snapshot.shift.participants) row.positionId = 'primary'
  return snapshot
}

function validatePositions(positions, names) {
  ensure(
    Array.isArray(positions) && positions.length > 0 && positions.length <= 16,
    'POSITIONS',
    '请选择 1 至 16 个岗位',
  )
  const ids = new Set()
  let owner = false
  for (const p of positions) {
    keys(p, ['id', 'role', 'minimum', 'maximum', 'requires', 'signup'], '岗位')
    identifier(p.id, '岗位标识')
    text(p.role, '岗位名称', 12)
    ensure(!ids.has(p.id), 'DUPLICATE', '岗位标识重复')
    ids.add(p.id)
    integer(p.minimum, '最低人数', 0, 500)
    if (p.maximum !== null) integer(p.maximum, '人数上限', Math.max(1, p.minimum), 500)
    oneOf(p.signup, ['instant', 'review', 'assigned', 'owner'], '报名方式')
    if (p.signup === 'owner') {
      ensure(!owner && p.minimum === 1 && p.maximum === 1, 'OWNER', '只允许一个固定的负责人岗位')
      owner = true
    }
    ensure(
      Array.isArray(p.requires) && new Set(p.requires).size === p.requires.length,
      'REQUIRES',
      '请检查资质列表',
    )
    for (const key of p.requires) oneOf(key, Object.keys(names), '所需资质')
  }
}

function eligible(event, person, position, now) {
  if (position.signup === 'owner') {
    const through = Math.max(now, rules.endTime(event))
    return (
      person.id === event.ownerId &&
      rules.hasRole(person, 'owner') &&
      !rules.booking(event, person.id) &&
      position.requires.every((key) => {
        const until = person.qualifications[key]
        return until === null || (Number.isFinite(until) && until >= through)
      })
    )
  }
  return !rules.eligibility({ ...event, rules: { ...event.rules, staff: position } }, person, now)
}

function inspect(state) {
  const { event, members, now } = state
  const positions = event.rules.positions
  validatePositions(positions, event.qualificationNames)
  ensure(event.stage === 'published', 'STAGE', '仅试算已发布、未开场的活动')
  const people = new Map(members.map((m) => [m.id, m]))
  ensure(people.size === members.length, 'DUPLICATE', '成员标识重复')
  const byPosition = new Map(
    positions.map((p) => [p.id, { ...p, confirmed: [], pending: [], invalid: [] }]),
  )
  const used = new Set([event.ownerId])
  for (const record of event.shift.participants) {
    if (!['pending', 'confirmed'].includes(record.status)) continue
    const row = byPosition.get(record.positionId)
    ensure(row && row.signup !== 'owner', 'POSITION', '岗位无效或已固定')
    ensure(!used.has(record.userId), 'DUPLICATE', '同一人每班限一个有效岗位')
    used.add(record.userId)
    const person = people.get(record.userId)
    if (person && eligible(event, person, row, now)) row[record.status].push(record.userId)
    else row.invalid.push(record.userId)
  }
  const rows = [...byPosition.values()]
  for (const row of rows) {
    if (row.signup === 'owner') {
      const owner = people.get(event.ownerId)
      if (owner && eligible(event, owner, row, now)) row.confirmed.push(owner.id)
      else row.invalid.push(event.ownerId)
    }
    ensure(row.maximum === null || row.confirmed.length <= row.maximum, 'FULL', '超出岗位上限')
    row.missing = Math.max(0, row.minimum - row.confirmed.length)
  }
  const missing = rows.reduce((n, r) => n + r.missing, 0)
  const { shift } = event
  const next = event.rules.opening.approvals[shift.confirmations.length]
  const audience = rules.occupancy(event)
  let opening = 'none'
  if (audience) {
    if (!rules.accepting(event, now)) opening = 'closed'
    else if (missing) opening = shift.paused ? 'paused' : 'staffing'
    else opening = next || (audience.full ? 'full' : 'open')
  }
  return { rows, missing, opening, audience }
}

// Unweighted maximum matching. Each edge means both qualified AND willing.
// Try free candidates before moving a matched person. The result is a suggestion
// only. It never gives approval, cancels someone or makes a booking.
function match(slots) {
  const slotFor = new Map()
  function place(slot, seen) {
    for (const id of slots[slot]) {
      if (!slotFor.has(id)) {
        slotFor.set(id, slot)
        return true
      }
    }
    for (const id of slots[slot]) {
      if (seen.has(id)) continue
      seen.add(id)
      if (place(slotFor.get(id), seen)) {
        slotFor.set(id, slot)
        return true
      }
    }
    return false
  }
  for (let i = 0; i < slots.length; i++) place(i, new Set())
  return slotFor
}

function propose(state) {
  const { event, members, now } = state
  const { rows, missing } = inspect(state)
  const current = new Map()
  const locked = new Set([event.ownerId])
  for (const row of rows) {
    for (const id of row.confirmed) current.set(id, row.id)
    for (const id of [...row.pending, ...row.invalid]) locked.add(id)
  }
  const slots = []
  const pool = members.filter((m) => !locked.has(m.id))
  const fixed = rows.filter((r) => r.signup === 'owner').reduce((n, r) => n + r.missing, 0)
  for (const row of rows) {
    if (row.signup === 'owner' || row.minimum === 0) continue
    const candidates = pool.filter(
      (person) =>
        current.get(person.id) === row.id ||
        (person.choices?.includes(row.id) && eligible(event, person, row, now)),
    )
    const priority = (m) => (current.get(m.id) === row.id ? 0 : current.has(m.id) ? 2 : 1)
    candidates.sort((a, b) => priority(a) - priority(b))
    const ids = candidates.map((p) => p.id)
    for (let i = 0; i < row.minimum; i++) slots.push({ positionId: row.id, ids })
  }
  const result = match(slots.map((s) => s.ids))
  const remaining = slots.length - result.size + fixed
  const changes = []
  if (remaining < missing && rules.accepting(event, now)) {
    for (const [userId, index] of result) {
      const from = current.get(userId) || null
      const to = slots[index].positionId
      if (from !== to) changes.push({ userId, from, to })
    }
  }
  return { remaining, changes }
}

module.exports = { fromSingle, validatePositions, eligible, inspect, match, propose }
