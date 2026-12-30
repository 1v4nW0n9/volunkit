const { ensure, keys, copy, integer, oneOf, identifier } = require('../validate')
const { operations, quantified, move, recordResult } = require('./fulfillment')
const { label, newTask } = require('../service')
const {
  sameArea,
  FORMAT,
  MAX_ROWS,
  MAX_AUDIT,
  MAX_BYTES,
  enabled,
  table,
  status,
  names,
  sources,
  list,
  timestamp,
  policy,
} = require('./plan')
const { registration, requireOpen, confirmOpening, resetOpening } = require('./opening')
const { compareImport } = require('./import')
const { fields, inspect } = require('./inspect')
const { schedule, verifyShifts } = require('./shifts')

function identity(input) {
  identifier(input.teamKey, '团队标识')
  ensure(
    typeof input.color === 'string' && /^#[a-fA-F0-9]{6}$/.test(input.color),
    'COLOR',
    '请检查主题色',
  )
  return {
    teamKey: input.teamKey,
    team: label(input.team, '团队名称', 32),
    title: label(input.title, '项目名称', 48),
    color: input.color,
  }
}
function projectId(id) {
  ensure(typeof id === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(id), 'IDENTITY', '项目标识无效')
  return id
}
function note(batchId, ctx, message) {
  return {
    batchId,
    at: integer(ctx.now, '操作时间', 1, 8640000000000000),
    by: label(ctx.actor, '经手人代号', 48),
    message: label(message, '操作摘要', 260),
  }
}
function emptyBatch(id, name, plan) {
  return {
    id: integer(id, '批次号', 1, 50),
    name: label(name, '批次名称', 120),
    plan: policy(plan),
    demands: [],
    volunteers: [],
    hours: [],
    shifts: [],
    order: null,
  }
}
function create(input, ctx) {
  const batch = emptyBatch(1, input.name, input.plan)
  return {
    format: FORMAT,
    id: projectId(input.id),
    ...identity(input),
    revision: 1,
    sample: input.sample === true,
    batches: [batch],
    audit: [note(1, ctx, '建立项目与首个批次')],
    legacyEvents: [],
  }
}
function batchOf(project, id) {
  const batch = project.batches.find((b) => b.id === id)
  ensure(batch, 'BATCH', '请选择有效批次')
  return batch
}
function entry(plan, kind, id, revision, origin, row) {
  return {
    id: integer(id, '行号', 1, kind === 'demands' ? MAX_ROWS + MAX_AUDIT : MAX_ROWS),
    version: integer(revision, '行版本', 1, MAX_AUDIT),
    source: oneOf(origin, Object.keys(sources), '来源'),
    line: integer(row.line ?? 0, '原表行号', 0, Number.MAX_SAFE_INTEGER),
    values: fields(row.values, plan, kind),
    original: null,
    excluded: '',
    ...(kind === 'demands' ? { task: newTask() } : {}),
  }
}
function intake(batch, kind, cmd, revision, ctx) {
  ensure(kind !== 'demands' || !batch.order, 'CLOSED', '本批已统一分配，不能新增需求')
  let rows, origin
  if (cmd.type === 'import') {
    rows = list(cmd.rows, MAX_ROWS, '导入行')
    origin = 'sheet'
  } else {
    origin = cmd.type === 'submit' ? 'self' : oneOf(cmd.source, ['desk', 'phone', 'paper'], '登记方式')
    ensure(origin !== 'phone' || cmd.confirmed === true, 'CONSENT', '请回读登记内容并确认获得代办授权')
    rows = [{ values: cmd.values }]
  }
  let exception = ''
  if (kind === 'demands' && batch.plan.opening && origin !== 'self') {
    const gate = registration(batch, ctx.now)
    if (!gate.open) {
      ensure(
        ['paper', 'sheet'].includes(origin) && cmd.paperReason !== undefined,
        'WINDOW',
        gate.reason + '。仅管理员可核实补录已有纸单或表格',
      )
      exception = ' · ' + gate.reason + '期间补录 · ' + label(cmd.paperReason, '原登记依据', 80)
    }
  }
  const b = batch[kind],
    first = b.length + 1 + (kind === 'demands' ? batch.cleared?.length || 0 : 0)
  ensure(
    rows.length && b.length + rows.length <= MAX_ROWS,
    'ROWS',
    '每张表含已排除记录最多 2000 行，请拆分批次',
  )
  for (const [index, row] of rows.entries()) {
    keys(row, ['values', 'line'], '登记行')
    b.push(entry(batch.plan, kind, first + index, revision, origin, row))
  }
  if (origin === 'self') {
    ensure(kind === 'demands', 'ACCESS', '仅可登记需求')
    requireOpen(batch, ctx.now)
  }
  return `${names[kind]} · ${sources[origin]} ${rows.length} 条，从第 ${first} 条起${origin === 'phone' ? '，已回读确认' : ''}${exception}`
}
function purge(batch, cmd, revision) {
  keys(cmd, ['type', 'batchId', 'ids'], '清理自主登记')
  ensure(!batch.order, 'CLOSED', '分配顺序已固定，请保留记录')
  const ids = new Set(list(cmd.ids, MAX_ROWS, '清理记录'))
  const targets = batch.demands.filter((row) => ids.has(row.id))
  ensure(
    ids.size > 0 &&
      targets.length === ids.size &&
      targets.every((row) => row.source === 'self' && !row.task.owner && row.task.stage === 'pending'),
    'PURGE',
    '仅可清理尚未分工、未办理的自主登记',
  )
  // Keep the original numbering. No identifiers, addresses or content from
  // the removed rows are needed to verify continuity on the receiving side.
  batch.cleared ??= []
  for (const row of targets) batch.cleared.push({ id: row.id, version: revision })
  batch.demands = batch.demands.filter((row) => !ids.has(row.id))
  return '清理未分工的自主登记 ' + targets.length + ' 条，原行号不再使用'
}
function edit(batch, kind, cmd, revision) {
  const row = batch[kind].find((r) => r.id === cmd.id)
  ensure(row, 'ROW', '未找到这条记录')
  ensure(!row.movements, 'HANDOVER', '分批记录需保留完整凭据，不能更正或排除原需求')
  const prefix = `${names[kind]}第 ${row.id} 条 · `
  row.version = revision
  if (cmd.type === 'restore') {
    ensure(row.excluded, 'ROW', '记录未排除')
    ensure(kind !== 'demands' || !batch.order, 'CLOSED', '分配后不可恢复需求，以免改变已确定的名额')
    row.excluded = ''
    return prefix + '恢复并重新校验'
  }
  ensure(!row.excluded, 'ROW', '请先恢复已排除的记录')
  if (kind === 'volunteers')
    ensure(
      !batch.shifts.some((s) => s.slots.some((p) => p.person === row.id)),
      'SHIFT',
      '此成员已有排班，不能直接改写或排除',
    )
  if (cmd.type === 'exclude') {
    ensure(!row.task || row.task.stage === 'pending', 'RESULT', '请先将任务更正为待处理')
    row.excluded = label(cmd.reason, '排除原因', 80)
    if (row.task) row.task = newTask()
    return prefix + '排除 · ' + row.excluded
  }
  ensure(kind !== 'demands' || !batch.order, 'CLOSED', '已分配的批次不能改写需求，可以排除无效记录')
  const values = fields(cmd.values, batch.plan, kind)
  const changed = Object.keys(values).filter((k) => values[k] !== row.values[k])
  ensure(changed.length, 'NO_CHANGE', '记录没有变化')
  let reset = ''
  if (row.task && (row.task.stage !== 'pending' || row.task.owner)) {
    ensure(cmd.correct === true, 'CORRECTION', '更正将重置任务与交付结果，请先确认')
    reset = '，重置任务，原进度为' + status(batch.plan, row.task.stage)
    row.task = newTask()
  }
  row.original ??= row.values
  row.values = values
  return prefix + '更正' + changed.map((k) => table(batch.plan, kind).fields[k]).join('、') + reset
}

function allocate(batch, ctx) {
  ensure(batch.plan.strategy !== 'queue' && !batch.order, 'ORDER', '本批无需重复分配')
  ensure(ctx.now >= timestamp(batch.plan.until), 'WINDOW', '请在登记截止后统一分配')
  const report = inspect(batch)
  ensure(
    !report.issues.length && report.waiting.length,
    'REVIEW',
    '请先核对异常，并确保有等待分配的明细',
  )
  const rows = report.lines.slice()
  if (batch.plan.strategy === 'priority')
    rows.sort((a, b) => Number(!!b.priority) - Number(!!a.priority) || a.id - b.id)
  else {
    batch.draws = []
    for (let i = rows.length - 1; i > 0; i--) {
      const j = integer(ctx.pick(i + 1), '抽签序号', 0, i)
      batch.draws.push(j)
      const temp = rows[i]
      rows[i] = rows[j]
      rows[j] = temp
    }
  }
  batch.order = rows.map((r) => r.id)
  return (batch.plan.strategy === 'priority' ? '按优先名册分配' : '完成一次抽签') + '，固定本批顺序'
}

function work(batch, cmd, revision, ctx, report) {
  const handover = cmd.type === 'handover'
  const area = cmd.type === 'assignArea' || handover
  const targets = report.ready.filter((r) =>
    area
      ? !r.movements &&
        sameArea(r.area, cmd.area) &&
        r.task.stage !== 'done' &&
        (!handover || r.task.owner === cmd.from)
      : r.id === cmd.id,
  )
  ensure(targets.length, 'TASK', '请先核对记录并确保有可用任务')
  const records = new Map(batch.demands.map((row) => [row.id, row]))
  let message
  for (const item of targets) {
    const row = records.get(item.id),
      task = row.task
    if (operations.includes(cmd.type)) {
      ensure(quantified(batch.plan), 'MODULE', '仅物资或资源需求支持分批办理')
      message = move(row, cmd, revision, ctx, item.units)
      continue
    }
    ensure(!row.movements, 'HANDOVER', '分批需求请按发出记录登记实收')
    if (cmd.type === 'progress') {
      row.task = recordResult(batch.plan, item, cmd, ctx)
      const delivery = row.task.delivery
      message = `需求 ${item.id} · ${status(batch.plan, task.stage)} → ${status(batch.plan, cmd.stage)}${delivery?.received ? ' · 实收 ' + delivery.received : ''}${delivery?.note ? ' · ' + delivery.note.replace(/\n/g, ' ') : ''}`
    } else {
      ensure(task.stage !== 'done', 'TASK', '已完成的任务不能再指派')
      if (cmd.type === 'claim') ensure(!task.owner, 'TASK', '任务已被认领')
      task.owner =
        cmd.type === 'claim' ? label(ctx.actor, '负责人') : label(cmd.owner, '负责人代号', 48, true)
      message =
        (handover ? '交班 · ' + (cmd.from || '待认领') + ' · ' : '') +
        (area ? item.area + ' 共 ' + targets.length + ' 条任务' : '需求 ' + item.id) +
        (task.owner ? ' 分配给 ' + task.owner : ' 解除指派')
    }
    row.version = revision
  }
  return message
}
function protect(batch, report = inspect(batch), checkShifts = true) {
  if (checkShifts) verifyShifts(batch)
  const lost = [...report.issues, ...report.waiting].find(
    (row) => row.task.owner || row.task.stage !== 'pending',
  )
  ensure(!lost, 'IN_PROGRESS', `需求 ${lost?.id} 已经分配或交付，请检查重复编号与额度，先核实原任务`)
}

// One reducer for file, web and WeChat. Adapters authenticate the caller and
// provide the clock and random draws. No command may set its own revision.
function change(project, cmd, ctx) {
  let skipped = ''
  if (cmd.type === 'import') {
    const diff = compareImport(batchOf(project, cmd.batchId), cmd.kind, cmd.rows)
    const counts = {
      added: diff.additions.length,
      unchanged: diff.unchanged,
      conflicts: diff.conflicts.length,
    }
    if (ctx.imported) ctx.imported(counts)
    if (!counts.added) return project
    cmd = { ...cmd, rows: diff.additions }
    if (counts.unchanged || counts.conflicts)
      skipped = ` · 跳过相同 ${counts.unchanged} 条、冲突 ${counts.conflicts} 条`
  }
  ensure(project.revision < MAX_AUDIT, 'AUDIT', '操作记录已满，请归档后新建项目')
  const revision = project.revision + 1
  const next = { ...project, revision, batches: project.batches.slice() }
  let batch, message
  if (cmd.type === 'batch') {
    batch = emptyBatch(next.batches.length + 1, cmd.name, cmd.plan)
    next.batches.push(batch)
    message = '新增批次 ' + batch.id
  } else {
    const previous = batchOf(project, cmd.batchId)
    const reportFor = ctx.reportFor || inspect
    const task = ['assignArea', 'assign', 'claim', 'progress', 'handover', ...operations].includes(
      cmd.type,
    )
    // Task updates touch assignment/receipt and version only. The original
    // validated roster, shift arrays and immutable demand fields stay shared.
    batch = task
      ? { ...previous, demands: previous.demands.map((r) => ({ ...r, task: { ...r.task } })) }
      : copy(previous)
    // Local previews of scoped views may contain just batch 2 or 3.
    next.batches[next.batches.indexOf(previous)] = batch
    if (cmd.type === 'configure') {
      const plan = policy(cmd.plan)
      ensure(plan.form === batch.plan.form && !batch.order, 'POLICY', '登记方式变更或分配后请另开批次')
      ensure(
        !(batch.volunteers.length || batch.shifts.length) || plan.shifts,
        'MODULE',
        '已有人员或班次，不能关闭排班',
      )
      ensure(
        (!batch.hours.length && !batch.shifts.some((s) => s.slots.some((p) => p.minutes !== null))) ||
          plan.hours,
        'MODULE',
        '已有核定记录，不能关闭工时',
      )
      batch.plan = plan
      batch.name = label(cmd.name, '批次名称', 120)
      message = '调整批次和服务规则'
    } else if (cmd.type === 'brand') {
      const brand = identity(cmd)
      ensure(brand.teamKey === project.teamKey, 'TEAM', '项目所属团队不能在此更改')
      Object.assign(next, brand)
      message = '更新团队显示名称、项目名称或主题色'
    } else if (cmd.type === 'purge') message = purge(batch, cmd, revision)
    else if (['import', 'add', 'submit', 'edit', 'exclude', 'restore'].includes(cmd.type)) {
      const kind = oneOf(cmd.kind, enabled(batch.plan), '数据表')
      message = ['import', 'add', 'submit'].includes(cmd.type)
        ? intake(batch, kind, cmd, revision, ctx)
        : edit(batch, kind, cmd, revision)
    } else if (cmd.type === 'allocate') message = allocate(batch, ctx)
    else if (cmd.type === 'confirmOpening') message = confirmOpening(batch, cmd, ctx, revision)
    else if (task) message = work(batch, cmd, revision, ctx, reportFor(previous))
    else message = schedule(batch, cmd, ctx)
    if (cmd.type === 'configure' || cmd.type === 'allocate') {
      // Reallocation or a change to the terms invalidates all older task views.
      for (const row of batch.demands) row.version = revision
    }
    message += skipped + resetOpening(batch, cmd)
    const report = reportFor(batch)
    if (cmd.type === 'submit') {
      const result = report.lines[report.lines.length - 1]
      ensure(!result.errors.length, 'REVIEW', result.errors.join('、'))
    }
    const editingDemands =
      cmd.kind === 'demands' &&
      ['import', 'add', 'submit', 'edit', 'exclude', 'restore'].includes(cmd.type)
    protect(batch, report, !task && !editingDemands)
    if (cmd.kind === 'demands' && ['edit', 'restore'].includes(cmd.type)) {
      const waiting = new Set(report.waiting.map((r) => r.id))
      const moved = waiting.size
        ? reportFor(previous).ready.filter((r) => r.source === 'self' && waiting.has(r.id))
        : []
      if (moved.length) {
        ensure(
          cmd.confirmDisplacement === true,
          'DISPLACES',
          `本次修改会使 ${moved.length} 条已登记的自主申请进入候补，请先核对并通知申请人。`,
        )
        message += ' · 已确认 ' + moved.length + ' 条自主登记转候补'
      }
    }
  }
  next.audit = [...project.audit, note(batch.id, ctx, message)]
  return withinLimit(next, ctx.encoded)
}
function withinLimit(project, encoded) {
  const json = JSON.stringify(project)
  // Mini Program JS does not always have TextEncoder. Its tighter store has
  // a separate exact server-side byte count before commit.
  const bytes = typeof TextEncoder === 'function' ? new TextEncoder().encode(json).length : json.length
  ensure(bytes <= MAX_BYTES, 'SIZE', '项目接近 16 MB，请归档后另开项目')
  if (encoded) encoded(project, json)
  return project
}
module.exports = {
  identity,
  projectId,
  note,
  batchOf,
  emptyBatch,
  entry,
  protect,
  withinLimit,
  create,
  change,
}
