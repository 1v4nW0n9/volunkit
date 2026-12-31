const assert = require('node:assert/strict')
const { defaults, NOW } = require('./fixture')
const { copy } = require('../core/validate')
const { readOnly } = require('../core/operations')
const { handler, accountId, MAX_BYTES } = require('../cloudfunctions/volunkit/service')
const { sizeOf } = require('../cloudfunctions/volunkit/storage')
const config = defaults()
const appId = 'cloud-cutover'
const who = (id) => accountId(appId, id)
// Optimistic multi-document transaction fixture. Deliberately fail one write
// after earlier chunks have been staged and retry conflicting transactions.
function cloud(initial = [], settings = {}) {
  let records = new Map(initial),
    seq = 0,
    now = NOW,
    version = 0,
    retries = 0,
    fail = ''
  let onChunk
  const hits = []
  const docs = (map) => ({
    collection(name) {
      assert.equal(name, 'volunkit')
      return {
        where: (match) => ({
          remove: async () => {
            for (const [id, d] of map)
              if (Object.entries(match).every(([k, v]) => d[k] === v)) map.delete(id)
          },
        }),
        doc(id) {
          return {
            get: async () => {
              hits.push('get:' + id)
              if (onChunk && id.startsWith('project_live_')) {
                const next = onChunk
                onChunk = null
                await next()
                return { data: copy(records.get(id) || null) }
              }
              return { data: copy(map.get(id) || null) }
            },
            set: async ({ data }) => {
              hits.push('set:' + id)
              if (fail === id) throw Error('private data')
              assert.ok(sizeOf(data) <= MAX_BYTES)
              map.set(id, copy(data))
            },
            remove: async () => map.delete(id),
          }
        },
      }
    },
  })
  const db = {
    collection: (name) => docs(records).collection(name),
    async runTransaction(work) {
      for (let attempt = 0; attempt < 3; ++attempt) {
        const before = version
        const batch = new Map(records)
        const result = await work(docs(batch))
        if (before !== version) {
          retries++
          continue
        }
        records = batch
        version++
        return result
      }
      throw Object.assign(new Error('transaction exhausted'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
    },
  }
  async function send(id, type, fields = {}) {
    const call = handler({
      db,
      appId,
      config,
      getContext: () => ({ APPID: appId, OPENID: id }),
      adminIds: [who('admin'), who('secondAdmin')],
      clock: () => now,
      ...settings,
    })
    return call({
      type,
      ...(!readOnly(type) && !type.startsWith('file') ? { requestId: 'operation_' + ++seq } : {}),
      ...fields,
    })
  }
  async function ok(id, type, fields = {}) {
    const r = await send(id, type, fields)
    assert.equal(r.ok, true, type + ' ' + (r.message || r.code))
    return r
  }
  const admin = (type, fields) => {
    const guarded = [
      'workspaceGrant',
      'workspaceRevoke',
      'workspaceHandover',
      'workspacePause',
    ].includes(type)
    return ok(
      'admin',
      type,
      guarded
        ? { accessVersion: records.get('deployment')?.state.workspace?.accessVersion || 0, ...fields }
        : fields,
    )
  }
  async function enroll(actor, name) {
    await ok(actor, 'apply', { name })
    await admin('member', { userId: who(actor), roles: [], status: 'active', qualifications: {} })
  }
  function grant(id, role, actor, other = {}) {
    return admin('workspaceGrant', { role, userId: who(id), area: '北组', batchId: 1, actor, ...other })
  }
  return {
    send,
    ok,
    admin,
    enroll,
    grant,
    onChunk: (fn) => {
      onChunk = fn
    },
    hits,
    docs: () => records,
    now: () => now,
    fail: (id) => {
      fail = id
    },
    tick: (hours) => {
      now += hours * 3600000
    },
    retries: () => retries,
  }
}

module.exports = { cloud, appId, who, config }
