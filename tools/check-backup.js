/* Check a quiescent export offline. Never print identities, row contents,
 * raw parse failures or application secrets, and never write to the source. */
const fs = require('node:fs')
const { ensure } = require('../core/validate')
const { restore } = require('../core/work/portable')
const { verifyCredits } = require('../core/archive')
const { expand, expandArchive, snapshot, usage } = require('../cloudfunctions/volunkit/storage')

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
async function inspectBackup(docs, expected) {
  const main = docs.get('deployment')
  ensure(main?.appId && main.state?.schema === 1 && main.state.teamKey, 'BACKUP', '缺少部署记录')
  const { state: stored, appId } = main
  if (expected)
    ensure(
      appId === expected.appId && stored.teamKey === expected.teamKey,
      'BACKUP',
      '部署信息与备份不符',
    )
  const plan = usage(appId, stored)
  const read = new Set(['deployment'])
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
    const list = byEvent.get(record.eventId) || []
    list.push(record)
    byEvent.set(record.eventId, list)
  }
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
    if (/^(archive_|project_(?:live|undo|messages|records|audit)_)/.test(id))
      ensure(read.has(id), 'BACKUP', '存在主文档未引用的档案或分片')
  const temporary = [...docs.keys()].filter((k) => k.startsWith('temp_')).length
  return {
    ok: true,
    activeAndRecent: events.length,
    archives: archives.length,
    credits: records.length,
    minutes: records.reduce((n, r) => n + r.minutes, 0),
    projects: projects.length,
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
        '用法  node check-backup.cjs <可信的全量集合 JSON 或 JSONL 文件>\n仅在本机核对活动、工时、档案、分片和项目。不会连接云端或写入数据库。',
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
