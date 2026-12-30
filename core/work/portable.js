const { ensure, keys, integer, bool } = require('../validate')
const { label, readTask } = require('../service')
const { FORMAT, MAX_ROWS, MAX_AUDIT, list, enabled, table, defaults } = require('./plan')
const { fields, inspect } = require('./inspect')
const {
  identity,
  projectId,
  note,
  emptyBatch,
  entry,
  protect,
  withinLimit,
  create,
} = require('./project')
const { restoreMovements, verifyMovements } = require('./fulfillment')
const { restoreOpening } = require('./opening')
const { verifyShifts } = require('./shifts')
const LEGACY = 'volunkit-handoff-1'

function legacyEvents(events) {
  return list(events, 1000, '早期交接记录').map((value) => {
    ensure(typeof value === 'string' && value.length <= 300, 'FORMAT', '旧版交接记录有误')
    return value
  })
}
function restoreRows(raw, kind, batch, revision) {
  const enabledTable = enabled(batch.plan).includes(kind)
  const cleared = new Set(kind === 'demands' ? batch.cleared?.map((r) => r.id) : [])
  let expected = 1
  return list(raw, enabledTable ? MAX_ROWS : 0, '项目明细').map((data) => {
    const task = kind === 'demands'
    keys(
      data,
      [
        'id',
        'version',
        'source',
        'line',
        'values',
        'original',
        'excluded',
        ...(task ? ['task', 'movements'] : []),
      ],
      '明细',
    )
    while (cleared.has(expected)) expected++
    ensure(data.id === expected++ && data.version <= revision, 'FORMAT', '行号或版本不一致')
    integer(data.line, '原表行号', 0, Number.MAX_SAFE_INTEGER)
    const row = entry(batch.plan, kind, data.id, data.version, data.source, data)
    row.original = data.original === null ? null : fields(data.original, batch.plan, kind)
    row.excluded = label(data.excluded, '排除原因', 80, true)
    if (task) {
      row.task = readTask(data.task)
      restoreMovements(row, batch.plan, data.movements)
      ensure(
        !row.excluded || (!row.task.owner && row.task.stage === 'pending'),
        'TASK',
        '已排除的需求仍有活动任务',
      )
    }
    return row
  })
}
function restoreBatch(raw, id, rev) {
  keys(
    raw,
    [
      'id',
      'name',
      'plan',
      'demands',
      'volunteers',
      'hours',
      'shifts',
      'order',
      'cleared',
      'draws',
      'approvals',
    ],
    '批次',
  )
  ensure(raw.id === id, 'FORMAT', '批次编号不连续')
  const batch = emptyBatch(id, raw.name, raw.plan)
  if (raw.cleared !== undefined) {
    const rows = list(raw.demands, MAX_ROWS, '需求明细')
    const removed = list(raw.cleared, MAX_AUDIT, '清理记录')
    const used = new Set()
    let since = 2
    batch.cleared = removed.map((item) => {
      keys(item, ['id', 'version'], '清理记录')
      const id = integer(item.id, '已清理行号', 1, rows.length + removed.length)
      ensure(!used.has(id), 'FORMAT', '不能重复清理同一行')
      used.add(id)
      since = integer(item.version, '清理版本', since, rev)
      return { id, version: since }
    })
  }
  for (const kind of ['demands', 'volunteers', 'hours'])
    batch[kind] = restoreRows(raw[kind], kind, batch, rev)
  batch.shifts = verifyShifts({ ...batch, shifts: raw.shifts })
  if (raw.order !== null) {
    const n = batch.demands.length
    const ids = new Set(batch.demands.map((row) => row.id))
    const order = list(raw.order, n, '分配顺序').map((v) =>
      integer(v, '需求编号', 1, n + (batch.cleared?.length || 0)),
    )
    ensure(
      batch.plan.strategy !== 'queue' &&
        n > 0 &&
        new Set(order).size === n &&
        order.every((id) => ids.has(id)),
      'ORDER',
      '分配顺序有误',
    )
    batch.order = order
  }
  if (raw.draws !== undefined) {
    const sequence = batch.demands.map((r) => r.id)
    ensure(
      batch.plan.strategy === 'lottery' &&
        batch.order &&
        Array.isArray(raw.draws) &&
        raw.draws.length === sequence.length - 1,
      'ORDER',
      '抽签记录与分配方式不一致',
    )
    batch.draws = raw.draws.map((draw, index) => {
      const i = sequence.length - index - 1
      const j = integer(draw, '抽签序号', 0, i)
      ;[sequence[i], sequence[j]] = [sequence[j], sequence[i]]
      return j
    })
    ensure(
      sequence.every((id, i) => id === batch.order[i]),
      'ORDER',
      '抽签记录与分配顺序不一致',
    )
  }
  protect(batch, undefined, false)
  return batch
}

// Rebuild allow-listed data and derive the views again. Never import users,
// executable code, credentials, previous web links or cloud permissions.
function restore(input) {
  keys(
    input,
    [
      'format',
      'id',
      'team',
      'teamKey',
      'color',
      'title',
      'sample',
      'revision',
      'batches',
      'audit',
      'legacyEvents',
    ],
    '项目文件',
  )
  ensure(input.format === FORMAT, 'FORMAT', '请使用支持此版本的 VolunKit 项目文件')
  bool(input.sample, '样例标记')
  const revision = integer(input.revision, '项目版本', 1, MAX_AUDIT)
  const batches = list(input.batches, 50, '项目批次').map((b, i) => restoreBatch(b, i + 1, revision))
  ensure(
    batches.length && list(input.audit, MAX_AUDIT, '操作记录').length === revision,
    'FORMAT',
    '批次或操作记录不完整',
  )
  const audit = input.audit.map((r) => {
    keys(r, ['batchId', 'at', 'by', 'message'], '操作记录')
    integer(r.batchId, '操作批次', 1, batches.length)
    return note(r.batchId, { actor: r.by, now: r.at }, r.message)
  })
  batches.forEach((batch, index) => {
    verifyMovements(batch, audit)
    const approvals = input.batches[index].approvals
    if (approvals !== undefined) restoreOpening(batch, approvals, audit)
  })
  return withinLimit({
    format: FORMAT,
    id: projectId(input.id),
    ...identity(input),
    revision,
    sample: input.sample,
    batches,
    audit,
    legacyEvents: legacyEvents(input.legacyEvents),
  })
}

function valuesFor(plan, kind, cells) {
  return Object.fromEntries(
    Object.keys(table(plan, kind).fields).map((field, i) => [field, cells[i] ?? '']),
  )
}
function migrate(input, team, ctx) {
  keys(input, ['format', 'batch', 'rows', 'events'], '旧版交接')
  ensure(input.format === LEGACY, 'FORMAT', '不支持这个交接版本')
  const plan = defaults('materials')
  const project = create(
    {
      ...team,
      sample: false,
      title: '社区生活保障',
      name: label(input.batch, '原批次名', 300, true).slice(0, 120) || '既有批次',
      plan,
    },
    ctx,
  )
  const batch = project.batches[0]
  batch.demands = list(input.rows, MAX_ROWS, '原表记录').map((r, i) => {
    keys(r, ['x', 'src', 'state', 'off'], '早期明细')
    ensure(
      Array.isArray(r.x) && r.x.length === 6 && r.x.every((v) => typeof v === 'string'),
      'FORMAT',
      '请检查旧版六列明细',
    )
    integer(r.state, '旧版进度', 0, 3)
    integer(r.src, '原表行号', 0, Number.MAX_SAFE_INTEGER)
    bool(r.off, '排除标记')
    const row = entry(plan, 'demands', i + 1, 1, 'legacy', {
      values: valuesFor(plan, 'demands', r.x),
      line: r.src,
    })
    if (r.off) row.excluded = '旧版已排除'
    return row
  })
  const ready = new Set(inspect(batch).ready.map((r) => r.id))
  project.legacyEvents = legacyEvents(input.events)
  let skipped = 0
  for (const row of batch.demands) {
    const state = input.rows[row.id - 1].state
    if (!state) continue
    if (!ready.has(row.id)) {
      project.audit.push(
        note(
          1,
          ctx,
          `旧版第 ${row.id} 条原进度为${['待分拣', '已交接', '待回访', '已签收'][state]}，因排除或异常需复核`,
        ),
      )
      skipped++
      continue
    }
    row.task.stage = ['pending', 'active', 'issue', 'done'][state]
    if (state >= 2)
      row.task.delivery = { by: '旧版迁入', at: ctx.now, note: '原时间与确认人不详', confirmedBy: '' }
  }
  project.audit.push(
    note(1, ctx, `迁入旧版 ${batch.demands.length} 条，${skipped} 条历史进度保留在操作记录中`),
  )
  project.revision = project.audit.length
  return restore(project)
}
module.exports = { LEGACY, restore, migrate, valuesFor }
