const { ensure, localTime, copy, legacyLine } = require('../validate')
const { parties, newTask } = require('../service')
const rules = require('../rules')
const { checkContext, userFor } = require('../engine')
const { defaults, formulaMark, normalize } = require('./plan')
const { attendanceWindow } = require('./shifts')
const { entry, create, note } = require('./project')
const { restore } = require('./portable')

// An explicit, one-way operational snapshot. Accounts, invitations, membership,
// approval powers, check-in secrets and the original ledger never travel with it.
function fromActivity(state, ctx, eventId) {
  checkContext(state, ctx)
  const user = userFor(state, ctx)
  const event = state.events.find((e) => e.id === eventId)
  ensure(
    event && (user.admin || (user.id === event.ownerId && rules.hasRole(user, 'owner'))),
    'FORBIDDEN',
    '仅管理员或本场负责人可以交接',
  )
  const { team } = ctx.config
  const audience = event.rules.audience
  const family = audience?.unit === 'household'
  const clean = (s, fallback) => legacyLine(s.split(formulaMark).join(' '), fallback)
  const actor = { actor: clean(user.name, '管理员'), now: ctx.now }
  const plan = {
    ...defaults(family ? 'family' : 'individual'),
    role: clean(event.rules.staff.role, '工作人员'),
    resource: clean(event.rules.name, '活动'),
    limit: audience?.capacity.people || 0,
    children: audience?.capacity.children || 0,
    hours: event.rules.settlement.hours === 'approved_minutes',
    until: localTime(event.startsAt),
    from: event.rules.opening.leadMinutes
      ? localTime(event.startsAt - event.rules.opening.leadMinutes * 60000)
      : '',
    notice: clean(event.location),
  }
  const p = create(
    {
      id: 'activity_' + team.key + '_' + event.id,
      teamKey: team.key,
      team: clean(team.brand.team, '原团队'),
      color: team.theme.primary,
      sample: !!ctx.demo,
      title: clean(team.brand.headline, '活动交接'),
      name: clean(event.title, event.id),
      plan,
    },
    actor,
  )
  const batch = p.batches[0]
  for (const booking of event.shift.bookings.filter((b) => b.status === 'confirmed')) {
    const reference = clean(booking.name, booking.id)
    const links = Object.fromEntries(
      Object.entries(booking.parties || {}).map(([key, v]) => [key, clean(v)]),
    )
    const values = {
      code: booking.id,
      reference,
      area: plan.resource,
      ...parties(links, reference),
      ...(family ? { adults: String(booking.adults), children: String(booking.children) } : {}),
    }
    const row = entry(plan, 'demands', batch.demands.length + 1, 1, 'activity', { values })
    row.task = copy(booking.task || newTask())
    if (row.task.delivery) {
      const d = row.task.delivery
      d.by = clean(d.by, '活动负责人')
      d.confirmedBy = clean(d.confirmedBy)
      d.note =
        d.note
          .split('\n')
          .map((s) => clean(s))
          .join('\n') || (row.task.stage === 'issue' ? '请核对原活动记录' : '')
    }
    batch.demands.push(row)
  }
  const slots = []
  const scheduled = { start: localTime(event.startsAt), minutes: event.rules.minutes }
  const participants = event.shift.participants.filter(
    (p) => p.status === 'confirmed' || (p.status === 'replaced' && p.checkedAt),
  )
  // Current staff fill the planned positions. Keep the hours and proof of
  // earlier shifts separately if a replacement would take us over capacity.
  participants.sort((a, b) => Number(a.status === 'replaced') - Number(b.status === 'replaced'))
  for (const participant of participants) {
    const member = rules.memberOf(state, participant.userId)
    const id = batch.volunteers.length + 1
    const values = {
      code: participant.id,
      name: clean(member.name, participant.id),
      skills: event.rules.staff.requires.map((k) => clean(event.qualificationNames[k])).join('、'),
    }
    batch.volunteers.push(entry(plan, 'volunteers', id, 1, 'activity', { values }))
    const paid = participant.outcome?.minutes
    const owner = normalize(values.name) === '原活动负责人' ? '原场领队' : '原活动负责人'
    const amendment = participant.amendment
    // Local role rehearsals can run before the scheduled date. A simulated
    // arrival outside the real window cannot serve as paper evidence.
    const paper =
      amendment &&
      attendanceWindow(scheduled, participant.checkedAt) &&
      (!paid || participant.outcome.at >= event.startsAt)
    slots.push({
      person: id,
      checkedAt: participant.checkedAt,
      minutes: paid ?? null,
      by: paid ? owner : '',
      at: paid ? participant.outcome.at : null,
      ...(paper
        ? {
            attendance: {
              method: 'paper',
              by: '原活动登记人',
              recordedAt: amendment.recordedAt,
              reason: clean(amendment.reason, '请核对原现场记录'),
            },
          }
        : {}),
    })
  }
  // An uncapped event can exceed a single shift. Keep stable person IDs
  // and count the event's minimum only once.
  for (let offset = 0; offset < slots.length;) {
    const maximum = offset === 0 ? (event.rules.staff.maximum ?? 500) : 500
    batch.shifts.push({
      id: batch.shifts.length + 1,
      role: plan.role,
      area: '',
      ...scheduled,
      requires: '',
      minimum: offset === 0 ? event.rules.staff.minimum : 0,
      maximum,
      slots: slots.slice(offset, offset + maximum),
    })
    offset += maximum
  }
  p.audit[0] = note(1, actor, '从活动转入有效预约、已确认岗位及已核定分钟，原活动继续独立运行')
  return restore(p)
}
module.exports = { fromActivity }
