// A deterministic teaching scenario. Actor IDs are switches in the local UI,
// not an authentication mechanism. None of these commands go to the server.
const { ensure, integer, copy, parseTime } = require('../../core/validate')
const rules = require('../../core/rules')
const { inspect, eligible } = require('./positions')
const sample = require('./scenario.json')
const family = require('../../examples/templates.json').find((t) => t.id === 'family_tour')

function scenario({
  minimum = 3,
  willing = true,
  valid = true,
  standby = true,
  photographer = true,
} = {}) {
  const { members, participants, positions, qualificationNames } = copy(sample)
  positions.find((p) => p.id === 'assistant').minimum = integer(minimum, '助教人数', 2, 4)
  const policy = { ...copy(family), positions }
  delete policy.staff
  const event = {
    id: 'trial',
    stage: 'published',
    ownerId: 'owner',
    startsAt: parseTime('2027-04-10 09:30'),
    rules: policy,
    qualificationNames,
    shift: {
      participants: participants.filter((p) => photographer || p.positionId !== 'photographer'),
      bookings: [],
      confirmations: [],
      paused: false,
      invite: null,
    },
  }
  const lin = members.find((m) => m.id === 'lin')
  if (!willing) lin.choices = ['assistant']
  if (!valid) lin.qualifications.first_aid = rules.endTime(event) - 60000
  if (!standby) members.find((m) => m.id === 'an').choices = []
  return { event, members, now: parseTime('2027-04-06 09:00') }
}

function reconcile(state) {
  const { event, members, now } = state
  const { shift } = event
  for (const entry of shift.participants) {
    if (!['confirmed', 'pending'].includes(entry.status)) continue
    const position = event.rules.positions.find((p) => p.id === entry.positionId)
    const person = members.find((m) => m.id === entry.userId)
    if (!person || !eligible(event, person, position, now)) entry.status = 'disqualified'
  }
  const { missing, opening } = inspect(state)
  if (missing && (shift.confirmations.length || shift.invite)) {
    shift.paused = true
    shift.confirmations = []
  } else if (['open', 'full'].includes(opening)) {
    shift.paused = false
    shift.invite ||= 'local-invitation'
  }
}

function act(original, actorId, action) {
  const state = copy(original)
  const { event, members, now } = state
  const { shift } = event
  const actor = rules.memberOf(state, actorId)
  const isOwner = actorId === event.ownerId && rules.hasRole(actor, 'owner')
  const owner = () => ensure(isOwner, 'FORBIDDEN', '请由本场领队操作')
  ensure(rules.accepting(event, now), 'CLOSED', '活动已截止')
  reconcile(state)
  switch (action.type) {
    case 'volunteer':
      // An off-roster standby can explicitly opt into relief duty after a shortage.
      ensure(actor.id === 'shen' && shift.paused, 'FORBIDDEN', '仅用于补招演示')
      actor.choices = ['safety']
      break
    case 'join': {
      const position = event.rules.positions.find((p) => p.id === action.positionId)
      ensure(position && position.signup !== 'owner', 'POSITION', '不能报名此岗位')
      const assigned = position.signup === 'assigned'
      if (assigned) owner()
      else ensure(!action.userId, 'FORBIDDEN', '由本人申请')
      const person = assigned ? rules.memberOf(state, action.userId) : actor
      ensure(person.choices?.includes(position.id), 'CONSENT', '未表达此岗位意愿')
      ensure(eligible(event, person, position, now), 'INELIGIBLE', '不符合岗位要求')
      const current = rules.participant(event, person.id)
      if (current) {
        ensure(
          !assigned &&
            action.transferFrom === current.positionId &&
            current.status === 'confirmed' &&
            current.positionId !== position.id,
          'DUPLICATE',
          '须由本人明确同意调岗',
        )
        current.status = 'transferred'
      } else ensure(!action.transferFrom, 'STALE', '原岗位已变化')
      const row = inspect(state).rows.find((r) => r.id === position.id)
      ensure(row.maximum === null || row.confirmed.length < row.maximum, 'FULL', '岗位已满')
      shift.participants.push({
        userId: person.id,
        positionId: position.id,
        status: position.signup === 'review' ? 'pending' : 'confirmed',
      })
      break
    }
    case 'approve': {
      owner()
      const current = rules.participant(event, action.userId)
      ensure(current?.status === 'pending', 'STAGE', '没有待审核申请')
      current.status = 'confirmed'
      // The final inspection also checks the maximum after concurrent approvals.
      break
    }
    case 'withdraw': {
      const entry = rules.participant(event, actorId)
      ensure(entry, 'STAGE', '没有报名')
      entry.status = 'cancelled'
      actor.choices = []
      break
    }
    case 'confirm': {
      const step = inspect(state).opening
      ensure(rules.canConfirm(event, actor, step), 'FORBIDDEN', '人数、资格或确认顺序不满足条件')
      shift.confirmations.push({ step, by: actorId, at: now })
      break
    }
    case 'book': {
      ensure(rules.hasInvite(event, action.invite), 'INVITE', '无效邀请')
      ensure(inspect(state).opening === 'open', 'CLOSED', '新预约尚未开放')
      ensure(
        actorId !== event.ownerId &&
          !rules.participant(event, actorId) &&
          !rules.booking(event, actorId),
        'CONFLICT',
        '此账号已有安排',
      )
      const counts = rules.allocate(event, action.adults, action.children)
      shift.bookings.push({ userId: actorId, status: 'confirmed', ...counts })
      break
    }
    default:
      ensure(false, 'INVALID', '未知试算动作')
  }
  reconcile(state)
  return state
}

module.exports = { scenario, act }
