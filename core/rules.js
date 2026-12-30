// No storage or platform calls here. Both the UI projection and the command handler
// use these decisions. Staff, audience and the event lifecycle are separate axes.
const { ensure, RuleError } = require('./validate')
const { capacity, partySize, inWindow } = require('./service')

function memberOf(state, id) {
  return (
    state.members.find((m) => m.id === id) || {
      id,
      name: '',
      status: 'visitor',
      roles: [],
      qualifications: {},
    }
  )
}

function hasRole(person, role) {
  return person.status === 'active' && person.roles.includes(role)
}

function participant(event, id) {
  return event.shift.participants.find(
    (p) => p.userId === id && ['pending', 'confirmed'].includes(p.status),
  )
}

function booking(event, id) {
  return event.shift.bookings.find((b) => b.userId === id && b.status === 'confirmed')
}

function hasInvite(event, token) {
  return !!event.shift.invite && event.shift.invite === token
}

function canSee(event, user, token) {
  if (user.admin || event.ownerId === user.id) return true
  if (['pending', 'returned'].includes(event.stage)) return false
  if (user.status === 'active' || participant(event, user.id) || booking(event, user.id)) return true
  return hasInvite(event, token) && event.stage === 'published'
}

function eligibility(event, person, now) {
  if (event.ownerId === person.id) return '本场负责人不能兼任本场岗位'
  if (person.status !== 'active') return '仅限在册成员'
  const through = Math.max(now, endTime(event))
  for (const key of event.rules.staff.requires) {
    const until = person.qualifications[key]
    if (until !== null && !(Number.isFinite(until) && until >= through)) {
      return '缺少有效资质「' + (event.qualificationNames[key] || key) + '」，须覆盖本场结束时间'
    }
  }
  if (booking(event, person.id)) return '同一账号不能同时担任工作人员和外部参与者'
  return ''
}

function staffing(state, event, now) {
  const { minimum, maximum } = event.rules.staff
  let confirmed = 0,
    pending = 0
  for (const p of event.shift.participants) {
    if (p.status === 'pending') pending++
    if (p.status !== 'confirmed') continue
    // Qualification changes must not rewrite a closed roster.
    if (event.stage !== 'published' || !eligibility(event, memberOf(state, p.userId), now)) confirmed++
  }
  return {
    confirmed,
    pending,
    minimum,
    maximum,
    missing: Math.max(0, minimum - confirmed),
    full: maximum !== null && confirmed >= maximum,
  }
}

function reservations(event) {
  const a = event.rules.audience
  if (!a) return null
  const pool = capacity(new Map(Object.entries(a.capacity)))
  let count = 0
  for (const b of event.shift.bookings) {
    if (b.status !== 'confirmed') continue
    const missing = pool.reserve(partySize(b.adults, b.children, a.unit === 'household'))
    ensure(!missing.length, 'CAPACITY', '原有预约已超过活动上限，请核对数据')
    count++
  }
  return { pool, count }
}

function occupancy(event) {
  const a = event.rules.audience
  if (!a) return null
  const { pool, count } = reservations(event)
  const people = pool.amount('people'),
    children = pool.amount('children'),
    adults = people - children
  const family = a.unit === 'household'
  const peopleLeft = pool.remaining('people')
  const childrenLeft = pool.remaining('children')
  const remaining = family
    ? Math.max(0, Math.min(childrenLeft, peopleLeft === null ? childrenLeft : peopleLeft - 1))
    : peopleLeft
  return { count, adults, children, people, peopleLeft, childrenLeft, remaining, full: remaining === 0 }
}

function accepting(event, now) {
  return event.stage === 'published' && inWindow(now, null, event.startsAt)
}

function status(state, event, now) {
  const staff = staffing(state, event, now)
  const audience = occupancy(event)
  const live = accepting(event, now)
  const shift = event.shift
  const next = event.rules.opening.approvals[shift.confirmations.length]
  let opening = 'none'
  if (audience) {
    if (!live) opening = 'closed'
    else if (staff.missing > 0) opening = shift.paused ? 'paused' : 'staffing'
    else if (next) opening = next
    else if (
      event.rules.opening.leadMinutes &&
      now < event.startsAt - event.rules.opening.leadMinutes * 60000
    )
      opening = 'scheduled'
    else opening = audience.full ? 'full' : 'open'
  }
  const recruiting = !live
    ? 'closed'
    : staff.full
      ? 'full'
      : staff.missing && shift.paused
        ? 'urgent'
        : 'open'
  return { staff, audience, opening, recruiting, live }
}

function checkStaff(state, event, person, now, manual = false) {
  ensure(accepting(event, now), 'CLOSED', '本场未开放招募或已截止')
  const reason = eligibility(event, person, now)
  ensure(!reason, 'INELIGIBLE', reason)
  ensure(!participant(event, person.id), 'DUPLICATE', '已提交过本场报名')
  ensure(
    (event.rules.staff.signup === 'assigned') === manual,
    'SIGNUP_FLOW',
    manual ? '当前岗位未启用指派' : '本场由负责人指派',
  )
  ensure(!staffing(state, event, now).full, 'FULL', '岗位人数已满')
}

function checkBooking(state, event, user, token, now) {
  ensure(hasInvite(event, token), 'INVITE', '请从有效邀请进入')
  ensure(!booking(event, user.id), 'DUPLICATE', '每个账号每场只可保留一笔预约')
  ensure(
    !participant(event, user.id) && user.id !== event.ownerId,
    'CONFLICT',
    '本场工作人员不能同时预约',
  )
  const { opening } = status(state, event, now)
  ensure(opening !== 'full', 'FULL', '名额已满')
  ensure(opening === 'open', 'CLOSED', '暂未开放新预约')
}

function allocate(event, adults, children) {
  const used = reservations(event)
  ensure(used, 'NO_AUDIENCE', '本场不接受外部预约')
  const missing = used.pool.reserve(
    partySize(adults, children, event.rules.audience.unit === 'household'),
  )
  ensure(!missing.includes('children'), 'CHILD_CAPACITY', '儿童名额不足，请调整预约人数')
  ensure(!missing.includes('people'), 'PEOPLE_CAPACITY', '总人数超过剩余容量，未占用名额')
  return { adults, children }
}

function successor(event, admin, person) {
  return (
    person.id !== admin.id &&
    person.id !== event.ownerId &&
    hasRole(person, 'owner') &&
    !participant(event, person.id) &&
    !booking(event, person.id)
  )
}
function canConfirm(event, user, step) {
  if (step === 'event_owner') return event.ownerId === user.id && hasRole(user, 'owner')
  if (step === 'publisher')
    return hasRole(user, 'publisher') && !event.shift.confirmations.some((c) => c.by === user.id)
  return false
}

function canShare(event, user) {
  const approvals = event.rules.opening.approvals
  if (approvals.includes('publisher')) return hasRole(user, 'publisher')
  return user.id === event.ownerId && hasRole(user, 'owner')
}

function mayStart(state, event, ctx) {
  ensure(event.stage === 'published', 'STAGE', '本场尚未发布或已开始')
  ensure(!staffing(state, event, ctx.now).missing, 'SHORTAGE', '岗位人数尚未达标')
  ensure(ctx.demo || ctx.now >= event.startsAt - 30 * 60000, 'EARLY', '距开场 30 分钟内可开启签到')
  ensure(ctx.now < endTime(event), 'LATE', '已超过本场计划结束时间')
}

function endTime(event) {
  return event.startsAt + event.rules.minutes * 60000
}

// Return a user-facing reason for a disabled action without swallowing programming errors.
function reasonFor(check) {
  try {
    check()
    return ''
  } catch (error) {
    if (error instanceof RuleError) return error.message
    throw error
  }
}

module.exports = {
  memberOf,
  hasRole,
  participant,
  booking,
  hasInvite,
  canSee,
  eligibility,
  staffing,
  occupancy,
  accepting,
  status,
  checkStaff,
  checkBooking,
  allocate,
  successor,
  canConfirm,
  canShare,
  mayStart,
  endTime,
  reasonFor,
}
