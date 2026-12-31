// The template editor starts with exactly the configured minimum in place.
// Each subsequent action passes through the real command engine.
const { execute, emptyState } = require('../core/engine')
const { demoContext, setupPosts } = require('../demo/local')
const { localTime } = require('../core/validate')
const { status } = require('../core/rules')

function trial(config, index) {
  const tpl = config.templates[index]
  const now = Date.now()
  let state = emptyState(config.team.key)
  let serial = 0
  const qualified = {}
  for (const key of Object.keys(config.team.qualifications)) qualified[key] = null
  function person(id, roles = []) {
    return { id, name: '成员 ' + id, status: 'active', roles, qualifications: { ...qualified } }
  }
  state.members = [person('host', ['owner']), person('sender', ['publisher'])]
  setupPosts(state, config, now, 'host')
  function act(actor, type, fields = {}) {
    const context = demoContext(config, actor, now)
    state = execute(state, context, {
      type,
      requestId: 'trial-id-' + ++serial,
      opsVersion: state.organization?.version || 0,
      ...fields,
    }).state
  }
  act('host', 'create', {
    templateId: tpl.id,
    templateVersion: tpl.version,
    title: '模板试算',
    location: '模拟场地',
    start: localTime(now + 86400000),
  })
  const eventId = state.events[0].id
  if (state.events[0].stage === 'pending') act('admin', 'review', { eventId, accept: true })
  for (let i = 0; i < tpl.staff.minimum; i++) {
    const userId = 'staff' + i
    state.members.push(person(userId))
    state.events[0].shift.participants.push({
      id: 'trial' + i,
      userId,
      status: 'confirmed',
      checkedAt: null,
      outcome: null,
    })
  }
  // An ordinary team update triggers automatic opening if approvals are disabled.
  act('admin', 'member', {
    userId: 'sender',
    status: 'active',
    roles: ['publisher'],
    qualifications: { ...qualified },
  })
  function read() {
    return status(state, state.events[0], now)
  }
  function change(action, values = {}) {
    const shift = state.events[0].shift
    const staff = shift.participants.filter((p) => p.status === 'confirmed')
    const last = staff[staff.length - 1]
    if (action === 'remove' && last) act(last.userId, 'withdraw', { eventId })
    if (action === 'revoke' && last)
      act('admin', 'member', { userId: last.userId, status: 'suspended', roles: [], qualifications: {} })
    if (action === 'add' && !read().staff.full) {
      const id = 'helper' + state.members.length
      state.members.push(person(id))
      if (tpl.staff.signup === 'assigned') act('host', 'assign', { eventId, userId: id })
      else {
        act(id, 'enroll', { eventId })
        if (tpl.staff.signup === 'review') act('host', 'decide', { eventId, userId: id, accept: true })
      }
    }
    if (action === 'approve')
      act(read().opening === 'publisher' ? 'sender' : 'host', 'confirm', { eventId })
    if (action === 'book') {
      act('visitor' + serial, 'book', {
        eventId,
        name: '受邀参与者',
        token: shift.invite,
        adults: values.adults,
        children: values.children,
      })
    }
    if (action === 'release') {
      const bookings = shift.bookings.filter((b) => b.status === 'confirmed')
      if (bookings.length) act(bookings[bookings.length - 1].userId, 'release', { eventId })
    }
    return read()
  }
  return { change, read }
}
module.exports = { trial }
