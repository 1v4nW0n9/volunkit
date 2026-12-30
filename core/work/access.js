const { ensure, keys, object, oneOf } = require('../validate')
const { registration, requireOpen, steps } = require('./opening')
const personal = ['desk', 'planner', 'reviewer', ...steps]
const { defaults, forms, table, status, sameArea, MAX_AUDIT } = require('./plan')
const { inspect, reports } = require('./inspect')
const { change, batchOf } = require('./project')
const { operations, quantified, summaryFor } = require('./fulfillment')
const { ledger } = require('./shifts')

const roles = {
  worker: '分组执行人',
  intake: '自主登记',
  desk: '登记值班员',
  planner: '排班员',
  reviewer: '工时核定人',
  leader: '登记领队',
  publisher: '转发人',
  observer: '进度观察员',
}
const permissions = {
  worker: '可认领本组任务，查看并更新本人任务。不能改写已完成的交付。',
  intake: '共享入口每分钟最多尝试 60 次。代号由填写人自报，稀缺名额请配合名册和人工核验。',
  desk: '管理本批需求、名册匹配与任务，可查看需求明细。不能更改规则或重置已完成任务。',
  planner: '管理本批志愿者、资质、排班和签到。不能核定工时。',
  reviewer: '仅查看本批已签到的人次并核定工时，无法撤回或自行核定。',
  leader: '核对班次人手后确认，需另一位转发人启用。无法查看名单或登记明细。',
  publisher: '领队确认后启用自主登记，仍受统一时间窗约束。无法查看名单或登记明细。',
  observer: '仅查看本批汇总数字，无法查看名单、地址或提交变更。',
}
function grantScope(project, role, batchId, area) {
  oneOf(role, Object.keys(roles), '入口权限')
  const batch = batchOf(project, batchId)
  if (steps.includes(role)) ensure(batch.plan.opening === 'dual', 'MODULE', '本批未启用双人确认')
  if (role === 'worker') {
    area = summary(project, batch).areas.find((name) => sameArea(name, area))
    ensure(area, 'AREA', '请选择现有分组')
  }
  if (role === 'planner' || role === 'reviewer')
    ensure(batch.plan.shifts && (role === 'planner' || batch.plan.hours), 'MODULE', '本批未启用相应模块')
  return { role, batchId, projectId: project.id, area: role === 'worker' ? area : '' }
}

// A projection is not a restorable project. Never pass through project-wide
// history, legacy records or other batches. Keep previews on the same reducer.
function projection(p, b, role) {
  const desk = role === 'desk'
  const { id, team, teamKey, title, color, revision } = p
  const { form, role: position, areaLabel } = b.plan
  const plan = desk
    ? { ...b.plan, shifts: false, hours: false }
    : { ...defaults(form), role: position, areaLabel, hours: false }
  if (desk) delete plan.opening
  const batch = {
    id: b.id,
    name: b.name,
    plan,
    demands: desk ? b.demands : [],
    ...(desk && b.cleared ? { cleared: b.cleared } : {}),
    order: desk ? b.order : null,
    ...(desk && b.draws ? { draws: b.draws } : {}),
    volunteers: desk ? [] : b.volunteers,
    shifts: desk
      ? []
      : b.shifts.map((s) => ({
          ...s,
          slots: s.slots.map(({ person, checkedAt, attendance }) => ({
            ...(attendance ? { attendance } : {}),
            person,
            checkedAt,
            minutes: null,
            by: '',
            at: null,
          })),
        })),
    hours: [],
  }
  return { id, team, teamKey, title, color, revision, batches: [batch], audit: [], legacyEvents: [] }
}
function reviewRows(batch, attendance = false) {
  const rows = []
  for (const shift of batch.shifts)
    for (const slot of shift.slots) {
      if (!attendance && !slot.checkedAt) continue
      const { name, code } = batch.volunteers[slot.person - 1].values
      rows.push({
        shiftId: shift.id,
        role: shift.role,
        start: shift.start,
        maximum: shift.minutes,
        person: slot.person,
        name,
        code,
        checkedAt: slot.checkedAt,
        ...(slot.attendance ? { attendance: slot.attendance } : {}),
        imported: batch.volunteers[slot.person - 1].source === 'activity',
        minutes: attendance ? null : slot.minutes,
      })
    }
  return rows.sort((a, b) => Number(a.minutes !== null) - Number(b.minutes !== null))
}

function open(batch, now) {
  return registration(batch, now).open
}
function summary(project, batch, reportFor = inspect) {
  const report = reportFor(batch)
  return {
    id: batch.id,
    name: batch.name,
    team: project.team,
    title: project.title,
    revision: project.revision,
    unit: forms[batch.plan.form].unit,
    areaLabel: batch.plan.areaLabel,
    ready: report.ready.length,
    units: report.units,
    ...(report.split ? { split: report.split } : {}),
    issues: report.issues.length,
    waiting: report.waiting.length,
    done: report.done,
    areas: Array.from(
      new Set([...batch.plan.areas.map((a) => a.name), ...report.areas.map((a) => a.name)]),
    ),
  }
}
// The server owns the grant. Trust no user-supplied team, area, identity or time.
function scope(project, grant) {
  ensure(project && project.id === grant.projectId, 'ACCESS', '项目已切换，请重新领取入口')
  const batch = batchOf(project, grant.batchId)
  if (steps.includes(grant.role)) ensure(batch.plan.opening === 'dual', 'ACCESS', '双人确认已停用')
  if (grant.role === 'planner' || grant.role === 'reviewer')
    ensure(
      batch.plan.shifts && (grant.role === 'planner' || batch.plan.hours),
      'ACCESS',
      '相应模块已停用',
    )
  return batch
}
function scopedView(project, grant, now, reportFor = inspect) {
  const batch = scope(project, grant),
    plan = batch.plan
  const head = {
    role: grant.role,
    title: project.title,
    team: project.team,
    name: batch.name,
    revision: project.revision,
    batchId: batch.id,
    form: plan.form,
    areaLabel: plan.areaLabel,
    unit: forms[plan.form].unit,
  }
  if (steps.includes(grant.role))
    return {
      ...head,
      actor: grant.actor,
      opening: registration(batch, now),
      from: plan.from,
      until: plan.until,
    }
  if (grant.role === 'observer') {
    const { ready, units, issues, waiting, done, split } = summary(project, batch, reportFor)
    return {
      ...head,
      actor: grant.actor,
      totals: {
        ready,
        units,
        issues,
        waiting,
        done,
        minutes: ledger(batch).minutes,
        ...(split ? { split } : {}),
      },
    }
  }
  if (grant.role === 'reviewer') return { ...head, actor: grant.actor, rows: reviewRows(batch) }
  if (grant.role === 'desk' || grant.role === 'planner')
    return {
      ...head,
      actor: grant.actor,
      project: projection(project, batch, grant.role),
      ...(grant.role === 'desk' && plan.opening
        ? { intakeBlocked: registration(batch, now).reason }
        : {}),
    }
  if (grant.role === 'intake') {
    const { open, reason } = registration(batch, now)
    const { code: _code, ...fields } = table(plan, 'demands').fields
    return {
      ...head,
      open,
      reason,
      fields,
      required: forms[plan.form].required.filter((k) => k !== 'code'),
      from: plan.from,
      until: plan.until,
      notice: plan.notice,
      faq: plan.faq,
      strategy: plan.strategy,
      perAccount: plan.perAccount,
      areas: plan.areas.map((a) => a.name),
      resources: plan.resources.map((r) => r.name),
      limit: plan.limit,
      children: plan.children,
    }
  }
  ensure(grant.role === 'worker', 'ACCESS', '无权查看项目')
  const rows = []
  for (const row of reportFor(batch).ready) {
    if (!sameArea(row.area, grant.area) || (row.task.owner && row.task.owner !== grant.actor)) continue
    const split = row.movements ? summaryFor(row, grant.actor) : null
    if (split && !split.participant && !split.unclaimed && !split.incoming.length) continue
    const mine = row.task.owner === grant.actor || !!split?.participant
    const { stage } = row.task
    if (!mine && stage === 'done') continue
    rows.push({
      id: row.id,
      mine,
      stage,
      status: split && stage !== 'done' ? '分批交付中' : status(plan, stage),
      ...(split ? { split } : {}),
      ...(quantified(plan) ? { quantified: true } : {}),
      resource: row.resource,
      units: row.units,
      ...(mine
        ? {
            code: row.values.code,
            reference: row.values.reference,
            method: row.values.method || '',
            notify: row.parties.notify,
            confirmer: row.parties.confirmer,
            note: row.task.delivery?.note || '',
          }
        : {}),
    })
  }
  return { ...head, area: grant.area, actor: grant.actor, rows }
}
function staffChange(project, grant, input, actor, batch) {
  const batchId = batch.id
  ensure(input.batchId === batchId, 'ACCESS', '没有该批次的权限')
  const tableOp = ['import', 'add', 'edit', 'exclude', 'restore'].includes(input.type)
  if (grant.role === 'desk') {
    ensure(input.paperReason === undefined, 'ACCESS', '请由管理员核对例外补录')
    const task = ['assign', 'assignArea', 'progress'].includes(input.type)
    ensure((tableOp && input.kind === 'demands') || task, 'ACCESS', '仅可处理本批需求和任务')
    ensure(!input.correct, 'ACCESS', '请联系管理员更正已分配或完成的任务')
    if (input.type === 'exclude')
      ensure(!batch.demands.find((row) => row.id === input.id)?.task.owner, 'ACCESS', '请先解除指派')
  } else if (grant.role === 'planner') {
    ensure(
      (tableOp && input.kind === 'volunteers') ||
        [
          'addShift',
          'editShift',
          'assignShift',
          'removeShift',
          'schedule',
          'checkin',
          'backfill',
        ].includes(input.type),
      'ACCESS',
      '仅可排班和登记签到',
    )
  } else {
    ensure(input.type === 'approve', 'ACCESS', '仅可核定工时')
    keys(input, ['batchId', 'type', 'shiftId', 'person', 'minutes'], '工时核定')
  }
  return { project: change(project, input, actor), result: {} }
}
function submit(project, input, actor, batch) {
  const batchId = batch.id
  ensure(input.type === 'submit', 'ACCESS', '仅可自主登记')
  keys(input, ['type', 'values'], '自主登记')
  ensure(project.revision < MAX_AUDIT - 200, 'INTAKE_LIMIT', '已预留收尾操作，请联系负责人')
  const fields = Object.keys(table(batch.plan, 'demands').fields).filter((k) => k !== 'code')
  keys(input.values, fields, '登记内容')
  requireOpen(batch, actor.now)
  const code = actor.code()
  const next = change(
    project,
    { type: 'submit', kind: 'demands', batchId, values: { ...input.values, code } },
    actor,
  )
  const report = actor.reportFor(batchOf(next, batchId))
  const result = report.lines[report.lines.length - 1]
  return { project: next, result: { code, waiting: !!result.wait } }
}
function scopedChange(project, grant, input, ctx) {
  object(input, '操作内容')
  const batch = scope(project, grant)
  const actor = { ...ctx, actor: grant.actor, reportFor: ctx.reportFor || reports() }
  const batchId = batch.id
  if (steps.includes(grant.role)) {
    ensure(
      input.type === 'confirmOpening' && input.batchId === batchId && input.step === grant.role,
      'ACCESS',
      '仅可确认本人负责的开放步骤',
    )
    return { project: change(project, input, actor), result: {} }
  }
  if (['desk', 'planner', 'reviewer'].includes(grant.role))
    return staffChange(project, grant, input, actor, batch)
  if (grant.role === 'intake') return submit(project, input, actor, batch)
  ensure(
    grant.role === 'worker' && ['claim', 'progress', ...operations].includes(input.type),
    'ACCESS',
    '仅可认领或登记自己的任务',
  )
  const row = actor.reportFor(batch).ready.find((r) => r.id === input.id)
  if (operations.includes(input.type)) {
    keys(
      input,
      [
        'type',
        'id',
        'quantity',
        ...(input.type === 'ship' ? ['to'] : input.type === 'receive' ? ['shipment'] : []),
      ],
      '个人分批操作',
    )
    ensure(
      row && sameArea(row.area, grant.area) && (!row.task.owner || row.task.owner === grant.actor),
      'ACCESS',
      '仅可办理本组可认领的需求',
    )
    if (input.type === 'receive')
      ensure(
        row.movements?.some(
          (m) => m.type === 'ship' && m.revision === input.shipment && m.to === grant.actor,
        ),
        'ACCESS',
        '仅指定接收人可以确认这批交接',
      )
    return { project: change(project, { ...input, batchId }, actor), result: {} }
  }
  keys(
    input,
    input.type === 'claim' ? ['type', 'id'] : ['type', 'id', 'stage', 'note', 'confirmedBy', 'received'],
    '任务操作',
  )
  ensure(
    row && sameArea(row.area, grant.area) && (input.type === 'claim' || row.task.owner === grant.actor),
    'ACCESS',
    '仅可更新本组本人认领的任务',
  )
  if (input.type === 'progress')
    ensure(['active', 'done', 'issue'].includes(input.stage), 'ACCESS', '请联系负责人更正进度')
  return { project: change(project, { ...input, batchId }, actor), result: {} }
}
module.exports = {
  personal,
  open,
  summary,
  roles,
  permissions,
  grantScope,
  reviewRows,
  scopedView,
  scopedChange,
}
