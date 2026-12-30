/*
 * Portable custody of a project, not of its users or sessions. The host provides
 * a standard SHA-256 implementation (Web Crypto or Node). A digest catches file
 * corruption. It does not authenticate the sender or prevent deliberate forks.
 */
const { ensure, keys, integer, oneOf } = require('../validate')
const { MAX_BYTES, list } = require('./plan')
const { restore } = require('./portable')
const { inspect } = require('./inspect')
const { ledger } = require('./shifts')
const { splitTotals } = require('./fulfillment')

const { canonical } = require('../history')
const ENCODING = 'sorted-json-1'
const FORMAT = 'volunkit-transfer-1'
const LIMIT = MAX_BYTES + 64 * 1024
const WECHAT_LIMIT = 2 * 1024 * 1024
const modes = { offline: '离线工作台', web: '在线协作', wechat: '微信小程序' }
const destinations = Object.keys(modes)
const MAX_HOPS = 200
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b) || canonical(a) === canonical(b)
function path(entries, ceiling) {
  const ids = new Set()
  let prev
  return list(entries, MAX_HOPS, '交接次数').map((entry) => {
    keys(entry, ['id', 'from', 'to', 'at', 'revision'], '交接节点')
    const { id, from, to, at, revision } = entry
    ensure(
      typeof id === 'string' && /^[a-zA-Z0-9_-]{16,64}$/.test(id) && !ids.has(id),
      'TRANSFER',
      '交接编号无效或重复',
    )
    ids.add(id)
    oneOf(from, destinations, '来源端')
    oneOf(to, destinations, '接收端')
    ensure(!prev || from === prev.to, 'TRANSFER', '交接路径不连续')
    integer(at, '交接时间', 1, 8640000000000000)
    integer(revision, '交接版本', prev?.revision ?? 1, ceiling)
    prev = { id, from, to, at, revision }
    return prev
  })
}
function checkpoint(project, trail, hop) {
  ensure(!project.sample, 'SAMPLE', '虚构样例不能转为协作数据')
  // Check capacity before stopping the source or revoking any collaborators.
  if (hop.to === 'wechat' && typeof TextEncoder === 'function')
    ensure(
      new TextEncoder().encode(JSON.stringify(project)).length <= WECHAT_LIMIT,
      'LIMIT',
      '项目超过微信的 2 MiB 容量，未暂停写入。请继续使用网页或离线工具',
    )
  const history = path([...trail, { ...hop, revision: project.revision }], project.revision)
  return history[history.length - 1]
}
function outgoing(project, trail, pending) {
  const history = path([...trail, pending], project.revision)
  ensure(pending.revision === project.revision, 'STALE', '项目已变更，请重新交接')
  return { format: FORMAT, encoding: ENCODING, history, project: restore(project) }
}
function unpack(file) {
  keys(file, ['format', 'encoding', 'history', 'project', 'sha256'], '迁移文件')
  ensure(
    file.encoding === undefined || file.encoding === ENCODING,
    'TRANSFER',
    '不支持此迁移文件的校验格式',
  )
  ensure(
    file.format === FORMAT && typeof file.sha256 === 'string' && /^[0-9a-f]{64}$/.test(file.sha256),
    'TRANSFER',
    '请使用完整的 VolunKit 迁移文件',
  )
  const project = restore(file.project)
  const history = path(file.history, project.revision)
  ensure(
    history[history.length - 1]?.revision === project.revision,
    'TRANSFER',
    '交接版本和项目版本不一致',
  )
  return file.encoding
    ? { format: FORMAT, encoding: ENCODING, history, project }
    : { format: FORMAT, history, project }
}
function verify(payload, supplied, computed) {
  ensure(supplied === computed, 'CHECKSUM', '文件校验失败。请向发送方索取原始文件')
  return payload
}
// Verify the fields on the wire, independently of defaults or field order
// introduced by a later restore(). Legacy packets have no encoding tag.
function signingText(data) {
  const { format, encoding, history, project } = data
  return encoding === ENCODING
    ? canonical({ format, encoding, history, project })
    : JSON.stringify({ format, history, project })
}
function seal(payload, sha256) {
  const data = { ...payload, encoding: ENCODING }
  return { ...data, sha256: sha256(signingText(data)) }
}
function read(file, sha256) {
  const payload = unpack(file)
  let digest = sha256(signingText(file))
  if (!file.encoding && file.sha256 !== digest) digest = sha256(signingText(payload))
  return verify(payload, file.sha256, digest)
}
function returnsTo(current, travel, incoming) {
  const { project: next, history } = incoming
  const { pending, trail } = travel
  ensure(pending, 'EXISTS', '当前项目仍在使用。请先在来源端办理迁出，不能直接覆盖')
  ensure(
    next.id === current.id && next.teamKey === current.teamKey,
    'IDENTITY',
    '项目或团队与暂停中的项目不同',
  )
  const prefix = path([...trail, pending], current.revision)
  ensure(
    history.length > prefix.length && same(history.slice(0, prefix.length), prefix),
    'BRANCH',
    '交接路径不匹配。请检查是否来自本次迁出，勿覆盖原项目',
  )
  const origin = restore(current)
  ensure(
    next.revision >= origin.revision &&
      same(next.audit.slice(0, origin.revision), origin.audit) &&
      same(next.legacyEvents, origin.legacyEvents),
    'BRANCH',
    '来源端历史不一致，已保留原项目',
  )
  if (next.revision === origin.revision)
    ensure(same(next, origin), 'BRANCH', '相同版本的内容不同，请核实文件')
  for (const before of origin.batches) {
    const after = next.batches[before.id - 1]
    ensure(
      after &&
        after.plan.form === before.plan.form &&
        after.shifts.length >= before.shifts.length &&
        (!before.order || (same(after.order, before.order) && same(after.draws, before.draws))),
      'BRANCH',
      '缺少原有批次、班次或分配顺序',
    )
    const cleared = after.cleared || []
    const earlier = before.cleared || []
    ensure(same(cleared.slice(0, earlier.length), earlier), 'BRANCH', '已清理行号不连续')
    const removed = new Set(
      cleared
        .slice(earlier.length)
        .filter((r) => r.version > origin.revision)
        .map((r) => r.id),
    )
    for (const kind of ['demands', 'volunteers', 'hours']) {
      const rows = new Map(after[kind].map((row) => [row.id, row]))
      for (const row of before[kind]) {
        const updated = rows.get(row.id)
        if (
          kind === 'demands' &&
          row.source === 'self' &&
          !before.order &&
          !updated &&
          removed.has(row.id) &&
          !row.task.owner &&
          row.task.stage === 'pending'
        )
          continue
        ensure(
          updated &&
            updated.source === row.source &&
            updated.line === row.line &&
            (!row.movements ||
              (updated.movements &&
                same(updated.movements.slice(0, row.movements.length), row.movements) &&
                same(row.values, updated.values))) &&
            (updated.version > origin.revision || same(updated, row)),
          'BRANCH',
          '缺少原有明细或行版本不连续',
        )
      }
    }
  }
}
// Run at preview and again inside the destination transaction. A plain 0.3
// backup can bootstrap an empty installation but cannot supersede a project.
function receive(payload, mode, current, travel = {}, teamKey) {
  const { project, history } = payload
  const last = history[history.length - 1]
  ensure(!project.sample, 'SAMPLE', '请使用正式项目，演示数据不能迁入')
  if (teamKey) ensure(project.teamKey === teamKey, 'DEPLOYMENT', '请使用同一团队的项目文件')
  if (last)
    ensure(last.to === mode, 'DESTINATION', '此文件应在' + modes[last.to] + '接收，请核对迁移目标')
  if (current) returnsTo(current, travel, payload)
  return { project, travel: { trail: history, pending: null } }
}
function figures(project) {
  return project.batches.map((batch) => {
    const r = inspect(batch)
    return {
      id: batch.id,
      name: batch.name,
      total: r.lines.length,
      ready: r.ready.length,
      units: r.units,
      ...(r.split ? { split: r.split } : {}),
      issues: r.issues.length,
      waiting: r.waiting.length,
      excluded: r.removed.length,
      assigned: r.ready.filter((row) => row.task.owner).length,
      done: r.done,
      open: r.open,
      volunteers: batch.volunteers.length,
      shifts: batch.shifts.length,
      checkins: batch.shifts.reduce((n, s) => n + s.slots.filter((slot) => slot.checkedAt).length, 0),
      minutes: ledger(batch).minutes,
    }
  })
}
function manifest(project) {
  const batches = figures(project)
  const { id, teamKey, team, title, revision } = project
  const totals = {}
  for (const b of batches)
    for (const k of Object.keys(b))
      if (k !== 'name' && k !== 'id' && k !== 'split') totals[k] = (totals[k] || 0) + b[k]
  const split = splitTotals(batches)
  if (split) totals.split = split
  return { id, teamKey, team, title, revision, batches, totals }
}
module.exports = {
  FORMAT,
  LIMIT,
  WECHAT_LIMIT,
  MAX_HOPS,
  signingText,
  modes,
  checkpoint,
  outgoing,
  unpack,
  verify,
  seal,
  read,
  receive,
  manifest,
}
