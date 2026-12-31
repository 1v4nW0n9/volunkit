/* Check a quiescent export offline. Never print identities, row contents,
 * raw parse failures or application secrets, and never write to the source. */
const fs = require('node:fs')
const { ensure } = require('../core/validate')
const { canonical } = require('../core/history')
const { validLeadership } = require('../core/organization/authority')
const { restore } = require('../core/work/portable')
const { verifyCredits } = require('../core/archive')
const {
  expand,
  expandArchive,
  snapshot,
  usage,
  operationsId,
} = require('../cloudfunctions/volunkit/storage')

function documents(text) {
  const raw = text.replace(/^\uFEFF/, '').trim()
  const rows = raw.startsWith('[')
    ? JSON.parse(raw)
    : raw
        .split(/\r?\n/)
        .filter((s) => s.trim())
        .map((s) => JSON.parse(s))
  const docs = new Map()
  for (const row of rows) {
    const { _id, ...data } = row
    ensure(typeof _id === 'string' && _id.length && !docs.has(_id), 'BACKUP', '备份标识缺失或重复')
    docs.set(_id, data)
  }
  return docs
}
// Before journal v1 some automatic terminations were implicit. Read those
// rows without inventing a reason, then require a complete chain on new rows.
function checkSuccession(tracker, e, steward) {
  function check(condition) {
    ensure(condition, 'BACKUP', '管理移交申请、办理结果或参与人不符')
  }
  const pending = tracker.offer
  if (e.journalVersion === undefined) {
    check(!tracker.strict)
    if (e.type === 'opsOffer') tracker.offer = e.after
    else if (
      ['opsAccept', 'opsCancel', 'opsRecover'].includes(e.type) ||
      (e.type === 'member' && e.target === pending?.to && e.after?.status !== 'active') ||
      (e.type === 'opsRevoke' && e.before?.offer)
    )
      tracker.offer = null
    return
  }
  check(e.journalVersion === 1)
  tracker.strict = true
  let reason
  if (pending) {
    if (pending.expires <= e.at) reason = 'expired'
    else if (e.type === 'opsCancel') reason = 'cancelled'
    else if (e.type === 'opsAccept') reason = 'accepted'
    else if (e.type === 'opsRecover') reason = 'recovery'
    else if (e.type === 'member' && e.target === pending.to && e.after?.status === 'suspended')
      reason = 'member_suspended'
    else if (
      e.type === 'opsRevoke' &&
      e.target === pending.to &&
      (e.before?.term || e.before)?.position === 'admin'
    )
      reason = 'admin_revoked'
  }
  if (reason) {
    const status = reason === 'expired' || reason === 'accepted' ? reason : 'cancelled'
    const result = { id: pending.id, result: status, reason }
    check(
      pending.from === steward &&
        canonical(e.succession) === canonical({ offer: pending, endedOffer: result }),
    )
    if (
      (e.type === 'member' && e.target === pending.to && e.after?.status === 'suspended') ||
      (e.type === 'opsRevoke' &&
        e.target === pending.to &&
        (e.before?.term || e.before)?.position === 'admin')
    )
      check(
        canonical(e.before?.offer) === canonical(pending) &&
          e.after?.offer === null &&
          canonical(e.after.endedOffer) === canonical(result),
      )
    tracker.offer = null
  } else check(!e.succession)
  if (e.type === 'opsAccept')
    check(
      reason === 'accepted' &&
        e.actor === pending.to &&
        canonical(e.before?.offer) === canonical(pending),
    )
  if (e.type === 'opsCancel')
    check(
      reason === 'cancelled' &&
        e.actor === steward &&
        e.target === pending.to &&
        canonical(e.before) === canonical(pending),
    )
  if (e.type === 'opsOffer') {
    const next = e.after
    check(
      !tracker.offer &&
        e.actor === steward &&
        next?.from === steward &&
        next.to === e.target &&
        next.to !== steward &&
        next.id === e.index &&
        next.at === e.at &&
        next.expires === e.at + 86400000 &&
        canonical(e.before) === canonical(pending),
    )
    tracker.offer = next
  }
}
// Rebuild the succession, current policy and operating credits from the
// independently stored history. A syntactically valid but mixed export (for
// example, yesterday's deployment with today's rows) is not restorable.
function verifyOperations(docs, read, stored, appId) {
  const credits = new Map()
  const org = stored.organization
  if (stored.schema === 1) {
    ensure(!org, 'BACKUP', '组织运营版本异常')
    return credits
  }
  ensure(validLeadership(org) && org.sequence < docs.size, 'BACKUP', '管理任职或组织版本异常')
  const tracker = { strict: false, offer: null }
  let steward,
    policy,
    policyVersion = 0
  for (let i = 1; i <= org.sequence; i++) {
    const id = operationsId(i)
    const row = docs.get(id)
    const e = row?.entry
    ensure(
      row?.appId === appId &&
        row.teamKey === stored.teamKey &&
        e?.index === i &&
        e.version === i &&
        e.actor &&
        e.target &&
        e.result &&
        Number.isSafeInteger(e.at),
      'BACKUP',
      '组织变更记录不完整',
    )
    checkSuccession(tracker, e, steward)
    if (i === 1) {
      ensure(e.type === 'opsInitialize' && e.actor === e.after.steward, 'BACKUP', '缺少组织初始化记录')
      steward = e.after.steward
      policy = e.after.policy
      policyVersion++
    } else if (e.type === 'opsAccept' || e.type === 'opsRecover') {
      ensure(
        e.before.steward === steward && e.after.steward === e.actor && e.actor !== steward,
        'BACKUP',
        '管理移交记录异常',
      )
      steward = e.after.steward
    } else if (e.type === 'opsPolicy') {
      ensure(
        e.actor === steward && canonical(e.before) === canonical(policy),
        'BACKUP',
        '审批方案版本断开',
      )
      policy = e.after
      policyVersion++
    } else if (e.type === 'opsVerify' && e.after?.status === 'completed' && e.after.minutes) {
      ensure(
        e.before?.id &&
          !credits.has(e.before.id) &&
          e.target === e.before.userId &&
          e.actor !== e.target &&
          e.before.minutes === e.after.minutes,
        'BACKUP',
        '组织运营核定记录异常',
      )
      credits.set(e.before.id, e)
    }
    ensure(e.policyVersion === policyVersion, 'BACKUP', '规则版本不连续')
    read.add(id)
  }
  ensure(
    (!tracker.strict || canonical(org.offer) === canonical(tracker.offer)) &&
      steward === org.steward &&
      policyVersion === org.policyVersion &&
      canonical(policy) === canonical(org.policy),
    'BACKUP',
    '现任管理人或规则与日志不符',
  )
  const terms = new Set()
  for (const a of org.appointments) {
    const key = a.userId + ':' + a.position
    ensure(
      a.userId &&
        org.policy.positions.some((p) => p.id === a.position) &&
        !terms.has(key) &&
        (a.appointmentId === undefined ||
          (Number.isSafeInteger(a.appointmentId) &&
            a.appointmentId >= 0 &&
            a.appointmentId <= org.version)) &&
        Number.isSafeInteger(a.since) &&
        (a.until === null || (Number.isSafeInteger(a.until) && a.until > a.since)),
      'BACKUP',
      '组织任职缺失或重复',
    )
    terms.add(key)
  }
  return credits
}
async function inspectBackup(docs, expected) {
  const main = docs.get('deployment')
  ensure(
    main?.appId && [1, 2].includes(main.state?.schema) && main.state.teamKey,
    'BACKUP',
    '缺少部署记录',
  )
  const { state: stored, appId } = main
  if (expected)
    ensure(
      appId === expected.appId && stored.teamKey === expected.teamKey,
      'BACKUP',
      '部署信息与备份不符',
    )
  const plan = usage(appId, stored)
  const read = new Set(['deployment'])
  const operations = verifyOperations(docs, read, stored, appId)
  const source = {
    collection: () => ({
      doc: (id) => ({
        get: async () => {
          read.add(id)
          return { data: docs.get(id) }
        },
      }),
    }),
  }
  const state = await expand(source, appId, snapshot(stored))
  const { events, members, messages, records, audit, archives = [] } = state
  ensure(
    [events, members, messages, records, audit, archives].every(Array.isArray),
    'BACKUP',
    '记录不完整',
  )
  const ids = new Set(),
    creditIds = new Set()
  const byEvent = new Map()
  for (const record of records) {
    ensure(record.id && !creditIds.has(record.id), 'BACKUP', '工时记录编号缺失或重复')
    creditIds.add(record.id)
    if (record.kind === 'operations') {
      const credit = operations.get(record.taskId)
      ensure(
        credit &&
          record.eventId === 'operations' &&
          record.userId === credit.target &&
          record.approvedBy === credit.actor &&
          record.approvedAt === credit.at &&
          record.minutes === credit.after.minutes &&
          record.approvedBy !== record.userId &&
          Number.isSafeInteger(record.minutes) &&
          record.minutes > 0 &&
          record.minutes <= 1440,
        'BACKUP',
        '组织运营工时核定异常',
      )
      operations.delete(record.taskId)
      continue
    }
    const list = byEvent.get(record.eventId) || []
    list.push(record)
    byEvent.set(record.eventId, list)
  }
  ensure(!operations.size, 'BACKUP', '缺少已核定的组织运营工时')
  function verify(event) {
    ensure(event.id && !ids.has(event.id), 'BACKUP', '活动编号缺失或重复')
    ids.add(event.id)
    verifyCredits(event, byEvent.get(event.id) || [])
    byEvent.delete(event.id)
  }
  events.forEach(verify)
  for (const [index, entry] of archives.entries()) {
    const expanded = await expandArchive(source, appId, snapshot(state), entry.summary.id)
    verify(expanded.archives[index].event)
  }
  ensure(!byEvent.size, 'BACKUP', '存在未关联的服务记录')
  const projects = [state.workspace?.project, state.workspace?.undo?.previous?.project].filter(Boolean)
  for (const p of projects) ensure(restore(p).teamKey === state.teamKey, 'BACKUP', '协作项目团队不符')
  for (const id of docs.keys())
    if (/^(archive_|operations_log_|project_(?:live|undo|messages|records|audit)_)/.test(id))
      ensure(read.has(id), 'BACKUP', '存在主文档未引用的档案或分片')
  const temporary = [...docs.keys()].filter((k) => k.startsWith('temp_')).length
  return {
    ok: true,
    activeAndRecent: events.length,
    archives: archives.length,
    credits: records.length,
    minutes: records.reduce((n, r) => n + r.minutes, 0),
    projects: projects.length,
    ...(stored.organization
      ? {
          operationsVersion: stored.organization.version,
          policyVersion: stored.organization.policyVersion,
        }
      : {}),
    checkedDocuments: read.size,
    temporary,
    unreferenced: docs.size - read.size - temporary,
    storage: plan,
  }
}
async function main(deploymentFile) {
  try {
    const file = process.argv[2]
    if (!file || file === '--help') {
      console.log(
        '用法  node check-backup.cjs <可信的全量集合 JSON 或 JSONL 文件>\n仅在本机核对管理交接、组织规则、活动、工时、档案、分片和项目。不会连接云端或写入数据库。',
      )
      if (!file) process.exitCode = 2
      return
    }
    const expected = deploymentFile ? JSON.parse(fs.readFileSync(deploymentFile, 'utf8')) : null
    const result = await inspectBackup(
      documents(fs.readFileSync(file, 'utf8')),
      expected ? { appId: expected.appId, teamKey: expected.config.team.key } : undefined,
    )
    console.log(JSON.stringify(result, null, 2))
  } catch {
    console.error('备份核对未通过。请检查文件格式、主文档、分片、档案、工时与团队归属，勿覆盖原环境。')
    process.exitCode = 1
  }
}
module.exports = { documents, inspectBackup, main }
if (require.main === module) main()
