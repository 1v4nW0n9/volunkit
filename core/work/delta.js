// An optional optimization only for an authenticated admin holding an
// earlier full view. Never use a delta as an import or authorization source.
const { ensure } = require('../validate')
function delta(project, base, travel, cursor, recent) {
  if (
    !project ||
    base?.id !== project.id ||
    !Number.isSafeInteger(base.cursor) ||
    base.cursor < (travel.since || 0) ||
    base.cursor > cursor ||
    !Number.isSafeInteger(base.revision) ||
    base.revision < 1 ||
    base.revision > project.revision
  )
    return null
  const { id, title, team, color, revision } = project
  const audit = project.audit.slice(base.revision)
  const touched = new Set(audit.map((a) => a.batchId))
  const changes = recent.filter((entry) => entry.revision > base.revision)
  const rowsOnly =
    changes.length === audit.length &&
    changes.every(
      (entry, i) =>
        entry.revision === base.revision + i + 1 &&
        entry.batchId === audit[i].batchId &&
        ['task', 'register'].includes(entry.kind),
    )
  const batches = project.batches
    .filter((b) => touched.has(b.id))
    .map((b) =>
      rowsOnly
        ? { id: b.id, rows: b.demands.filter((row) => row.version > base.revision) }
        : { id: b.id, batch: b },
    )
  return { id, title, team, color, from: base.revision, revision, audit, batches }
}
function advance(p, update) {
  const { id, title, team, color, from, revision, audit } = update
  ensure(
    p?.id === id && p.revision === from && from + audit.length === revision,
    'STALE',
    '项目已切换，请刷新',
  )
  const batches = p.batches.slice()
  for (const entry of update.batches) {
    const i = entry.id - 1
    if (entry.batch) batches[i] = entry.batch
    else {
      const changed = new Map(entry.rows.map((row) => [row.id, row]))
      const demands = batches[i].demands.map((row) => {
        const next = changed.get(row.id)
        changed.delete(row.id)
        return next || row
      })
      batches[i] = { ...batches[i], demands: demands.concat([...changed.values()]) }
    }
  }
  return { ...p, title, team, color, revision, batches, audit: p.audit.concat(audit) }
}
module.exports = { delta, advance }
