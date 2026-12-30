const { test } = require('node:test')
const assert = require('node:assert/strict')
const { team, prepare, complete, helpers, stored, capacity } = require('./pilot')
const { cloud, who, appId } = require('./cloud-simulator')
const { sample } = require('./transfer-sample')
const { documents, inspectBackup } = require('../tools/check-backup')
const { archiveId, sizeOf, sha256, MAX_BYTES } = require('../cloudfunctions/volunkit/storage')
const { localTime, copy } = require('../core/validate')
const transfer = require('../core/work/transfer')

const request = (c, eventId) => ({ eventId, revision: stored(c).revision })
const jsonRows = (c) => [...c.docs()].map(([_id, data]) => ({ _id, ...data }))
const backup = (c) =>
  documents(
    jsonRows(c)
      .map((row) => JSON.stringify(row))
      .join('\r\n'),
  )
function fill(c, target) {
  const state = stored(c)
  state.padding = ''
  state.padding = 'x'.repeat(Math.floor(MAX_BYTES * target) - sizeOf(c.docs().get('deployment')))
}
test('only an admin can archive a terminal event, after reviewing outstanding service credits and the latest revision', async () => {
  const c = await team()
  const id = await prepare(c)
  assert.equal((await c.send('admin', 'archiveEvent', request(c, id))).code, 'STAGE')
  await complete(c, id, { settle: false })
  const pending = await c.admin('archiveList', { archived: false })
  assert.equal(pending.catalog.rows[0].blocked, true)
  const stale = request(c, id)
  assert.equal((await c.send('admin', 'archiveEvent', stale)).code, 'ATTENDANCE')
  for (const user of helpers)
    await c.ok('leader', 'settle', { userId: who(user), eventId: id, minutes: 105 })
  assert.equal((await c.send('admin', 'archiveEvent', stale)).code, 'STALE')
  const current = request(c, id)
  for (const type of ['archiveList', 'archiveEvent', 'archiveView', 'archiveExport', 'restoreEvent']) {
    assert.equal((await c.send('leader', type, current)).code, 'FORBIDDEN')
  }
  const result = await c.admin('archiveEvent', { ...current, requestId: 'save_once' })
  assert.equal(result.catalog.total, 1)
  assert.equal(result.catalog.storage.usedKiB, capacity(c).usedKiB)
  assert.equal(result.catalog.archived, true)
  assert.equal((await c.admin('archiveEvent', { ...current, requestId: 'save_once' })).replayed, true)
  const entry = stored(c).archives[0]
  assert.equal(entry.event, undefined)
  assert.equal(stored(c).events.length, 0)
  const doc = archiveId(entry)
  c.hits.length = 0
  const visitor = await c.ok('family1', 'view')
  assert.equal(visitor.view.events.length, 0)
  assert.equal(JSON.stringify(visitor).includes('archive_'), false)
  assert.equal((await c.ok('helper1', 'view')).view.totalMinutes, 105)
  assert.equal((await c.admin('archiveList', { archived: false })).catalog.total, 0)
  assert.ok(!c.hits.includes('get:' + doc))
  const ref = request(c, id)
  const { archive } = await c.admin('archiveView', ref)
  assert.equal(archive.rows.length, 11)
  assert.equal(archive.minutes, 315)
  assert.equal(archive.confirmed, 8)
  const { project } = await c.admin('archiveExport', ref)
  assert.equal(project.batches[0].demands.length, 8)
  assert.doesNotMatch(
    JSON.stringify({ archive, project }),
    /userId|shareToken|checkinCode|ownerId|requestId/,
  )
  assert.ok(c.hits.includes('get:' + doc))
  assert.ok(!c.hits.some((key) => key.startsWith('set:')))
  const restore = { ...ref, reason: '检查纸质补录', requestId: 'restore_once' }
  assert.equal((await c.admin('restoreEvent', restore)).catalog.total, 1)
  assert.equal((await c.admin('restoreEvent', restore)).replayed, true)
  assert.equal(c.docs().has(doc), false)
  assert.equal(stored(c).events[0].restoration.reason, restore.reason)
  assert.equal(stored(c).events[0].stage, 'closed')
  assert.equal(stored(c).records.length, 3)
  assert.equal((await c.ok('helper1', 'view')).view.totalMinutes, 105)
  assert.equal(
    (await c.send('leader', 'settle', { eventId: id, userId: who('helper1'), minutes: 105 })).code,
    'DUPLICATE',
  )
  await c.admin('archiveEvent', request(c, id))
  assert.equal((await c.send('admin', 'archiveView', ref)).code, 'STALE')
  assert.equal((await c.send('admin', 'restoreEvent', { ...ref, reason: '旧版本' })).code, 'STALE')
})
test('archive creation and removal roll back atomically, mismatched snapshots and ledger changes fail closed', async () => {
  const c = await team()
  const id = await prepare(c)
  await complete(c, id)
  const archive = request(c, id)
  const original = backup(c)
  c.fail('deployment')
  assert.equal((await c.send('admin', 'archiveEvent', archive)).code, 'STORAGE')
  assert.deepEqual(c.docs(), original)
  c.fail('')
  await c.admin('archiveEvent', archive)
  const ref = request(c, id)
  const doc = archiveId(stored(c).archives[0])
  const detail = c.docs().get(doc)
  const restore = { ...ref, reason: '恢复演练' }
  const saved = backup(c)
  c.fail('deployment')
  assert.equal((await c.send('admin', 'restoreEvent', restore)).code, 'STORAGE')
  assert.deepEqual(c.docs(), saved)
  c.fail('')
  for (const damaged of [
    null,
    { ...detail, appId: 'wrong' },
    { ...detail, teamKey: 'foreign' },
    { ...detail, event: { ...detail.event, title: '被修改' } },
  ]) {
    if (damaged) c.docs().set(doc, damaged)
    else c.docs().delete(doc)
    assert.equal((await c.send('admin', 'archiveView', ref)).code, 'STORAGE')
    assert.equal((await c.send('admin', 'restoreEvent', restore)).code, 'STORAGE')
    assert.equal(stored(c).events.length, 0)
    await assert.rejects(inspectBackup(c.docs()))
  }
  c.docs().set(doc, detail)
  const credit = stored(c).records[0]
  credit.minutes++
  assert.equal((await c.send('admin', 'restoreEvent', restore)).code, 'STORAGE')
  await assert.rejects(inspectBackup(backup(c)))
  credit.minutes--
  fill(c, 0.999)
  assert.equal((await c.send('admin', 'restoreEvent', restore)).code, 'LIMIT')
  assert.ok(c.docs().has(doc))
  assert.equal(stored(c).events.length, 0)
  delete stored(c).padding
  await c.admin('restoreEvent', restore)
  assert.equal(stored(c).events[0].id, id)
})
test('at 90% new growth pauses but cancellation, check-in, credits, archiving, transfer and full offline recovery still work', async () => {
  const c = await team()
  const id = await prepare(c)
  const second = await c.ok('leader', 'create', {
    templateId: 'family_tour',
    title: '另一场',
    location: '观察站',
    start: localTime(c.now() + 5 * 3600000),
  })
  fill(c, 0.9)
  assert.equal(capacity(c).usedKiB, 720)
  assert.equal((await c.admin('view')).view.storage.reserved, true)
  assert.equal((await c.send('visitor', 'apply', { name: '访客' })).code, 'LIMIT')
  await c.ok('family1', 'release', { eventId: id })
  await c.ok('leader', 'cancel', { eventId: second.eventId, reason: '因雨取消' })
  await complete(c, id, { expected: 7 })
  const report = (await c.admin('report')).csv
  await c.admin('archiveEvent', request(c, id))
  const ref = request(c, id)
  const project = sample(1250)
  await c.admin('workspaceInstall', { project })
  assert.ok(c.docs().has('project_live_1'))
  assert.deepEqual((await c.admin('workspaceExport')).project, project)
  await c.admin('workspacePause', { revision: project.revision, to: 'offline' })
  const file = (await c.admin('workspaceTransfer')).project
  assert.deepEqual(transfer.receive(transfer.read(file, sha256), 'offline').project, project)
  const fresh = backup(c)
  assert.deepEqual(documents('\ufeff' + JSON.stringify(jsonRows(c))), fresh)
  const validation = await inspectBackup(fresh, { appId, teamKey: stored(c).teamKey })
  assert.deepEqual(
    [
      validation.archives,
      validation.activeAndRecent,
      validation.projects,
      validation.credits,
      validation.minutes,
    ],
    [1, 1, 1, 3, 315],
  )
  assert.equal(validation.unreferenced, 0)
  assert.equal(validation.checkedDocuments, fresh.size)
  await assert.rejects(inspectBackup(fresh, { appId: 'foreign', teamKey: stored(c).teamKey }))
  await assert.rejects(inspectBackup(fresh, { appId, teamKey: 'other' }))
  const recovery = cloud(fresh)
  recovery.tick(3)
  assert.equal((await recovery.admin('report')).csv, report)
  assert.equal((await recovery.admin('archiveView', ref)).archive.confirmed, 7)
  assert.deepEqual((await recovery.admin('workspaceTransfer')).project, file)
  await recovery.admin('restoreEvent', {
    ...ref,
    reason: '隔离环境恢复核对',
    requestId: 'restore_after_copy',
  })
  assert.equal((await recovery.admin('report')).csv, report)
  assert.equal((await recovery.ok('helper1', 'view')).view.totalMinutes, 105)
  for (const missing of ['deployment', 'project_live_1', archiveId(stored(c).archives[0])]) {
    const broken = new Map(fresh)
    broken.delete(missing)
    await assert.rejects(inspectBackup(broken))
  }
  const orphaned = new Map(fresh)
  orphaned.set('archive_e9_1', {})
  await assert.rejects(inspectBackup(orphaned))
  const invalid = copy(jsonRows(c))
  invalid.push(invalid[0])
  assert.throws(() => documents(JSON.stringify(invalid)))
})
