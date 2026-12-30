// Optional, explicitly selected test. Use the same handler, cutover checks,
// chunk encoding and transaction boundaries as the deployed application.
const { randomBytes } = require('node:crypto')
const { defaults, NOW } = require('../../tests/fixture')
const { sample } = require('../../tests/transfer-sample')
const { change } = require('../../core/work/project')
const transfer = require('../../core/work/transfer')
const { handler, accountId } = require('../../cloudfunctions/volunkit/service')
const { sha256, ref, sizeOf } = require('../../cloudfunctions/volunkit/storage')
const { isolate } = require('./probe')

const chunkIds = (slot) => Array.from({ length: 4 }, (_, i) => 'project_' + slot + '_' + i)
const ids = ['deployment', ...chunkIds('live'), ...chunkIds('undo')]
const digest = (value) => sha256(JSON.stringify(value))

async function storageProbe(db) {
  const started = Date.now()
  const scope = isolate(db, 'contract_' + randomBytes(10).toString('hex'), ids)
  const appId = 'contract-only'
  const options = {
    appId,
    config: defaults(),
    getContext: () => ({ APPID: appId, OPENID: 'simulated-admin' }),
    adminIds: [accountId(appId, 'simulated-admin')],
    clock: () => NOW,
  }
  const elapsed = {}
  let step = 'setup',
    abortReached = false,
    rollback = false
  let seq = 0
  // Put the failure after the actual callback has staged its last write.
  // Never report a timeout or rejection before that point as a rollback.
  const interrupted = handler({
    ...options,
    log: () => {},
    db: {
      ...scope,
      runTransaction: (work, times) =>
        scope.runTransaction(async (tx) => {
          await work(tx)
          abortReached = true
          throw Error('intentional test rollback')
        }, times),
    },
  })
  const invoke = handler({ ...options, db: scope })
  const run = async (name, command) => {
    step = name
    const start = Date.now()
    const result = await invoke(command)
    elapsed[step] = Date.now() - start
    if (!result.ok) throw Error('test step failed')
    return result
  }
  const command = (type, fields) => ({ type, ...fields, requestId: 'storage-step-' + ++seq })
  const read = async (id) => (await ref(scope, id).get()).data
  const snapshot = async () => Promise.all(ids.map(async (id) => digest((await read(id)) ?? null)))
  async function exercise() {
    const original = sample(2000)
    original.legacyEvents = Array(600).fill('演'.repeat(300))
    const { workspace } = await run('install', command('workspaceInstall', { project: original }))
    const paused = await run(
      'pause',
      command('workspacePause', {
        revision: original.revision,
        accessVersion: workspace.accessVersion,
        to: 'offline',
      }),
    )
    const history = [paused.workspace.pending]
    // A longer title shifts the serialized bytes in all four live chunks.
    const { team, teamKey, color } = original
    const updated = change(
      original,
      { type: 'brand', batchId: 1, team, teamKey, color, title: '变更后的测试项目' },
      { now: NOW, actor: '登记甲' },
    )
    const next = transfer.checkpoint(updated, history, {
      id: randomBytes(12).toString('hex'),
      at: NOW,
      from: 'offline',
      to: 'wechat',
    })
    const incoming = command('workspaceInstall', {
      project: transfer.seal(transfer.outgoing(updated, history, next), sha256),
    })
    step = 'rollback'
    const before = await snapshot()
    const start = Date.now()
    const aborted = await interrupted(incoming)
    elapsed.rollback = Date.now() - start
    rollback = abortReached && aborted.code === 'STORAGE' && digest(before) === digest(await snapshot())
    if (!rollback) throw Error('rollback failed')
    const installed = await run('return', incoming)
    const w = (await read('deployment')).state.workspace
    const live = w.project.count,
      undo = w.undo.previous.project.count
    const current = await run('read', { type: 'workspaceExport' })
    const previous = await run('undo', command('workspaceUndo', { key: installed.workspace.undo }))
    const restoredFile = await run('verify', { type: 'workspaceExport' })
    const oldChunks = await Promise.all(chunkIds('undo').map(read))
    const restored =
      previous.workspace.pending?.id === history[0].id &&
      digest(current.project) === digest(updated) &&
      digest(restoredFile.project) === digest(original) &&
      oldChunks.every((v) => v == null)
    return {
      passed: live === 4 && undo === 4 && restored,
      live,
      undo,
      bytes: sizeOf(updated),
      rollback,
      restored,
      timingsMs: elapsed,
      elapsedMs: Date.now() - started,
    }
  }
  const result = await exercise().catch(() => ({
    passed: false,
    step,
    abortReached,
    rollback,
    timingsMs: elapsed,
    elapsedMs: Date.now() - started,
  }))
  // All nine IDs belong exclusively to this random run. No collection scan.
  const removed = await Promise.allSettled(
    ids.map(async (id) => {
      if (await read(id)) await ref(scope, id).remove()
    }),
  )
  const cleanup = removed.every((r) => r.status === 'fulfilled')
  return { ...result, cleanup, passed: result.passed && cleanup }
}
module.exports = { storageProbe }
