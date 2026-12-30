const test = require('node:test')
const assert = require('node:assert/strict')
const { probe } = require('../tools/contract/probe')
function fake(detect) {
  const docs = new Map()
  let revision = 0
  const source = (map) => ({
    collection(name) {
      assert.equal(name, 'volunkit_contract')
      return {
        doc(key) {
          assert.match(key, /^contract_[a-f0-9]{24}$/)
          return {
            get: async () => ({ data: structuredClone(map.get(key)) }),
            set: async ({ data }) => map.set(key, structuredClone(data)),
            remove: async () => map.delete(key),
          }
        },
      }
    },
  })
  return {
    ...source(docs),
    docs,
    async runTransaction(work, _retries) {
      for (let i = 0; i < 3; i++) {
        const snapshot = new Map(docs),
          before = revision
        const response = await work(source(snapshot))
        if (detect && before !== revision) continue
        if (response.ok && !response.replayed) {
          for (const [k, v] of snapshot) docs.set(k, v)
          revision++
        }
        return response
      }
      throw Object.assign(Error(), { code: 'DATABASE_TRANSACTION_CONFLICT' })
    },
  }
}
test('isolated CloudBase probe detects lost updates even when the final count looks correct', async () => {
  for (const detect of [false, true]) {
    const db = fake(detect)
    const result = await probe(db, 12, 1)
    assert.equal(result.stored, 1)
    assert.equal(result.passed, detect)
    assert.equal(result.winners, detect ? 1 : 12)
    if (detect) assert.ok((await probe(db, 30, 30)).passed)
    assert.equal(db.docs.size, 0)
  }
})
