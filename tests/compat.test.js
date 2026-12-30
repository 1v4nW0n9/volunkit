const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { gunzipSync } = require('node:zlib')
const { createHash } = require('node:crypto')
const { store, random } = require('../server/store')
const { restore } = require('../core/work/portable')
const transfer = require('../core/work/transfer')
const old = require('./fixtures/compat/project-03.json')
const legacy = require('./fixtures/compat/transfer-04.json')
const sha256 = (value) => createHash('sha256').update(value).digest('hex')

test('a project and SQLite database produced by 0.3 open, accept a write and reopen on 0.4', (t) => {
  assert.deepEqual(restore(old), old)
  const { totals } = transfer.manifest(old)
  assert.deepEqual([totals.issues, totals.units, totals.minutes], [1, 2, 60])
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-golden-'))
  const file = path.join(dir, 'sample.sqlite')
  const admin = random()
  fs.writeFileSync(file, gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures/compat/web-03.gz'))))
  let db = store(file, admin)
  t.after(() => {
    db?.close()
    fs.rmSync(dir, { recursive: true })
  })
  const view = () => db.operate(admin, { op: 'view' }).view
  assert.deepEqual(view().project, old)
  const next = db.operate(admin, {
    op: 'apply',
    revision: old.revision,
    requestId: random(),
    data: {
      type: 'add',
      batchId: 1,
      source: 'desk',
      kind: 'demands',
      values: { code: 'D03', area: '模拟楼', reference: '演练02', resource: '演练包', quantity: '1' },
    },
  })
  assert.equal(next.view.project.revision, old.revision + 1)
  db.close()
  db = store(file, admin)
  assert.deepEqual(view().project, next.view.project)
  assert.deepEqual(view().project.audit.slice(0, -1), old.audit)
})

test('real 0.4 legacy transfer still verifies while new transfers hash sorted, unmodified payload fields', () => {
  const payload = transfer.read(legacy, sha256)
  assert.deepEqual(payload.project, old)
  const reordered = (v) =>
    JSON.parse(
      JSON.stringify(v, (_, val) =>
        val && typeof val === 'object' && !Array.isArray(val)
          ? Object.fromEntries(Object.entries(val).reverse())
          : val,
      ),
    )
  assert.deepEqual(transfer.read(reordered(legacy), sha256), payload)
  const file = transfer.seal(transfer.outgoing(old, [], legacy.history[0]), sha256)
  assert.equal(file.encoding, 'sorted-json-1')
  assert.equal(
    file.sha256,
    transfer.seal(reordered(transfer.outgoing(old, [], legacy.history[0])), sha256).sha256,
  )
  assert.deepEqual(transfer.read(reordered(file), sha256).project, old)
  for (const changed of [
    { ...file, encoding: 'other' },
    { ...file, encoding: undefined },
    { ...file, project: { ...old, title: ' ' + old.title + ' ' } },
    { ...file, project: { ...old, audit: [...old.audit].reverse() } },
    { ...legacy, project: { ...old, title: '不同' } },
  ]) {
    assert.throws(
      () => transfer.read(changed, sha256),
      (e) => ['CHECKSUM', 'TRANSFER'].includes(e.code),
    )
  }
})
