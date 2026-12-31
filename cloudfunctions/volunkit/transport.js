// Files travel through the same server-only collection. Fixed slots bound
// abandoned uploads. Tokens are never sufficient without the original identity.
const { randomBytes } = require('node:crypto')
const { ensure, keys, integer } = require('../../core/validate')
const { split, PART_BYTES, MAX_PARTS, fileReads } = require('../../core/file-parts')
const { ref, COLLECTION, PROJECT_LIMIT, sha256, sizeOf } = require('./storage')
const TTL = 10 * 60 * 1000
const GROUP = 8
const MAX_FILE = PROJECT_LIMIT + 64 * 1024
const channels = ['upload', 'preview', 'export']
const stale = '临时文件已过期或项目已变化，请重新选择原文件或导出'
const unique = () => randomBytes(16).toString('hex')
const validId = (id) => typeof id === 'string' && /^[a-zA-Z0-9_-]{8,64}$/.test(id)
function check(ticket, upload = false) {
  keys(ticket, upload ? ['id', 'count'] : ['id', 'count', 'digest'], '临时文件凭据')
  ensure(validId(ticket.id), 'FILE', stale)
  integer(ticket.count, '文件分段数', 1, MAX_PARTS)
  if (!upload)
    ensure(typeof ticket.digest === 'string' && /^[a-f0-9]{64}$/.test(ticket.digest), 'FILE', stale)
}
async function batches(count, work) {
  const values = []
  for (let i = 0; i < count; i += 6) {
    const group = Array.from({ length: Math.min(count - i, 6) }, (_, j) => work(i + j))
    values.push(...(await Promise.all(group)))
  }
  return values
}
function files({
  db,
  appId,
  actorId,
  admin,
  authorityVersion = 0,
  activePositions = '',
  clock,
  load,
  diagnose,
}) {
  const doc = (channel, index) => ref(db, 'temp_' + actorId + '_' + channel + '_' + index)
  const owner = (channel, id) => ({ kind: 'volunkit-file-1', appId, actorId, channel, session: id })
  const put = (channel, id, index, value) =>
    doc(channel, index).set({
      data: {
        ...owner(channel, id),
        index,
        admin,
        authorityVersion,
        activePositions,
        expires: clock() + TTL,
        ...value,
      },
    })
  async function get(channel, id, index) {
    const { data } = await doc(channel, index).get()
    if (
      !data ||
      data.index !== index ||
      data.admin !== admin ||
      (data.authorityVersion ?? 0) !== authorityVersion ||
      // A qualification or term may lapse without any database write.
      (data.activePositions ?? '') !== activePositions ||
      !(data.expires > clock()) ||
      !Object.entries(owner(channel, id)).every(([k, v]) => data[k] === v)
    )
      return null
    return data
  }
  // Match the exact session, not just a reusable slot. A late cancellation
  // must not delete files belonging to a newer preview on a second device.
  async function discard(channel, id) {
    ensure(channels.includes(channel) && validId(id), 'FILE', stale)
    try {
      await db.collection(COLLECTION).where(owner(channel, id)).remove()
    } catch (error) {
      // Cleanup errors must never change the result of a committed mutation.
      diagnose(error)
    }
  }
  async function expire() {
    // Opportunistic collection of abandoned files, including former owners.
    // The marker is absent on live data, ledger chunks and rollback copies.
    if (!db.command?.lte) return
    try {
      await db
        .collection(COLLECTION)
        .where({ kind: 'volunkit-file-1', appId, expires: db.command.lte(clock()) })
        .remove()
    } catch (error) {
      diagnose(error)
    }
  }
  async function stage(input) {
    ensure(admin, 'FORBIDDEN', '需要项目管理员权限')
    keys(input, ['type', 'upload', 'index', 'content'], '上传分段')
    check(input.upload, true)
    const { id, count } = input.upload
    const index = integer(input.index, '文件分段', 0, count - 1)
    ensure(
      typeof input.content === 'string' && sizeOf(input.content) <= PART_BYTES + 2,
      'SIZE',
      '文件分段过大',
    )
    await put('upload', id, index, { count, content: input.content })
    return { ok: true }
  }
  async function assemble(upload) {
    ensure(admin, 'FORBIDDEN', '需要项目管理员权限')
    check(upload, true)
    const { id, count } = upload
    const parts = await batches(count, async (i) => {
      const data = await get('upload', id, i)
      ensure(data?.count === count && typeof data.content === 'string', 'FILE', stale)
      return data.content
    })
    const text = parts.join('')
    ensure(Buffer.byteLength(text) <= MAX_FILE, 'LIMIT', '文件过大，请使用网页或离线工具')
    try {
      return JSON.parse(text)
    } catch {
      ensure(false, 'FILE', '文件分段不完整，请重新上传')
    }
  }
  async function save(channel, text, revision, parts = split(text)) {
    ensure(parts.length <= MAX_PARTS, 'LIMIT', '文件过大，请使用网页或离线工具')
    await expire()
    const ticket = { id: unique(), digest: sha256(text), count: parts.length }
    await batches(Math.ceil(parts.length / GROUP), (i) =>
      put(channel, ticket.id, i, {
        revision,
        digest: ticket.digest,
        count: ticket.count,
        parts: parts.slice(i * GROUP, (i + 1) * GROUP),
        hashes: parts.slice(i * GROUP, (i + 1) * GROUP).map(sha256),
      }),
    )
    return ticket
  }
  async function restore(ticket) {
    ensure(admin, 'FORBIDDEN', '需要项目管理员权限')
    check(ticket)
    const chunks = await batches(Math.ceil(ticket.count / GROUP), (i) => get('preview', ticket.id, i))
    if (chunks.some((d) => d?.digest !== ticket.digest || d.count !== ticket.count)) return null
    const text = chunks.flatMap((d) => d.parts).join('')
    ensure(sha256(text) === ticket.digest, 'FILE', stale)
    return { file: JSON.parse(text), expires: Math.min(...chunks.map((d) => d.expires)) }
  }
  async function outgoing(reply, revision) {
    const text = JSON.stringify(reply)
    if (Buffer.byteLength(text) <= PART_BYTES) return reply
    const parts = split(text)
    const ticket = await save('export', text, revision, parts)
    return { ok: true, download: ticket, index: 0, content: parts[0] }
  }
  async function download(input) {
    keys(input, ['type', 'ticket', 'index'], '下载分段')
    const { ticket, index } = input
    check(ticket)
    integer(index, '文件分段', 0, ticket.count - 1)
    const file = await get('export', ticket.id, Math.floor(index / GROUP))
    ensure(file?.digest === ticket.digest && file.count === ticket.count, 'FILE', stale)
    // Recheck the version on each download. A change of owner, suspension
    // or revocation also changes the deployment revision.
    ensure((await load(db)).revision === file.revision, 'STALE', stale)
    const content = file.parts[index % GROUP]
    ensure(
      typeof content === 'string' && sha256(content) === file.hashes?.[index % GROUP],
      'FILE',
      stale,
    )
    return { ok: true, index, content }
  }
  async function prepare(input) {
    if (input?.type === 'fileUpload') return { reply: await stage(input) }
    if (input?.type === 'fileDownload') return { reply: await download(input) }
    if (input?.type === 'fileDiscard') {
      keys(input, ['type', 'channel', 'id'], '删除临时文件')
      await discard(input.channel, input.id)
      return { reply: { ok: true } }
    }
    if (input?.type === 'workspacePreview' && input.stage === true) {
      ensure(admin, 'FORBIDDEN', '需要项目管理员权限')
      keys(input, ['type', 'stage', 'project', 'upload'], '项目预览')
      ensure(!!input.upload !== !!input.project, 'FILE', stale)
      const project = input.upload ? await assemble(input.upload) : input.project
      return {
        command: { type: input.type, project },
        finish: async (reply) => {
          reply.ticket = await save('preview', JSON.stringify(project), null)
          return reply
        },
      }
    }
    if (input?.type === 'workspaceInstall' && input.ticket) {
      keys(input, ['type', 'requestId', 'ticket'], '接收文件')
      const staged = await restore(input.ticket)
      return {
        command: input,
        staged,
        finish: async (reply) => {
          await discard('preview', input.ticket.id)
          return reply
        },
      }
    }
    if (input?.parts === true && fileReads.includes(input.type)) {
      const { parts: _parts, ...command } = input
      return { command, finish: outgoing }
    }
    return { command: input }
  }
  return prepare
}
module.exports = { files }
