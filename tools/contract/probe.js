// An isolated contract, not part of the production function. All application
// document IDs are translated to a unique run in a separate test collection.
const { randomBytes } = require('node:crypto')
const { fixture } = require('../../tests/fixture')
const { handler } = require('../../cloudfunctions/volunkit/service')
const TABLE = 'volunkit_contract'
function isolate(db, key, names = ['deployment']) {
  const scope = (source) => ({
    collection(name) {
      if (name !== 'volunkit') throw Error('wrong collection')
      return {
        doc(id) {
          const index = names.indexOf(id)
          if (index < 0) throw Error('unexpected test document')
          return source.collection(TABLE).doc(names.length === 1 ? key : key + '_' + index)
        },
      }
    },
  })
  return {
    ...scope(db),
    runTransaction: (work, retries) => db.runTransaction((tx) => work(scope(tx)), retries),
  }
}
async function probe(db, count = 12, capacity = 1) {
  const key = 'contract_' + randomBytes(12).toString('hex')
  const doc = db.collection(TABLE).doc(key)
  const adapter = isolate(db, key)
  const f = fixture(),
    token = f.open()
  const event = f.state().events.find((e) => e.id === f.family)
  Object.assign(event.rules.audience.capacity, { children: capacity, people: capacity * 2 })
  const appId = 'contract-only'
  const initial = f.state().revision
  const start = Date.now()
  const submit = (i) =>
    handler({
      db: adapter,
      appId,
      config: f.config,
      adminIds: [],
      clock: f.now,
      getContext: () => ({ APPID: appId, OPENID: 'simulated-household-' + i }),
    })({
      type: 'book',
      eventId: f.family,
      token,
      name: '演练户' + i,
      adults: 1,
      children: 1,
      requestId: 'booking-' + i,
    })
  const outcomes = async (i) => {
    for (let n = 0; ; n++) {
      const reply = await submit(i)
      if (reply.code !== 'BUSY' || n === 2) return reply
      await new Promise((done) => setTimeout(done, (n + 1) * (70 + i * 11)))
    }
  }
  try {
    await doc.set({ data: { appId, state: f.state() } })
    const attempts = await Promise.allSettled(Array.from({ length: count }, (_, i) => outcomes(i)))
    const replies = attempts.map((item) => item.value || { code: 'ERROR' })
    const winners = replies.filter((r) => r.ok).length
    const full = replies.filter((r) => r.code === 'FULL').length
    const winner = replies.findIndex((r) => r.ok)
    const replay = winner >= 0 && (await submit(winner)).replayed === true
    const { data } = await doc.get()
    const bookings = data.state.events.find((e) => e.id === f.family).shift.bookings
    const unique = new Set(bookings.map((b) => b.userId)).size
    const valid =
      winners === capacity &&
      full === count - capacity &&
      replay &&
      bookings.length === capacity &&
      unique === capacity &&
      data.state.revision === initial + capacity
    return {
      passed: valid,
      count,
      capacity,
      winners,
      full,
      other: count - winners - full,
      stored: bookings.length,
      unique,
      replay,
      elapsedMs: Date.now() - start,
    }
  } finally {
    await doc.remove()
  }
}
module.exports = { probe, isolate }
