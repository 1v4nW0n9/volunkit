const assert = require('node:assert/strict')
const { cloud, who, appId } = require('./cloud-simulator')
const { localTime } = require('../core/validate')
const { usage, sizeOf } = require('../cloudfunctions/volunkit/storage')

const helpers = ['helper1', 'helper2', 'helper3']
const eventOf = (reply, id) => reply.view.events.find((e) => e.id === id)
const stored = (c) => c.docs().get('deployment').state
const capacity = (c) => usage(appId, stored(c))

async function team() {
  const c = cloud()
  for (const actor of ['leader', 'publisher', ...helpers]) {
    await c.ok(actor, 'apply', { name: actor })
    await c.admin('member', {
      userId: who(actor),
      roles: helpers.includes(actor) ? [] : [actor === 'leader' ? 'owner' : 'publisher'],
      status: 'active',
      qualifications: { trained: null },
    })
  }
  return c
}

async function prepare(c) {
  const { eventId } = await c.ok('leader', 'create', {
    templateId: 'family_tour',
    title: '周末亲子导赏',
    location: '河岸观察站',
    start: localTime(c.now() + 3600000),
  })
  const call = (actor, type, args = {}) => c.ok(actor, type, { eventId, ...args })
  await call('admin', 'review', { accept: true })
  for (const id of helpers) await call(id, 'enroll')
  await call('leader', 'confirm')
  const token = eventOf(await call('publisher', 'confirm'), eventId).shareToken
  assert.ok(token)
  for (let i = 1; i <= 8; i++)
    await call('family' + i, 'book', { token, name: '家庭' + i, adults: 1, children: 1 })
  return eventId
}
async function complete(c, eventId, { settle = true, expected = 8 } = {}) {
  const call = (actor, type, args = {}) => c.ok(actor, type, { eventId, ...args })
  c.tick(0.5)
  const event = eventOf(await call('leader', 'start'), eventId)
  assert.equal(event.reservations.length, expected)
  for (const id of helpers) await call(id, 'checkin', { code: event.checkin.code })
  c.tick(0.5)
  await call('leader', 'begin')
  for (const b of event.reservations)
    await call('leader', 'deliver', { bookingId: b.id, stage: 'done', confirmedBy: b.name })
  c.tick(2)
  if (settle) for (const id of helpers) await call('leader', 'settle', { userId: who(id), minutes: 105 })
  await call('leader', 'close')
}
async function replies(c, id) {
  const read = (screen) => c.ok('leader', 'view', screen ? { screen } : {})
  const full = await read()
  const home = await read({ kind: 'home' })
  const history = await read({ kind: 'home', filter: 'archive' })
  const offset = c.hits.length
  const detail = await read({ kind: 'event', id })
  assert.deepEqual(c.hits.slice(offset), ['get:deployment'])
  assert.deepEqual(
    detail.view.events,
    full.view.events.filter((e) => e.id === id),
  )
  assert.equal(detail.view.events[0].reservations.length, 8)
  assert.equal(home.view.events.length, 1)
  assert.equal(home.view.unread, full.view.unread)
  assert.equal(history.view.paging.events.total, 49)
  assert.equal(history.view.events.length, 20)
  assert.equal(history.view.messages.length, 20)
  const sizes = {}
  for (const [mode, reply] of Object.entries({ full, home, history, detail })) {
    sizes[mode] = Math.ceil(sizeOf(reply) / 1024)
    if (mode !== 'full') assert.ok(sizes[mode] < 64)
  }
  return sizes
}
async function series() {
  const c = await team()
  const checkpoints = []
  let repliesKiB
  for (let i = 1; i <= 50; i++) {
    const revision = stored(c).revision
    const eventId = await prepare(c)
    if (i === 50) repliesKiB = await replies(c, eventId)
    await complete(c, eventId)
    assert.equal(stored(c).revision - revision, 32)
    if ([1, 35, 48, 49, 50].includes(i)) checkpoints.push({ completed: i, ...capacity(c) })
    c.tick(21)
  }
  const before = capacity(c)
  const csv = (await c.admin('report')).csv
  const saved = []
  for (let i = 0; i < 30; i++) {
    const eventId = stored(c).events.at(-1).id
    await c.admin('archiveEvent', { eventId, revision: stored(c).revision })
    saved.push({ eventId, revision: stored(c).revision })
  }
  assert.ok(capacity(c).usedKiB < before.usedKiB)
  const after = capacity(c)
  const cold = await c.admin('archiveView', saved[0])
  assert.equal(cold.archive.confirmed, 8)
  assert.equal(cold.archive.minutes, 315)
  await c.admin('restoreEvent', { ...saved[0], reason: '抽检第一场' })
  assert.equal((await c.admin('report')).csv, csv)
  assert.equal((await c.ok(helpers[0], 'view')).view.totalMinutes, 5250)
  assert.equal(stored(c).events.length, 21)
  assert.equal(stored(c).archives.length, 29)
  return {
    events: 50,
    writesPerEvent: 32,
    repliesKiB,
    checkpoints,
    afterArchiving30: after,
    afterRestoringOne: capacity(c),
    minutesPerHelper: 5250,
  }
}
module.exports = { team, prepare, complete, helpers, stored, capacity, series }
if (require.main === module) series().then((result) => console.log(JSON.stringify(result, null, 2)))
