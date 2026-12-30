// Load the exact production dependency graph without network calls, real
// accounts or running dependency lifecycle scripts.
const assert = require('node:assert/strict')
const { createRequire } = require('node:module')
const path = require('node:path')
const root = path.resolve(__dirname, '../cloudfunctions/volunkit')
const resolve = createRequire(path.join(root, 'package.json'))
const cloud = resolve('wx-server-sdk')
const overrides = resolve('./package.json').overrides['@cloudbase/node-sdk']
const sdk = createRequire(resolve.resolve('@cloudbase/node-sdk'))
for (const [name, version] of Object.entries(overrides)) {
  let folder = path.dirname(sdk.resolve(name))
  while (
    !require('node:fs').existsSync(path.join(folder, 'package.json')) ||
    require(path.join(folder, 'package.json')).name !== name
  ) {
    assert.notEqual(path.dirname(folder), folder)
    folder = path.dirname(folder)
  }
  assert.equal(require(path.join(folder, 'package.json')).version, version)
}
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
const db = cloud.database({ throwOnNotFound: false })
const doc = db.collection('volunkit').doc('deployment')
for (const method of [db.runTransaction, doc.get, doc.set, doc.remove, cloud.getWXContext])
  assert.equal(typeof method, 'function')
const { XMLParser } = sdk('fast-xml-parser')
assert.equal(
  new XMLParser({ ignoreAttributes: false }).parse('<data><item>ok</item></data>').data.item,
  'ok',
)
assert.equal(typeof sdk('axios').create().request, 'function')
// Exercise the actual SDK wrappers and transaction loop with an in-memory
// transport. Do not initialize a network request or use team credentials.
async function transactionSmoke() {
  const { Db } = sdk('@cloudbase/database')
  const createRequest = Db.createRequest
  let starts = 0,
    commits = 0,
    aborts = 0
  let error = 'DATABASE_TRANSACTION_CONFLICT'
  const fake = {
    async send(action) {
      if (action === 'database.startTransaction') return { transactionId: 'test-' + ++starts }
      if (action === 'database.abortTransaction') {
        aborts++
        return {}
      }
      assert.equal(action, 'database.commitTransaction')
      commits++
      return error ? { code: error } : {}
    },
  }
  assert.equal(db._db.constructor, Db)
  try {
    Db.createRequest = () => fake
    assert.equal(Db.createRequest(), fake)
    const run = () =>
      db.runTransaction(async (tx) => {
        assert.equal(typeof tx.collection, 'function')
        return 'committed'
      }, 4)
    await assert.rejects(run(), (err) => err.code === error)
    assert.deepEqual([starts, commits, aborts], [5, 5, 1])
    error = 'NON_RETRIABLE'
    await assert.rejects(run(), (err) => err.code === error)
    assert.deepEqual([starts, commits, aborts], [6, 6, 2])
    error = ''
    assert.equal(await run(), 'committed')
    assert.deepEqual([starts, commits, aborts], [7, 7, 2])
  } finally {
    Db.createRequest = createRequest
  }
}
transactionSmoke().then(() =>
  console.log(
    '真实微信 SDK 已初始化，覆盖版本、事务冲突重试、XML 解析与 HTTP 客户端已核对。传输使用本地模拟，未访问云环境。',
  ),
)
