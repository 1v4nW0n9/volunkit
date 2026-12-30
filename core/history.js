// Live activity and WeChat workspace requests share one idempotency namespace.
// A sorted representation lets clients reorder JSON keys on a retry.
const { ensure } = require('./validate')
const WINDOW_MS = 24 * 60 * 60 * 1000
const indexes = new WeakMap()
function canonical(value) {
  return JSON.stringify(value, (_, v) => {
    if (v === null || typeof v !== 'object' || Array.isArray(v)) return v
    return Object.fromEntries(
      Object.keys(v)
        .sort()
        .map((key) => [key, v[key]]),
    )
  })
}
function signature(ctx, cmd) {
  const raw = canonical(cmd)
  if (ctx.sha256) return ctx.sha256(raw)
  // The local rehearsal has no server identity or secrets. Use only a
  // non-security checksum there to catch accidental command ID reuse.
  let sum = 0
  for (let i = 0; i < raw.length; i++) sum = (Math.imul(sum, 31) + raw.charCodeAt(i)) | 0
  return 'local-' + raw.length + '-' + (sum >>> 0).toString(36)
}
function lookup(audit, actor, id) {
  let index = indexes.get(audit)
  if (!index || index.length !== audit.length) {
    const entries = new Map()
    for (const a of audit) entries.set(a.actorId + ':' + a.requestId, a)
    index = { length: audit.length, entries }
    indexes.set(audit, index)
  }
  return index.entries.get(actor + ':' + id)
}
function replay(state, ctx, cmd) {
  const id = cmd.requestId
  ensure(typeof id === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id), 'INVALID', '无效的请求编号')
  const before = lookup(state.audit, ctx.actorId, id)
  const digest = signature(ctx, cmd)
  if (before) {
    // Old activity commands only recorded type and target. Old workspace
    // commands used the unsorted wire representation.
    const legacy =
      before.digest === undefined || (ctx.sha256 && ctx.sha256(JSON.stringify(cmd)) === before.digest)
    ensure(
      before.type === cmd.type &&
        before.target === (cmd.eventId || null) &&
        (before.digest === digest || legacy),
      'REPLAY',
      '请为新操作生成新请求编号',
    )
  }
  return { before, digest }
}
function record(state, ctx, cmd, digest, result, extra = {}) {
  state.revision++
  if (state.auditSummary)
    state.auditSummary = { ...state.auditSummary, byType: { ...state.auditSummary.byType } }
  state.audit = [
    ...state.audit,
    {
      at: ctx.now,
      revision: state.revision,
      requestId: cmd.requestId,
      actorId: ctx.actorId,
      type: cmd.type,
      target: cmd.eventId || null,
      subject: cmd.userId || null,
      digest,
      result,
      ...extra,
    },
  ]
  const cutoff = ctx.now - WINDOW_MS
  state.audit = state.audit.filter((item) => {
    if (!Number.isSafeInteger(item.at) || item.at >= cutoff) return true
    const info = (state.auditSummary ??= { count: 0, through: 0, byType: {} })
    info.count++
    info.through = Math.max(info.through, item.at)
    info.byType[item.type] = (info.byType[item.type] || 0) + 1
    return false
  })
  if (!Array.isArray(state.messages)) return
  // Messages are newest first. Never drop an unread notification.
  const kept = new Map()
  let read = 0
  state.messages = state.messages.filter((m) => {
    if (!m.read) return true
    const n = kept.get(m.to) || 0
    if (n >= 20 || read >= 200) return false
    kept.set(m.to, n + 1)
    read++
    return true
  })
}
module.exports = { canonical, replay, record, signature }
