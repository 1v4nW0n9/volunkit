// The organization version protects the rules and assignments. The review
// version protects the contents and responsibility for this particular event.
const { ensure, bool, localTime, text, parseTime, noteText } = require('./validate')
const { canLead, personFor, canReview } = require('./organization/authority')
const { notify, requireOwner } = require('./event-helpers')

function eventFields(cmd, now) {
  const startsAt = parseTime(cmd.start)
  ensure(startsAt > now, 'DATE', '开始时间应晚于当前时间')
  return {
    title: text(cmd.title, '活动名称', 48),
    location: text(cmd.location, '集合地点', 64),
    note: noteText(cmd.note === undefined ? '' : cmd.note, '活动说明', 500),
    startsAt,
  }
}

// An upgraded event may already have been returned or handed over. An old
// page without a version cannot establish which of those drafts it showed.
function reviewVersion(event) {
  return event.reviewVersion ?? (event.lastTakeover?.revision || (event.lastReview ? 1 : 0))
}
function checkRound(event, cmd) {
  // First-round forms in old clients have no revision. After any change
  // omitting it must never accept the current contents by default.
  ensure(
    (cmd.reviewVersion === undefined ? 0 : cmd.reviewVersion) === reviewVersion(event),
    'STALE',
    '申请内容或负责人已变化，请刷新后重新核对',
  )
}

function approvalBlock(state, event, now) {
  if (event.startsAt <= now) return { code: 'DATE', message: '活动已过期，请退回修改' }
  if (!canLead(event, personFor(state, event.ownerId, now)))
    return { code: 'OWNER', message: '现任负责人已不符合本场岗位要求，请退回、办理任职或移交。' }
  return null
}

// Keep declined material with its decision even when short-lived request
// receipts are pruned. An unrecorded legacy submitter stays unknown.
function pastSubmission(event) {
  const { title, location, note, startsAt, feedback, lastReview } = event
  return {
    title,
    location,
    note,
    startsAt,
    feedback,
    lastReview,
    submittedBy: event.submittedBy || null,
    submittedAt: event.submittedAt || null,
  }
}
function resubmit(state, ctx, cmd, user, event) {
  requireOwner(event, user)
  ensure(event.stage === 'returned', 'STAGE', '只能修改退回的活动')
  // Legacy owners sent only ownerVersion (checked at dispatch). There is
  // no earlier edit form to confuse with this one on the first return.
  if (cmd.reviewVersion !== undefined || event.returnedSubmissions?.length || !event.submittedBy)
    checkRound(event, cmd)
  const next = eventFields(cmd, ctx.now)
  event.returnedSubmissions ??= []
  event.returnedSubmissions.push(pastSubmission(event))
  Object.assign(event, next, {
    stage: 'pending',
    feedback: '',
    submittedBy: user.id,
    submittedAt: ctx.now,
    reviewVersion: state.revision + 1,
  })
  delete event.lastReview
}

function review(state, ctx, cmd, user, event) {
  ensure(event.stage === 'pending', 'STAGE', '该申请已处理')
  ensure(
    canReview(event, user),
    'FORBIDDEN',
    '须由指定岗位复核，原发起人、现任负责人和本轮提交人均须回避',
  )
  checkRound(event, cmd)
  bool(cmd.accept, '审批结果')
  if (cmd.accept) {
    const blocked = approvalBlock(state, event, ctx.now)
    if (blocked) ensure(false, blocked.code, blocked.message)
  }
  event.reviewVersion = reviewVersion(event)
  if (event.lastReview) event.legacyReview = event.lastReview
  event.stage = cmd.accept ? 'published' : 'returned'
  event.lastReview = {
    at: ctx.now,
    by: user.id,
    accepted: cmd.accept,
    ownerId: event.ownerId,
    reviewVersion: event.reviewVersion,
  }
  event.feedback = cmd.accept ? '' : text(cmd.reason, '退回原因', 160)
  notify(
    state,
    ctx,
    event.ownerId,
    event,
    cmd.accept ? '审批通过，已开放内部招募。' : '申请被退回，' + event.feedback,
  )
}

function summary(state, event) {
  const who = (id) => state.members.find((m) => m.id === id)?.name || '未记录姓名'
  const previous = event.returnedSubmissions || []
  const current = event.stage === 'pending' ? null : event.lastReview
  return {
    round: !event.submittedBy || event.legacyReview ? null : previous.length + 1,
    by: event.submittedBy ? who(event.submittedBy) : '历史申请，未记录本轮提交人',
    time: event.submittedAt ? localTime(event.submittedAt) : '',
    decision: current ? who(current.by) + (current.accepted ? ' 已通过' : ' 已退回') : '',
    earlier: previous
      .slice(-3)
      .reverse()
      .map((row, index) => ({
        index: previous.length - index,
        title: row.title,
        location: row.location,
        start: localTime(row.startsAt),
        feedback: row.feedback,
        by: who(row.submittedBy),
        reviewed: row.lastReview ? localTime(row.lastReview.at) : '',
      })),
  }
}

module.exports = { eventFields, reviewVersion, approvalBlock, resubmit, review, summary }
