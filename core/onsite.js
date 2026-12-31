const { ensure, text, parseTime, bool } = require('./validate')
const rules = require('./rules')
const {
  resetOpening,
  handoffReasons,
  proposalVersion,
  nextId,
  notify,
  interested,
  requireOwner,
  requireAdmin,
} = require('./event-helpers')

const { personFor } = require('./organization/authority')
function endHandoff(state, ctx, event, result) {
  const proposal = event.handoff
  if (!proposal) return
  event.endedHandoffs ??= []
  event.endedHandoffs.push({
    ...proposal,
    result,
    endedAt: ctx.now,
    endedVersion: state.revision + 1,
    by: ctx.actorId,
  })
  delete event.handoff
  const message = '本次交接申请已结束，' + handoffReasons[result] + '。'
  notify(state, ctx, proposal.to, event, message)
  notify(state, ctx, proposal.from, event, message)
}
function ownership(state, ctx, cmd, user, event) {
  const ordinary = cmd.type === 'offerHandoff'
  if (ordinary) requireOwner(event, user)
  else requireAdmin(user)
  ensure(rules.transferable(event), 'STAGE', '已取消或已办结的活动不能移交')
  const proposal = event.handoff
  const reviewing = cmd.type === 'reviewHandoff'
  if (reviewing) {
    ensure(
      proposal && proposal.version === cmd.proposal && proposal.from === event.ownerId,
      'STALE',
      '交接申请已变化，请刷新后核对',
    )
    ensure(
      user.id !== proposal.from && user.id !== proposal.to,
      'FORBIDDEN',
      '请由未参与交接的管理员审批',
    )
    bool(cmd.accept, '审批结果')
    if (!cmd.accept) {
      endHandoff(state, ctx, event, 'rejected')
      return
    }
  } else {
    ensure(
      (cmd.proposal === undefined ? 0 : cmd.proposal) === proposalVersion(event),
      'STALE',
      '交接申请已变化，请刷新后核对',
    )
  }
  if (!ordinary && !reviewing) {
    ensure(
      cmd.previous === event.ownerId && cmd.ownerVersion === (event.lastTakeover?.revision || 0),
      'STALE',
      '负责人已变化，请刷新后核对',
    )
  }
  const target = personFor(state, reviewing ? proposal.to : cmd.userId, ctx.now)
  ensure(
    rules.successor(event, user, target),
    'OWNER',
    '请指定其他有负责人权限且未报名或预约本场的在册成员',
  )
  const reason = reviewing ? proposal.reason : text(cmd.reason, '移交原因', 120)
  const from = event.ownerId
  if (ordinary) {
    endHandoff(state, ctx, event, 'replaced')
    event.handoff = { from, to: target.id, at: ctx.now, reason, version: state.revision + 1 }
    notify(state, ctx, target.id, event, '本场负责人已申请交接给你，仍需管理员审批。')
    return
  }
  if (reviewing) delete event.handoff
  else endHandoff(state, ctx, event, 'emergency')
  event.creatorId ??= from
  event.ownerId = target.id
  if (event.stage === 'pending' || event.stage === 'returned') event.reviewVersion = state.revision + 1
  // An older installation retained just the most recent emergency transfer.
  event.handoffs ??= event.lastTakeover ? [event.lastTakeover] : []
  event.lastTakeover = {
    from,
    to: target.id,
    by: user.id,
    at: ctx.now,
    revision: state.revision + 1,
    reason,
    kind: reviewing ? 'routine' : 'emergency',
    ...(reviewing ? { requestedAt: proposal.at, proposal: proposal.version } : {}),
  }
  event.handoffs.push(event.lastTakeover)
  const shift = event.shift
  if (event.stage === 'published') {
    resetOpening(state, ctx, event, 'handoff')
    shift.invite = null
    shift.paused = false
  }
  const onSite = ['running', 'checkin'].includes(event.stage)
  if (onSite) shift.checkin = { code: '', expiresAt: ctx.now, attempts: {} }
  notify(state, ctx, from, event, '管理员已将本场移交给 ' + target.name + '，原负责人权限已结束。')
  notify(
    state,
    ctx,
    target.id,
    event,
    '管理员已指定你接任本场负责人，请核对名单和开放状态。' + (onSite ? '请重新生成现场签到码。' : ''),
  )
}
function onsite(state, ctx, cmd, user, event) {
  requireOwner(event, user)
  const shift = event.shift
  if (cmd.type === 'begin') {
    rules.mayBegin(state, event, ctx)
    event.stage = 'running'
    event.beganAt = ctx.now
    return
  }
  const reason = text(cmd.reason, '操作原因', cmd.type === 'backfill' ? 80 : 100)
  if (cmd.type === 'beginPaper') {
    const actual = parseTime(cmd.actual)
    rules.paperKickoff(state, event, ctx.now, actual)
    event.stage = 'running'
    event.beganAt = actual
    event.paperStart = { by: user.id, at: ctx.now, reason }
    return
  }
  if (cmd.type === 'backfill') {
    ensure(['checkin', 'running', 'closed'].includes(event.stage), 'STAGE', '请先开启现场签到')
    const p = rules.participant(event, cmd.userId)
    ensure(p?.status === 'confirmed', 'NOT_FOUND', '请核对已确认的岗位名单')
    ensure(p.checkedAt === null, 'DUPLICATE', '该成员已有签到')
    const actual = parseTime(cmd.actual)
    ensure(
      actual <= ctx.now &&
        (ctx.demo || actual >= event.startsAt - 30 * 60000) &&
        actual < rules.endTime(event) &&
        (!event.closedAt || actual <= event.closedAt) &&
        actual >= Math.floor(p.at / 60000) * 60000,
      'WINDOW',
      '实际到场须在签到时段内且不晚于当前时间及结束时间',
    )
    const why = rules.eligibility(event, rules.memberOf(state, p.userId))
    ensure(!why, 'INELIGIBLE', why)
    p.checkedAt = actual
    p.amendment = { recordedAt: ctx.now, by: user.id, reason }
    // Keep the eligibility snapshot from closing day, even when other
    // volunteers' qualifications have expired by the time of a correction.
    if (shift.finalStaff) {
      const final = shift.finalStaff
      final.arrived++
      final.checked = Math.min(final.confirmed, final.checked + 1)
      final.attendanceGap = Math.max(0, final.minimum - final.checked)
    }
    notify(state, ctx, p.userId, event, '负责人已依据现场记录补录签到，请核对。')
    return
  }
  if (cmd.type === 'delay') {
    ensure(event.stage === 'checkin', 'STAGE', '只可在签到阶段延迟开场')
    const until = parseTime(cmd.until)
    ensure(
      until > Math.max(ctx.now, event.delay?.until || event.startsAt) && until < rules.endTime(event),
      'WINDOW',
      '延迟时间须晚于预定开场和当前时间，且早于原定结束时间',
    )
    event.delay = { until, by: user.id, at: ctx.now, reason }
    for (const id of interested(event))
      notify(state, ctx, id, event, '开场延迟至 ' + cmd.until + '，结束时间不变。' + reason)
    return
  }
  if (cmd.type === 'abort') {
    ensure(event.stage === 'running', 'STAGE', '仅可中止已开场活动')
    event.feedback = reason
    event.interrupted = true
    for (const id of interested(event))
      notify(state, ctx, id, event, '活动中止，已确认的记录保留。' + reason)
    finish(state, event, ctx)
    return
  }
  ensure(
    ['checkin', 'running'].includes(event.stage) && ctx.now < rules.endTime(event),
    'STAGE',
    '请在现场签到或活动期间替补',
  )
  const prev = rules.participant(event, cmd.out)
  ensure(prev?.status === 'confirmed', 'NOT_FOUND', '请先核对需要替换的岗位')
  ensure(
    !prev.checkedAt || rules.eligibility(event, rules.memberOf(state, cmd.out)),
    'STAGE',
    '已签到且合格的成员无需替补',
  )
  const next = rules.memberOf(state, cmd.userId)
  ensure(
    rules.canSubstitute(event, next, ctx.now),
    'INELIGIBLE',
    '替补须在册、资质有效且未占用本场其他岗位或预约',
  )
  Object.assign(prev, { status: 'replaced', endedAt: ctx.now, reason, replacedBy: next.id, by: user.id })
  shift.participants.push({
    id: nextId(state, 'p'),
    userId: next.id,
    at: ctx.now,
    status: 'confirmed',
    checkedAt: null,
    outcome: null,
    replaces: prev.id,
  })
  notify(state, ctx, prev.userId, event, '已由其他成员替补本场岗位，请联系现场负责人核对。')
  notify(state, ctx, next.id, event, '已安排你现场替补，请向负责人确认并签到。')
}
function finish(state, event, ctx) {
  event.shift.finalStaff = rules.staffing(state, event)
  event.stage = 'closed'
  event.closedAt = ctx.now
  event.shift.checkin = null
  event.shift.invite = null
}
module.exports = { ownership, onsite, finish, endHandoff }
