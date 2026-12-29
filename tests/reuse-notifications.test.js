const test = require('node:test')
const assert = require('node:assert/strict')
const { fixture } = require('./fixture')
const { queue, claim, complete } = require('../labs/reuse/notification')

function cancellation() {
  const f = fixture()
  f.reserve(f.open())
  const initial = f.view('owner').messages.length
  const cancel = () => f.act('member', 'withdraw', {}, f.family, 'cancel-1')
  cancel()
  const state = f.state()
  assert.equal(f.view('owner').messages.length, initial + 2)
  assert.equal(cancel().replayed, true)
  const event = state.events.find((e) => e.id === f.family)
  const operation = state.audit.at(-1)
  const items = queue(queue([], event, operation), event, operation)
  assert.equal(items.length, 1)
  const context = { app: 'demo', template: 'withdrawal', routeAvailable: true, now: f.now() }
  const ticket = {
    recipient: event.ownerId,
    app: context.app,
    template: context.template,
    result: 'accept',
    expiresAt: f.now() + 60000,
  }
  return { f, state, items, context, ticket, key: items[0].key }
}

test('one cancellation, two inbox notices, one simulated claim, no automatic resend on an ambiguous receipt', () => {
  const { f, state, items, context, ticket, key } = cancellation()
  const before = structuredClone(state)
  const started = claim({ items, tickets: [ticket] }, key, state, context)
  assert.equal(started.items[0].phase, 'claimed')
  assert.equal(started.tickets[0].consumed, true)
  assert.equal(ticket.consumed, undefined)
  assert.deepEqual(claim(started, key, state, context), started)
  for (const result of ['accepted', 'failed', 'unknown']) {
    const done = complete(started, key, result)
    assert.equal(done.items[0].phase, result)
    assert.deepEqual(claim(done, key, state, context), done)
    assert.throws(() => complete(done, key, 'accepted'))
  }
  assert.deepEqual(state, before)
  assert.equal(f.event().status.opening, 'paused')
  assert.equal(f.event().status.audience.count, 1)
  assert.ok(f.view('owner').messages.some((m) => m.body.includes('已取消助教报名')))
})

test('inbox-only when no matched template, current consent, unused ticket or recipient route is available', () => {
  const { state, items, context, ticket, key } = cancellation()
  for (const changes of [
    { result: 'reject' },
    { result: 'ban' },
    { result: 'filter' },
    { result: 'acceptWithAudio' },
    { result: 'acceptWithAlert' },
    { result: 'ok' },
    { template: 'other' },
    { app: 'another' },
    { expiresAt: context.now },
    { consumed: true },
    { recipient: 'other' },
  ]) {
    const result = claim({ items, tickets: [{ ...ticket, ...changes }] }, key, state, context)
    assert.equal(result.items[0].phase, 'inbox-only')
  }
  const noRoute = claim({ items, tickets: [ticket] }, key, state, { ...context, routeAvailable: false })
  assert.equal(noRoute.items[0].phase, 'inbox-only')
  assert.deepEqual(noRoute.tickets, [ticket])
  const noConsent = claim({ items, tickets: [] }, key, state, context)
  assert.equal(noConsent.items[0].phase, 'inbox-only')
  state.members.find((m) => m.id === 'owner').status = 'declined'
  const stale = claim({ items, tickets: [ticket] }, key, state, context)
  assert.equal(stale.items[0].phase, 'obsolete')
  assert.deepEqual(stale.tickets, [ticket])
})
