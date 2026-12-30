const { ensure, localTime, copy } = require('../validate')
const { parties, newTask } = require('../service')
const rules = require('../rules')
const { checkContext, userFor } = require('../engine')
const { defaults } = require('./plan')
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
  const actor = { actor: user.name || '管理员', now: ctx.now }
  const plan = {
    ...defaults(family ? 'family' : 'individual'),
    role: event.rules.staff.role,
    resource: event.rules.name,
    limit: audience?.capacity.people || 0,
    children: audience?.capacity.children || 0,
    hours: event.rules.settlement.hours === 'approved_minutes',
    until: localTime(event.startsAt),
    from: event.rules.opening.leadMinutes
      ? localTime(event.startsAt - event.rules.opening.leadMinutes * 60000)
      : '',
    notice: event.location,
  }
  const p = create(
    {
      id: 'activity_' + team.key + '_' + event.id,
      teamKey: team.key,
      team: team.brand.team,
      color: team.theme.primary,
      sample: !!ctx.demo,
      title: team.brand.headline,
      name: event.title,
      plan,
    },
    actor,
  )
  const batch = p.batches[0]
  for (const booking of event.shift.bookings.filter((b) => b.status === 'confirmed')) {
    const values = {
      code: booking.id,
      reference: booking.name,
      area: event.rules.name,
      ...(booking.parties || parties({}, booking.name)),
      ...(family ? { adults: String(booking.adults), children: String(booking.children) } : {}),
    }
    const row = entry(plan, 'demands', batch.demands.length + 1, 1, 'activity', { values })
    row.task = copy(booking.task || newTask())
    batch.demands.push(row)
  }
  const slots = []
  for (const participant of event.shift.participants.filter((p) => p.status === 'confirmed')) {
    const member = rules.memberOf(state, participant.userId)
    const id = batch.volunteers.length + 1
    const values = {
      code: participant.id,
      name: member.name,
      skills: event.rules.staff.requires.map((k) => event.qualificationNames[k]).join('、'),
    }
    batch.volunteers.push(entry(plan, 'volunteers', id, 1, 'activity', { values }))
    const paid = participant.outcome?.minutes
    slots.push({
      person: id,
      checkedAt: participant.checkedAt,
      minutes: paid ?? null,
      by: paid ? '原活动负责人' : '',
      at: paid ? participant.outcome.at : null,
    })
  }
  if (slots.length)
    batch.shifts.push({
      id: 1,
      role: plan.role,
      area: '',
      start: localTime(event.startsAt),
      requires: '',
      minutes: event.rules.minutes,
      minimum: event.rules.staff.minimum,
      maximum: event.rules.staff.maximum ?? 500,
      slots,
    })
  p.audit[0] = note(1, actor, '从活动转入有效预约、已确认岗位及已核定分钟，原活动继续独立运行')
  return restore(p)
}
module.exports = { fromActivity }
