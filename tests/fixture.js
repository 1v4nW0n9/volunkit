const assert = require('node:assert/strict')
const { copy, parseTime } = require('../core/validate')
const { seed, demoContext } = require('../demo/local')
const { request } = require('../core/request')
const { validateConfig } = require('../core/config')

const NOW = parseTime('2027-04-06 09:00')

function defaults() {
  return copy({
    team: require('../examples/team.json'),
    templates: require('../examples/templates.json'),
  })
}

function fixture(config = defaults()) {
  validateConfig(config)
  let now = NOW,
    state = seed(config, now),
    seq = 0
  const ids = state.events.map((e) => e.id).reverse()
  const [family, patrol, lecture, training] = ids
  function send(actor, type, fields = {}, requestId) {
    const cmd = { type, ...fields }
    if (!['view', 'report'].includes(type)) cmd.requestId = requestId || 'request-' + ++seq
    const ctx = demoContext(config, actor, now)
    const result = request(state, ctx, cmd)
    state = result.state
    return result.reply
  }
  function act(actor, type, fields = {}, eventId = family, id) {
    return send(actor, type, { eventId, ...fields }, id)
  }
  function view(actor, token) {
    return send(actor, 'view', token ? { token } : {}).view
  }
  function event(actor = 'owner', id = family, token) {
    return view(actor, token).events.find((e) => e.id === id)
  }
  function open() {
    act('member', 'enroll')
    act('owner', 'confirm')
    act('publisher', 'confirm')
    return event('publisher').shareToken
  }
  function kickoff(id = family) {
    const current = state.events.find((e) => e.id === id)
    const version = current.lastTakeover?.revision || 0
    for (const row of current.shift.participants)
      if (row.status === 'confirmed' && !row.checkedAt)
        act(row.userId, 'checkin', { code: '628316' }, id)
    return act(current.ownerId, 'begin', { ownerVersion: version }, id)
  }
  function reserve(token, actor = 'guest', counts = { adults: 1, children: 2 }, id) {
    return act(actor, 'book', { token, name: '小禾', ...counts }, family, id)
  }
  function throws(fn, code) {
    const before = copy(state)
    assert.throws(fn, (e) => e.code === code)
    assert.deepEqual(state, before, 'rejection must not change persistence')
  }
  function change(userId, fields) {
    const { roles, qualifications, status } = state.members.find((m) => m.id === userId)
    return send('admin', 'member', { userId, status, roles, qualifications, ...fields })
  }
  return {
    config,
    now: () => now,
    tick: (ms) => {
      now += ms
    },
    state: () => state,
    family,
    patrol,
    lecture,
    training,
    ids,
    act,
    send,
    view,
    event,
    open,
    reserve,
    kickoff,
    throws,
    change,
  }
}
module.exports = { NOW, defaults, fixture }
