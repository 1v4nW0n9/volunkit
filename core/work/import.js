const { ensure, keys, integer, oneOf } = require('../validate')
const { enabled, normalize, list, MAX_ROWS } = require('./plan')
const { fields } = require('./inspect')

// Key space is one batch and one table. A changed filename or line number
// must not duplicate a paste or a spreadsheet. Keep both versions of a key
// occupied after a correction, even when its original row was excluded.
function compareImport(batch, kind, input) {
  oneOf(kind, enabled(batch.plan), '数据表')
  const rows = list(input, MAX_ROWS, '导入行')
  ensure(rows.length, 'ROWS', '请先选择要导入的行')
  const existing = new Map(),
    sessions = new Map(),
    known = new Set()
  const session = (v) =>
    v.member.trim() && v.checkin.trim() && JSON.stringify([normalize(v.member), v.checkin.trim()])
  const signature = (v) => JSON.stringify({ ...v, code: normalize(v.code) })
  for (const row of batch[kind]) {
    for (const v of [row.values, row.original]) {
      if (!v) continue
      const code = normalize(v.code)
      if (code && !existing.has(code)) existing.set(code, row)
      if (row.source === 'sheet') known.add(signature(v))
      if (kind === 'hours' && !row.excluded && session(v)) sessions.set(session(v), row)
    }
  }
  const additions = [],
    conflicts = []
  let unchanged = 0
  for (const raw of rows) {
    keys(raw, ['values', 'line'], '导入行')
    const line = integer(raw.line ?? 0, '原表行号', 0, Number.MAX_SAFE_INTEGER)
    const values = fields(raw.values, batch.plan, kind)
    if (known.has(signature(values))) {
      unchanged++
      continue
    }
    const previous =
      existing.get(normalize(values.code)) || (kind === 'hours' && sessions.get(session(values)))
    if (!previous) {
      additions.push({ line, values })
      continue
    }
    const differences = Object.keys(values)
      .filter((key) => values[key] !== previous.values[key])
      .map((key) => ({ key, before: previous.values[key], after: values[key] }))
    conflicts.push({
      line,
      code: values.code,
      id: previous.id,
      source: previous.source,
      excluded: !!previous.excluded,
      differences,
    })
  }
  return { additions, unchanged, conflicts }
}
module.exports = { compareImport }
