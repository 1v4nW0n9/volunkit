// Keep the deployment, permissions and event engine in the original document.
// Only spill project snapshots when necessary. Fixed, bounded slots allow
// replacement and removal of stale chunks in the same database transaction.
const { createHash } = require('node:crypto')
const { ensure } = require('../../core/validate')
const { WECHAT_LIMIT: PROJECT_LIMIT } = require('../../core/work/transfer')
const COLLECTION = 'volunkit'
const MAX_BYTES = 800 * 1024
const CHUNK = 512 * 1024
const LEGACY = 'volunkit-chunks-1'
const FORMAT = 'volunkit-chunks-2'
const validDigest = (v) => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const sizeOf = (data) => Buffer.byteLength(JSON.stringify(data))
const sha256 = (data) => createHash('sha256').update(data).digest('hex')
const ref = (source, id = 'deployment') => source.collection(COLLECTION).doc(id)
const part = (slot, i) => 'project_' + slot + '_' + i
const slots = (state) => ({ live: state.workspace, undo: state.workspace?.undo?.previous })
function pointer(value) {
  if (value?.format !== FORMAT && value?.format !== LEGACY) return null
  ensure(
    Number.isSafeInteger(value.bytes) &&
      value.bytes > 0 &&
      value.bytes <= PROJECT_LIMIT &&
      value.count === Math.ceil(value.bytes / CHUNK) &&
      validDigest(value.digest) &&
      (value.format === LEGACY ||
        (Array.isArray(value.parts) &&
          value.parts.length === value.count &&
          value.parts.every(validDigest))),
    'STORAGE',
    '项目分片目录异常，请联系维护人核对备份',
  )
  return value
}
async function expand(source, appId, state, includeUndo = false) {
  for (const [slot, record] of Object.entries(slots(state))) {
    if (slot === 'undo' && !includeUndo) continue
    const meta = pointer(record?.project)
    if (!meta) continue
    const chunks = []
    for (let i = 0; i < meta.count; i++) {
      const { data } = await ref(source, part(slot, i)).get()
      ensure(
        data &&
          data.appId === appId &&
          data.index === i &&
          data.digest === (meta.format === LEGACY ? meta.digest : meta.parts[i]) &&
          typeof data.content === 'string' &&
          data.content.length <= 4 * Math.ceil(CHUNK / 3),
        'STORAGE',
        '项目分片不完整，请刷新后核对备份',
      )
      const chunk = Buffer.from(data.content, 'base64')
      ensure(
        chunk.length === Math.min(CHUNK, meta.bytes - i * CHUNK) &&
          (meta.format === LEGACY || sha256(chunk) === meta.parts[i]),
        'STORAGE',
        '项目分片校验失败，请刷新后核对备份',
      )
      chunks.push(chunk)
    }
    const bytes = Buffer.concat(chunks)
    ensure(
      bytes.length === meta.bytes && sha256(bytes) === meta.digest,
      'STORAGE',
      '项目分片校验失败，请刷新后核对备份',
    )
    record.project = JSON.parse(bytes.toString('utf8'))
  }
  return state
}
function snapshot(input) {
  const state = { ...input }
  if (state.workspace) {
    state.workspace = { ...state.workspace }
    const undo = state.workspace.undo
    if (undo?.previous) state.workspace.undo = { ...undo, previous: { ...undo.previous } }
  }
  return state
}
function encode(appId, input, previous) {
  const state = snapshot(input)
  const data = { appId, state }
  const writes = []
  for (const [slot, record] of Object.entries(slots(state))) {
    if (!record || pointer(record.project)) continue
    const bytes = Buffer.from(JSON.stringify(record.project))
    ensure(bytes.length <= PROJECT_LIMIT, 'LIMIT', '协作项目超过 2 MiB，请继续使用独立网页或离线工具')
    if (sizeOf(data) <= MAX_BYTES * 0.7) continue
    const digest = sha256(bytes)
    const count = Math.ceil(bytes.length / CHUNK)
    const before = pointer(previous[slot]?.project)
    const parts = []
    record.project = { format: FORMAT, digest, count, bytes: bytes.length, parts }
    for (let i = 0; i < count; i++) {
      const chunk = bytes.subarray(i * CHUNK, (i + 1) * CHUNK)
      const hash = sha256(chunk)
      parts.push(hash)
      if (before?.format === FORMAT && before.parts[i] === hash) continue
      writes.push({
        id: part(slot, i),
        data: { appId, index: i, digest: hash, content: chunk.toString('base64') },
      })
    }
  }
  ensure(sizeOf(data) <= MAX_BYTES, 'LIMIT', '活动与权限记录已达试点上限，请联系维护人备份并迁移')
  return { data, writes }
}
async function save(tx, appId, stored, updated) {
  const { data, writes } = encode(appId, updated, slots(stored))
  const after = slots(data.state)
  for (const [slot, record] of Object.entries(slots(stored))) {
    const before = pointer(record?.project)
    const now = pointer(after[slot]?.project)
    for (let i = now?.count || 0; i < (before?.count || 0); i++) await ref(tx, part(slot, i)).remove()
  }
  for (const row of writes) await ref(tx, row.id).set({ data: row.data })
  await ref(tx).set({ data })
  return data.state
}
function usage(appId, state) {
  const bytes = sizeOf({ appId, state })
  const project = state.workspace?.project
  const p = project ? (pointer(project)?.bytes ?? sizeOf(project)) : 0
  return {
    usedKiB: Math.ceil(bytes / 1024),
    limitKiB: MAX_BYTES / 1024,
    projectKiB: Math.ceil(p / 1024),
    projectLimitKiB: PROJECT_LIMIT / 1024,
    warning: bytes >= MAX_BYTES * 0.7 || p >= PROJECT_LIMIT * 0.7,
  }
}
module.exports = {
  sha256,
  ref,
  expand,
  save,
  usage,
  snapshot,
  MAX_BYTES,
  PROJECT_LIMIT,
  COLLECTION,
  sizeOf,
}
