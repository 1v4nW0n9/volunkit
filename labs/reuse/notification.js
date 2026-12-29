// Outbox state transitions for ONE ordinary, one-time template. No long-term,
// audio or enhanced-alert subscriptions are modeled here.
// This model has no network sender, recipient addresses or real authorizations.
const { ensure, copy } = require('../../core/validate')
const { hasRole, memberOf } = require('../../core/rules')

function queue(items, event, operation) {
  if (operation.type !== 'withdraw' || !operation.result?.ok || operation.target !== event.id)
    return items
  // One cancellation can create two inbox notices (withdrawal + staffing pause).
  // Identify the business event, never infer it by parsing translated message text.
  const key = JSON.stringify([
    operation.actorId,
    operation.requestId,
    event.id,
    'withdraw',
    event.ownerId,
  ])
  if (items.some((item) => item.key === key)) return items
  return [...items, { key, eventId: event.id, recipient: event.ownerId, phase: 'queued' }]
}

function claim(outbox, key, state, context) {
  const next = copy(outbox)
  const item = next.items.find((i) => i.key === key)
  if (item?.phase !== 'queued') return next
  const event = state.events.find((e) => e.id === item.eventId)
  if (
    !event ||
    event.ownerId !== item.recipient ||
    event.stage !== 'published' ||
    event.startsAt <= context.now ||
    !hasRole(memberOf(state, item.recipient), 'owner')
  ) {
    item.phase = 'obsolete'
    return next
  }
  const ticket = next.tickets.find(
    (t) =>
      t.recipient === item.recipient &&
      t.app === context.app &&
      t.template === context.template &&
      t.result === 'accept' &&
      !t.consumed &&
      t.expiresAt > context.now,
  )
  if (!context.routeAvailable || !context.app || !context.template || !ticket) {
    item.phase = 'inbox-only'
    return next
  }
  // In a real deployment the claim and reservation must commit together,
  // and external delivery can happen only after that transaction commits.
  ticket.consumed = true
  item.phase = 'claimed'
  return next
}

function complete(outbox, key, result) {
  const next = copy(outbox)
  const item = next.items.find((i) => i.key === key)
  ensure(
    item?.phase === 'claimed' && ['accepted', 'failed', 'unknown'].includes(result),
    'STAGE',
    '无有效的待回执任务',
  )
  item.phase = result
  return next
}

module.exports = { queue, claim, complete }
