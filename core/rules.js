// No storage or platform calls here. Both the UI projection and the command handler
// use these decisions. Staff, audience and the event lifecycle are separate axes.
const { ensure, RuleError } = require('./validate')
const { capacity, partySize, inWindow } = require('./service')

const { memberOf, canLead, canReview, personFor } = require('./organization/authority')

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
  if (user.admin || (event.ownerId === user.id && canLead(event, user)) || canReview(event, user))
    return true
  if (['pending', 'returned'].includes(event.stage)) return false
  if (user.status === 'active' || participant(event, user.id) || booking(event, user.id)) return true
  return hasInvite(event, token) && event.stage === 'published'
}

function eligibility(event, person, at = 0) {
  if (event.ownerId === person.id) return '本场负责人不能兼任本场岗位'
  if (person.status !== 'active') return '仅限在册成员'
  // A certificate which covered the whole shift may expire before the
  // coordinator enters a signed roster. Revoked qualifications still fail.
  const through = Math.max(at, endTime(event))
  for (const key of event.rules.staff.requires) {
    const until = person.qualifications[key]
    if (until !== null && !(Number.isFinite(until) && until >= through)) {
      return '缺少有效资质「' + (event.qualificationNames[key] || key) + '」，须覆盖本场结束时间'
    }
  }
  if (booking(event, person.id)) return '同一账号不能同时担任工作人员和外部参与者'
  return ''
}

function staffing(state, event) {
  if (event.shift.finalStaff) return { ...event.shift.finalStaff }
  const { minimum, maximum } = event.rules.staff
  let confirmed = 0,
    pending = 0,
    checked = 0,
    arrived = 0,
    registered = 0
  const live = ['published', 'checkin', 'running'].includes(event.stage)
  for (const p of event.shift.participants) {
    if (p.status === 'pending') pending++
    if (p.checkedAt) arrived++
    if (!p.replaces && ['confirmed', 'replaced'].includes(p.status)) registered++
    if (p.status !== 'confirmed') continue
    if (live && eligibility(event, memberOf(state, p.userId))) continue
    confirmed++
    if (p.checkedAt) checked++
  }
  return {
    confirmed,
    checked,
    arrived,
    registered,
    attendanceGap: Math.max(0, minimum - checked),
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

function leadActive(state, event, now) {
  return canLead(event, personFor(state, event.ownerId, now))
}
function status(state, event, now) {
  const staff = staffing(state, event)
  const audience = occupancy(event)
  const acceptingNow = accepting(event, now)
  const stopped = acceptingNow && !leadActive(state, event, now)
  const live = acceptingNow && !stopped
  const shift = event.shift
  const next = event.rules.opening.approvals[shift.confirmations.length]
  let opening = 'none'
  if (audience) {
    if (stopped) opening = 'paused'
    else if (!live) opening = 'closed'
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
  return { staff, audience, opening, recruiting, live, ...(stopped ? { paused: true } : {}) }
}

function checkStaff(state, event, person, now, manual = false) {
  ensure(accepting(event, now), 'CLOSED', '本场未开放招募或已截止')
  ensure(leadActive(state, event, now), 'CLOSED', '本场暂缓新增报名，请联系组织负责人')
  const reason = eligibility(event, person)
  ensure(!reason, 'INELIGIBLE', reason)
  ensure(!participant(event, person.id), 'DUPLICATE', '已提交过本场报名')
  ensure(
    (event.rules.staff.signup === 'assigned') === manual,
    'SIGNUP_FLOW',
    manual ? '当前岗位未启用指派' : '本场由负责人指派',
  )
  ensure(!staffing(state, event).full, 'FULL', '岗位人数已满')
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

function pendingResults(event) {
  const { hours, grant } = event.rules.settlement
  return (
    event.stage === 'closed' &&
    (hours === 'approved_minutes' || !!grant) &&
    event.shift.participants.some((p) => p.checkedAt && !p.outcome)
  )
}
function transferable(event) {
  return (
    ['pending', 'returned', 'published', 'checkin', 'running'].includes(event.stage) ||
    pendingResults(event)
  )
}
function successor(event, admin, person) {
  return (
    person.id !== admin.id &&
    person.id !== event.ownerId &&
    canLead(event, person) &&
    !participant(event, person.id) &&
    !event.shift.participants.some((p) => p.userId === person.id && p.checkedAt) &&
    !booking(event, person.id)
  )
}
function mayBegin(state, event, ctx) {
  ensure(event.stage === 'checkin', 'STAGE', '请先开启现场签到，勿重复开场')
  const staff = staffing(state, event)
  ensure(!staff.attendanceGap, 'SHORTAGE', '还有 ' + staff.attendanceGap + ' 名合格人员需到场签到')
  ensure(ctx.now < endTime(event), 'LATE', '已超过本场计划结束时间')
  ensure(
    (ctx.demo || ctx.now >= event.startsAt) && (!event.delay || ctx.now >= event.delay.until),
    'EARLY',
    '尚未到约定的开场时间',
  )
}
function paperWindow(event, now) {
  return ['published', 'checkin'].includes(event.stage) && now >= endTime(event)
}
function paperKickoff(state, event, now, actual) {
  ensure(
    paperWindow(event, now) && event.stage === 'checkin',
    'STAGE',
    '仅在计划结束后按现场记录补录开场',
  )
  ensure(
    actual >= (event.delay?.until || event.startsAt) && actual < endTime(event),
    'WINDOW',
    '实际开场必须在约定开场与原定结束时间之间',
  )
  // Paper times have minute precision. A later arrival must not retroactively
  // satisfy the minimum. The roster and qualifications are checked again.
  const present = event.shift.participants.filter(
    (p) =>
      p.status === 'confirmed' &&
      p.checkedAt &&
      p.checkedAt < actual + 60000 &&
      !eligibility(event, memberOf(state, p.userId)),
  )
  ensure(
    present.length >= event.rules.staff.minimum,
    'SHORTAGE',
    '按该开场时刻核对，合格签到人数不足。请先核对纸质签到表',
  )
}
function canSubstitute(event, person, now) {
  return (
    now < endTime(event) &&
    !eligibility(event, person) &&
    !event.shift.participants.some(
      (p) => p.userId === person.id && ['pending', 'confirmed', 'replaced'].includes(p.status),
    )
  )
}
function canConfirm(event, user, step) {
  if (step === 'event_owner') return event.ownerId === user.id && canLead(event, user)
  if (step === 'publisher')
    return hasRole(user, 'publisher') && !event.shift.confirmations.some((c) => c.by === user.id)
  return false
}

function canShare(event, user) {
  const approvals = event.rules.opening.approvals
  if (approvals.includes('publisher')) return hasRole(user, 'publisher')
  return user.id === event.ownerId && canLead(event, user)
}

function mayStart(state, event, ctx) {
  ensure(event.stage === 'published', 'STAGE', '本场尚未发布或已开始')
  ensure(!staffing(state, event).missing, 'SHORTAGE', '岗位人数尚未达标')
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
  canLead,
  leadActive,
  canReview,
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
  pendingResults,
  transferable,
  canConfirm,
  canShare,
  mayStart,
  mayBegin,
  paperWindow,
  paperKickoff,
  canSubstitute,
  endTime,
  reasonFor,
}
