const { ensure, localTime } = require('./validate')
const rules = require('./rules')
function nextId(state, prefix) {
  state.serial++
  return prefix + state.serial.toString(36)
}

function notify(state, ctx, to, event, message) {
  if (!to) return
  state.messages.unshift({
    id: nextId(state, 'm'),
    to,
    at: ctx.now,
    eventId: event ? event.id : null,
    title: event ? event.title : ctx.config.team.brand.team,
    body: message,
    read: false,
  })
}

// A new opening must not reuse acknowledgements from a previous round.
function resetOpening(state, ctx, event, reason) {
  const shift = event.shift
  if (shift.confirmations.length) {
    shift.previousOpenings ??= []
    shift.previousOpenings.push({ at: ctx.now, reason, confirmations: shift.confirmations })
    shift.confirmations = []
  }
  shift.openingVersion = state.revision + 1
}
function interested(event) {
  const { participants, bookings } = event.shift
  return new Set([
    event.ownerId,
    ...participants.filter((p) => ['pending', 'confirmed'].includes(p.status)).map((p) => p.userId),
    ...bookings.filter((b) => b.status === 'confirmed').map((b) => b.userId),
  ])
}

function requireAdmin(person) {
  ensure(person.admin, 'FORBIDDEN', '需要管理权限')
}

function requireOwner(event, person) {
  ensure(
    event.ownerId === person.id && rules.canLead(event, person),
    'FORBIDDEN',
    '仅本场负责人可以操作',
  )
}

// Only for an administrator's activity detail and private read-only archive.
// The cloud bootstrap administrator may not have a member profile.
function operatorLabel(state, id) {
  return rules.memberOf(state, id).name || '管理员（标识尾号 ' + id.slice(-6) + '）'
}
const handoffReasons = {
  rejected: '审批未通过',
  replaced: '负责人重新提出申请',
  emergency: '已办理应急接管',
  stage_changed: '活动进度已变化',
}
function proposalVersion(event) {
  const history = event.endedHandoffs || []
  return event.handoff?.version ?? history[history.length - 1]?.endedVersion ?? 0
}
function handoffRow(state, item) {
  const name = operatorLabel(state, item.from) + ' → ' + operatorLabel(state, item.to)
  if (item.result)
    return {
      name,
      kind: '交接申请结束',
      detail: [
        '申请于 ' + localTime(item.at),
        localTime(item.endedAt),
        handoffReasons[item.result],
        '经办人 ' + operatorLabel(state, item.by),
        item.reason,
      ].join(' · '),
    }
  const kind = item.kind === 'routine' ? '常规交接' : '应急接管'
  const detail = [
    item.requestedAt && '申请于 ' + localTime(item.requestedAt),
    localTime(item.at),
    (item.kind === 'routine' ? '审批人 ' : '经办人 ') + operatorLabel(state, item.by),
    item.reason,
  ]
    .filter(Boolean)
    .join(' · ')
  return { name, kind, detail }
}

module.exports = {
  resetOpening,
  nextId,
  notify,
  interested,
  requireOwner,
  requireAdmin,
  operatorLabel,
  handoffRow,
  handoffReasons,
  proposalVersion,
}
