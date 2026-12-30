// Resolve ownership separately from authority. A name in a saved task is
// historical business data, never a credential granting a new worker access.
const { ensure, keys } = require('../validate')
const { sameArea } = require('./plan')
function workers(grants, batchId, area, now) {
  return grants.filter(
    (g) =>
      g.role === 'worker' &&
      g.batchId === batchId &&
      sameArea(g.area, area) &&
      g.kind !== 'invite' &&
      g.enabled !== false &&
      (!g.expires || now < g.expires),
  )
}
function loads(report, grants, batchId, now) {
  const result = []
  for (const area of report.areas) {
    const people = new Map()
    const active = new Set(workers(grants, batchId, area.name, now).map((g) => g.actor))
    for (const row of area.rows) {
      const { owner, stage } = row.task
      if (stage === 'done' || row.movements) continue
      if (!people.has(owner))
        people.set(owner, {
          area: area.name,
          from: owner,
          count: 0,
          issues: 0,
          covered: active.has(owner),
        })
      const item = people.get(owner)
      item.count++
      if (stage === 'issue') item.issues++
    }
    result.push(...people.values())
  }
  return result.sort(
    (a, b) => Number(a.covered) - Number(b.covered) || b.issues - a.issues || b.count - a.count,
  )
}
function authorizeHandover(cmd, grants, now) {
  keys(cmd, ['type', 'batchId', 'area', 'from', 'owner'], '任务交班')
  ensure(cmd.owner !== cmd.from, 'NO_CHANGE', '请选择不同的接班人')
  ensure(
    cmd.owner === '' || workers(grants, cmd.batchId, cmd.area, now).some((g) => g.actor === cmd.owner),
    'AREA',
    '接班人须有当前批次、本组的有效执行权限，请先核对授权',
  )
}
module.exports = { workers, loads, authorizeHandover }
