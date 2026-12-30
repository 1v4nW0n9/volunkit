const { ensure } = require('./validate')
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

module.exports = { nextId, notify, interested, requireOwner, requireAdmin }
