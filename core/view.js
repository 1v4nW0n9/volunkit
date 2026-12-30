const { checkContext, userFor } = require('./engine')
const { copy, localTime, ensure } = require('./validate')
const r = require('./rules')
const service = require('./service')
const { handoffRow } = require('./event-helpers')
const { grantFor } = require('./work/wechat')

function roster(state, event) {
  return event.shift.participants
    .filter(
      (p) =>
        ['confirmed', 'pending', 'replaced'].includes(p.status) ||
        (p.status === 'cancelled' && p.checkedAt),
    )
    .map((p) => ({
      userId: p.userId,
      name: r.memberOf(state, p.userId).name,
      status: p.status,
      checkedAt: p.checkedAt,
      ...(p.amendment ? { amendment: p.amendment } : {}),
      ...(p.status === 'replaced' ? { reason: p.reason } : {}),
      substitute: !!p.replaces,
      unfit:
        ['checkin', 'running'].includes(event.stage) && p.status === 'confirmed'
          ? r.eligibility(event, r.memberOf(state, p.userId))
          : '',
      outcome: p.outcome ? { minutes: p.outcome.minutes || 0, grant: p.outcome.grant || '' } : null,
    }))
}

function projectEvent(state, ctx, event, user, token) {
  const { now } = ctx
  const { stage, shift, rules: policy } = event
  const status = r.status(state, event, now)
  const own = r.hasRole(user, 'owner') && event.ownerId === user.id
  const mine = r.participant(event, user.id)
  const reservation = r.booking(event, user.id)
  const invited = r.hasInvite(event, token)
  const reason = r.reasonFor(() => r.checkStaff(state, event, user, now))
  const mayBook = r.reasonFor(() => r.checkBooking(state, event, user, token, now))
  const startReason = r.reasonFor(() => r.mayStart(state, event, ctx))
  const onSite = ['checkin', 'running'].includes(stage)
  const paper = r.paperWindow(event, now)
  const transferable = r.transferable(event)
  const beginReason = r.reasonFor(() => r.mayBegin(state, event, ctx))
  const can = {
    review:
      user.admin && stage === 'pending' && user.id !== event.ownerId && user.id !== event.creatorId,
    takeover: user.admin && transferable,
    offerHandoff: own && transferable,
    reviewHandoff:
      user.admin &&
      transferable &&
      !!event.handoff &&
      ![event.ownerId, event.handoff.to].includes(user.id),
    substitute: own && onSite && now < r.endTime(event),
    begin: own && !beginReason,
    delay: own && stage === 'checkin' && now < r.endTime(event),
    backfill: own && (onSite || stage === 'closed'),
    resubmit: own && stage === 'returned',
    enroll: !reason,
    withdraw: !!mine && stage === 'published',
    assign: own && policy.staff.signup === 'assigned' && status.live && !status.staff.full,
    confirm: r.canConfirm(event, user, status.opening),
    book: !mayBook,
    release: !!reservation && stage === 'published',
    share: ['scheduled', 'open', 'full'].includes(status.opening) && r.canShare(event, user),
    start: own && !startReason,
    openPaper: own && paper && stage === 'published',
    beginPaper: own && paper && stage === 'checkin',
    renewCode: own && onSite && now < r.endTime(event),
    close: own && stage === 'running',
    cancel: own && ['published', 'pending', 'returned', 'checkin'].includes(stage),
    checkin:
      onSite &&
      now < r.endTime(event) &&
      !!mine &&
      mine.status === 'confirmed' &&
      mine.checkedAt === null &&
      !r.eligibility(event, user),
  }
  const staffVisible = user.status === 'active' || user.admin || !!mine
  const showRoster = own || user.admin
  const dto = {
    id: event.id,
    title: event.title,
    location: event.location,
    note: event.note,
    start: localTime(event.startsAt),
    end: localTime(r.endTime(event)),
    stage,
    feedback: event.feedback,
    interrupted: !!event.interrupted,
    delayedTo: event.delay ? localTime(event.delay.until) : '',
    began: event.beganAt ? localTime(event.beganAt) : '',
    onPaper: !!event.paperStart,
    own,
    invited,
    can,
    status,
    template: policy.name,
    version: policy.version,
    art: policy.art,
    audience: policy.audience,
    opensAt: policy.opening.leadMinutes
      ? localTime(event.startsAt - policy.opening.leadMinutes * 60000)
      : '',
    minutes: policy.minutes,
    myBooking: reservation
      ? {
          name: reservation.name,
          adults: reservation.adults,
          children: reservation.children,
          stage: reservation.task?.stage || 'pending',
        }
      : null,
    myParticipation: mine ? { status: mine.status, checkedAt: mine.checkedAt } : null,
    staffVisible,
    showRoster,
  }
  if (staffVisible) {
    Object.assign(dto, {
      ownerName: r.memberOf(state, event.ownerId).name,
      role: policy.staff.role,
      signup: policy.staff.signup,
      requirements: policy.staff.requires.map((key) => event.qualificationNames[key]),
      approvals: policy.opening.approvals,
      confirmedSteps: shift.confirmations.length,
      hourPolicy: policy.settlement.hours,
      grantName: event.qualificationNames[policy.settlement.grant] || '',
      enrollReason: reason,
      startReason,
      beginReason,
      urgent: shift.paused && status.staff.missing > 0 && status.live,
    })
  } else {
    delete status.staff
    delete status.recruiting
    if (!['scheduled', 'open', 'full', 'closed'].includes(status.opening)) status.opening = 'paused'
  }
  if (can.share) dto.shareToken = shift.invite
  if (showRoster) {
    if (event.paperStart)
      dto.paperStart = { at: localTime(event.paperStart.at), reason: event.paperStart.reason }
    if (event.paperRoster)
      dto.paperRoster = { at: localTime(event.paperRoster.at), reason: event.paperRoster.reason }
    dto.roster = roster(state, event)
    dto.ownerVersion = event.lastTakeover?.revision || 0
    if (can.substitute)
      dto.substitutes = state.members
        .filter((p) => r.canSubstitute(event, p, now))
        .map(({ id, name }) => ({ id, name }))
    if (event.handoff) dto.handoff = { ...event.handoff, name: r.memberOf(state, event.handoff.to).name }
    dto.reservations = shift.bookings
      .filter((b) => b.status === 'confirmed')
      .map((b) => ({
        id: b.id,
        parties: b.parties || service.parties({}, b.name),
        task: b.task || service.newTask(),
        name: b.name,
        adults: b.adults,
        children: b.children,
      }))
  }
  if (user.admin && event.lastTakeover) {
    const { name, kind, detail } = handoffRow(state, event.lastTakeover)
    dto.lastTakeover = { ...event.lastTakeover, summary: [kind, name, detail].join(' · ') }
  }
  if (can.takeover || can.offerHandoff) {
    dto.ownerId = event.ownerId
    dto.ownerVersion = event.lastTakeover?.revision || 0
    dto.successors = state.members
      .filter((person) => r.successor(event, user, person))
      .map(({ id, name }) => ({ id, name }))
  }
  if (can.assign) {
    dto.candidates = state.members
      .filter((person) => !r.reasonFor(() => r.checkStaff(state, event, person, now, true)))
      .map((m) => ({ id: m.id, name: m.name }))
  }
  if (own && onSite) {
    dto.checkin = {
      code: shift.checkin.expiresAt > now ? shift.checkin.code : '',
      expires: localTime(shift.checkin.expiresAt),
      expired: shift.checkin.expiresAt <= now,
    }
  }
  return dto
}

// Build a fresh allow-list projection. In particular never return the raw shift,
// invitations for other events, audit trail, or other members' attendance codes.
function project(state, ctx, token, activeOnly = false) {
  checkContext(state, ctx)
  const user = userFor(state, ctx)
  const visible = state.events.filter((e) => r.canSee(e, user, token))
  const archived = (e) => ['closed', 'cancelled'].includes(e.stage)
  const events = visible
    .filter((e) => !activeOnly || !archived(e))
    .sort((a, b) => a.startsAt - b.startsAt)
    .map((e) => projectEvent(state, ctx, e, user, token))
  const records = state.records
    .filter((row) => row.userId === user.id)
    .map(({ number, name, title, template, startsAt, minutes, cardName, approvedAt }) => ({
      number,
      name,
      title,
      template,
      start: localTime(startsAt),
      minutes,
      cardName,
      approved: localTime(approvedAt),
    }))
  const messages = state.messages
    .filter((m) => m.to === user.id)
    .map(({ id, at, title, body, read, eventId }) => ({
      id,
      time: localTime(at),
      title,
      body,
      read,
      eventId,
    }))
  const result = {
    me: user,
    activeOnly,
    historyCount: visible.filter(archived).length,
    events,
    records,
    messages,
    unread: messages.filter((m) => !m.read).length,
    totalMinutes: records.reduce((sum, row) => sum + row.minutes, 0),
    canCreate: r.hasRole(user, 'owner'),
    canWork: user.admin || !!grantFor(state, user, ctx.now)?.enabled,
    canApply: ['visitor', 'declined'].includes(user.status),
  }
  if (user.admin) result.members = state.members
  return copy(result)
}

function serviceReport(state, ctx) {
  checkContext(state, ctx)
  ensure(ctx.admin, 'FORBIDDEN', '需要管理权限')
  const data = state.records.map((row) => [
    row.number,
    row.name,
    row.title,
    row.template,
    localTime(row.startsAt),
    localTime(row.checkedAt),
    row.minutes,
    localTime(row.approvedAt),
  ])
  return require('./csv').csv([
    ['编号', '成员', '活动', '分类', '开场时间', '签到时间', '核定分钟', '核定时间'],
    ...data,
  ])
}

module.exports = { project, serviceReport }
