const test = require('node:test')
const assert = require('node:assert/strict')
const { probe } = require('../tools/contract/probe')
function fake(detect, leakOnAbort = false) {
  const docs = new Map()
  let revision = 0
  const source = (map) => ({
    collection(name) {
      assert.equal(name, 'volunkit_contract')
      return {
        doc(key) {
          assert.match(key, /^contract_(?:[a-f0-9]{24}|[a-f0-9]{20}_[0-8])$/)
          return {
            get: async () => ({ data: structuredClone(map.get(key) ?? null) }),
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
        let response
        try {
          response = await work(source(snapshot))
        } catch (error) {
          if (leakOnAbort) for (const [k, v] of snapshot) docs.set(k, v)
          throw error
        }
        if (detect && before !== revision) continue
        if (response.ok && !response.replayed) {
          docs.clear()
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

test('isolated handoff probe verifies eight shards, rollback, restore and cleanup', async () => {
  const { storageProbe } = require('../tools/contract/storage')
  for (const leak of [true, false]) {
    const db = fake(true, leak)
    const result = await storageProbe(db)
    assert.equal(result.passed, !leak, JSON.stringify(result))
    assert.ok(result.cleanup)
    assert.equal(result.rollback, !leak)
    if (!leak) {
      assert.equal(result.live, 4)
      assert.equal(result.undo, 4)
      assert.equal(result.restored, true)
      assert.ok(result.elapsedMs >= 0)
    }
    assert.equal(db.docs.size, 0)
  }
})
