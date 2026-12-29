const { ensure, keys } = require('../validate')
const { inWindow } = require('../service')
const { forms, table, timestamp, status } = require('./plan')
const { inspect } = require('./inspect')
const { change, batchOf } = require('./project')

function open(batch, now) {
  return !batch.order && inWindow(now, timestamp(batch.plan.from), timestamp(batch.plan.until))
}
function summary(project, batch) {
  const report = inspect(batch)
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
    issues: report.issues.length,
    waiting: report.waiting.length,
    done: report.done,
    areas: report.areas.map((a) => a.name),
  }
}
// The server owns the grant. Trust no user-supplied team, area, identity or time.
function scope(project, grant) {
  ensure(project && project.id === grant.projectId, 'ACCESS', '项目已切换，请重新领取入口')
  return batchOf(project, grant.batchId)
}
function scopedView(project, grant, now) {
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
  if (grant.role === 'intake') {
    const { code, ...fields } = table(plan, 'demands').fields
    return {
      ...head,
      open: open(batch, now),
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
  for (const row of inspect(batch).ready) {
    if (row.area !== grant.area || (row.task.owner && row.task.owner !== grant.actor)) continue
    const mine = row.task.owner === grant.actor
    const { stage } = row.task
    if (!mine && stage === 'done') continue
    rows.push({
      id: row.id,
      mine,
      stage,
      status: status(plan, stage),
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
function scopedChange(project, grant, input, ctx) {
  const batch = scope(project, grant)
  const actor = { ...ctx, actor: grant.actor }
  const batchId = batch.id
  if (grant.role === 'intake') {
    keys(input, ['type', 'values'], '自主登记')
    ensure(input.type === 'submit', 'ACCESS', '仅可自主登记')
    const fields = Object.keys(table(batch.plan, 'demands').fields).filter((k) => k !== 'code')
    keys(input.values, fields, '登记内容')
    ensure(open(batch, ctx.now), 'WINDOW', '尚未开放或已截止')
    const code = ctx.code()
    const next = change(
      project,
      { type: 'submit', kind: 'demands', batchId, values: { ...input.values, code } },
      actor,
    )
    const report = inspect(batchOf(next, batchId))
    const result = report.lines[report.lines.length - 1]
    return { project: next, result: { code, waiting: !!result.wait } }
  }
  ensure(
    grant.role === 'worker' && ['claim', 'progress'].includes(input.type),
    'ACCESS',
    '仅可认领或登记自己的任务',
  )
  keys(
    input,
    input.type === 'claim' ? ['type', 'id'] : ['type', 'id', 'stage', 'note', 'confirmedBy'],
    '任务操作',
  )
  const row = inspect(batch).ready.find((r) => r.id === input.id)
  ensure(
    row && row.area === grant.area && (input.type === 'claim' || row.task.owner === grant.actor),
    'ACCESS',
    '仅可更新本组本人认领的任务',
  )
  if (input.type === 'progress')
    ensure(['active', 'done', 'issue'].includes(input.stage), 'ACCESS', '请联系负责人更正进度')
  return { project: change(project, { ...input, batchId }, actor), result: {} }
}
module.exports = { open, summary, scopedView, scopedChange }
