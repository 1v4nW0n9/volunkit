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
console.log('真实微信 SDK 已初始化，已核对覆盖版本、数据库入口、XML 解析与 HTTP 客户端。未访问云环境。')
