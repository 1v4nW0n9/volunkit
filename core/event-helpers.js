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
    event.ownerId === person.id && rules.hasRole(person, 'owner'),
    'FORBIDDEN',
    '仅本场负责人可以操作',
  )
}

// Only for an administrator's activity detail and private read-only archive.
// The cloud bootstrap administrator may not have a member profile.
function operatorLabel(state, id) {
  return rules.memberOf(state, id).name || '管理员（标识尾号 ' + id.slice(-6) + '）'
}
function handoffRow(state, item) {
  const name = operatorLabel(state, item.from) + ' → ' + operatorLabel(state, item.to)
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

module.exports = { nextId, notify, interested, requireOwner, requireAdmin, operatorLabel, handoffRow }
