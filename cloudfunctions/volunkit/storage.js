// Keep the deployment, permissions and event engine in the original document.
// Only spill project snapshots when necessary. Fixed, bounded slots allow
// replacement and removal of stale chunks in the same database transaction.
const { createHash } = require('node:crypto')
const { verifiedEvent } = require('../../core/archive')
const { ensure } = require('../../core/validate')
const { LOG_PAGE, pager } = require('../../core/organization/projection')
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
const journals = ['audit', 'messages', 'records']
const slotNames = ['live', 'undo', ...journals]
function field(state, slot) {
  if (slot === 'live') return [state.workspace, 'project']
  if (slot === 'undo') return [state.workspace?.undo?.previous, 'project']
  return [state, slot]
}
function contents(state, slot) {
  const [record, key] = field(state, slot)
  return record?.[key]
}
function assign(state, slot, value) {
  const [record, key] = field(state, slot)
  record[key] = value
}
// Messages and service records are newest first in memory. Store them
// oldest first so the next entry affects only the tail of the ledger.
// Pointers without the flag predate this change for service records.
function diskOrder(slot, value, meta = null) {
  const reverse = slot === 'messages' || (slot === 'records' && (!meta || meta.oldestFirst === true))
  return reverse ? value.slice().reverse() : value
}
function pointer(value) {
  if (value?.format !== FORMAT && value?.format !== LEGACY) return null
  ensure(
    Number.isSafeInteger(value.bytes) &&
      value.bytes > 0 &&
      value.bytes <= PROJECT_LIMIT &&
      value.count === Math.ceil(value.bytes / CHUNK) &&
      (value.oldestFirst === undefined || value.oldestFirst === true) &&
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
async function expand(source, appId, state, slots = slotNames) {
  for (const slot of slots) {
    const meta = pointer(contents(state, slot))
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
    const value = JSON.parse(bytes.toString('utf8'))
    ensure(!journals.includes(slot) || Array.isArray(value), 'STORAGE', '独立记录格式异常')
    assign(state, slot, diskOrder(slot, value, meta))
  }
  return state
}
const archiveId = (entry) => 'archive_' + entry.summary.id + '_' + entry.revision
async function expandArchive(source, appId, state, eventId) {
  const index = state.archives?.findIndex((a) => a.summary.id === eventId)
  if (!(index >= 0)) return state
  const entry = state.archives[index]
  const { data } = await ref(source, archiveId(entry)).get()
  ensure(
    data && data.appId === appId && data.teamKey === state.teamKey && data.digest === entry.digest,
    'STORAGE',
    '活动档案缺失或团队不符，请核对备份',
  )
  const expanded = { ...entry, event: data.event }
  verifiedEvent(state, expanded, { sha256 })
  state.archives = state.archives.slice()
  state.archives[index] = expanded
  return state
}
const operationsId = (index) => 'operations_log_' + index
async function expandLog(source, appId, state, page) {
  const count = state.organization.sequence
  const first = count - pager(count, page, LOG_PAGE).page * LOG_PAGE
  const entries = []
  for (let i = first; i > Math.max(0, first - LOG_PAGE); i--) {
    const { data } = await ref(source, operationsId(i)).get()
    ensure(
      data && data.appId === appId && data.teamKey === state.teamKey && data.entry?.index === i,
      'STORAGE',
      '变更记录缺失或团队不符',
    )
    entries.push(data.entry)
  }
  return { ...state, operationsLog: entries }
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
  for (const slot of [...journals, 'live', 'undo']) {
    const value = contents(state, slot)
    if (!value || pointer(value)) continue
    const bytes = Buffer.from(JSON.stringify(diskOrder(slot, value)))
    if (journals.includes(slot)) {
      ensure(
        bytes.length <= PROJECT_LIMIT,
        'LIMIT',
        '审计、消息或服务记录已达单类 2 MiB 上限，请先备份并归档',
      )
      if (bytes.length <= 96 * 1024) continue
    } else {
      ensure(bytes.length <= PROJECT_LIMIT, 'LIMIT', '协作项目超过 2 MiB，请继续使用独立网页或离线工具')
      if (sizeOf(data) <= MAX_BYTES * 0.7) continue
    }
    const digest = sha256(bytes)
    const count = Math.ceil(bytes.length / CHUNK)
    const before = pointer(contents(previous, slot))
    const parts = []
    const meta = { format: FORMAT, digest, count, bytes: bytes.length, parts }
    if (slot === 'records') meta.oldestFirst = true
    assign(state, slot, meta)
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
const growth = new Set([
  'apply',
  'create',
  'resubmit',
  'book',
  'enroll',
  'assign',
  'opsAssign',
  'opsImport',
  'opsApply',
])
async function save(tx, appId, stored, updated, type) {
  // Only the catalog travels with normal operations. The detail and its
  // index change together, never as separate calls from the client.
  let archiveWrite, archiveRemove
  if (type === 'archiveEvent') {
    const [first, ...rest] = updated.archives
    const event = verifiedEvent(updated, first, { sha256 })
    const { event: _body, ...metadata } = first
    archiveWrite = {
      id: archiveId(first),
      data: { appId, teamKey: updated.teamKey, digest: first.digest, event },
    }
    ensure(sizeOf(archiveWrite.data) <= MAX_BYTES, 'LIMIT', '该活动过大，未执行归档')
    updated = { ...updated, archives: [metadata, ...rest] }
  } else if (type === 'restoreEvent') {
    const entry = stored.archives.find((a) => a.summary.id === updated.events[0].id)
    archiveRemove = archiveId(entry)
  }
  // The single deployment document remains the common write-conflict point.
  // Governance entries survive activity audit compaction without growing it.
  const { operationsLog = [], ...durable } = updated
  const begin = stored.organization?.sequence || 0
  ensure(
    begin + operationsLog.length === (durable.organization?.sequence || 0),
    'STORAGE',
    '组织记录序号不连续',
  )
  const { data, writes } = encode(appId, durable, stored)
  for (const [i, entry] of operationsLog.entries()) {
    ensure(
      entry.index === begin + i + 1 && sizeOf(entry) < MAX_BYTES - 512,
      'STORAGE',
      '组织记录写入失败',
    )
    await ref(tx, operationsId(entry.index)).set({ data: { appId, teamKey: stored.teamKey, entry } })
  }
  if (archiveWrite) await ref(tx, archiveWrite.id).set({ data: archiveWrite.data })
  if (archiveRemove) await ref(tx, archiveRemove).remove()
  if (growth.has(type)) {
    ensure(
      !usage(appId, stored).reserved && !usage(appId, data.state).reserved,
      'LIMIT',
      '已预留收尾空间，暂不接受新申请、活动和报名，请联系管理员备份迁移',
    )
  }
  for (const slot of slotNames) {
    const before = pointer(contents(stored, slot))
    const now = pointer(contents(data.state, slot))
    for (let i = now?.count || 0; i < (before?.count || 0); i++) await ref(tx, part(slot, i)).remove()
  }
  for (const row of writes) await ref(tx, row.id).set({ data: row.data })
  await ref(tx).set({ data })
  return data.state
}
function usage(appId, state) {
  const bytes = sizeOf({ appId, state })
  const logs = journals.map((slot) => pointer(state[slot])?.bytes ?? sizeOf(state[slot] || []))
  const reserved = bytes >= MAX_BYTES * 0.85 || logs.some((n) => n >= PROJECT_LIMIT * 0.85)
  const project = state.workspace?.project
  const p = project ? (pointer(project)?.bytes ?? sizeOf(project)) : 0
  return {
    usedKiB: Math.ceil(bytes / 1024),
    limitKiB: MAX_BYTES / 1024,
    projectKiB: Math.ceil(p / 1024),
    projectLimitKiB: PROJECT_LIMIT / 1024,
    reserved,
    journalsKiB: logs.map((n) => Math.ceil(n / 1024)),
    warning:
      bytes >= MAX_BYTES * 0.7 || p >= PROJECT_LIMIT * 0.7 || logs.some((n) => n >= PROJECT_LIMIT * 0.7),
  }
}
module.exports = {
  sha256,
  ref,
  expand,
  expandArchive,
  expandLog,
  operationsId,
  archiveId,
  save,
  usage,
  snapshot,
  MAX_BYTES,
  PROJECT_LIMIT,
  COLLECTION,
  sizeOf,
}
