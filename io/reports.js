const { localTime } = require('../core/validate')
const { table, names, enabled, forms, status, sources, strategies } = require('../core/work/plan')
const { inspect } = require('../core/work/inspect')
const { actions, quantified } = require('../core/work/fulfillment')
const { ledger } = require('../core/work/shifts')
const { writeExcel } = require('./excel')

function template(plan, kind) {
  const spec = table(plan, kind)
  return writeExcel([
    { name: names[kind], rows: [Object.values(spec.fields)] },
    {
      name: '填写说明',
      rows: [
        ['字段', '说明'],
        ...Object.entries(spec.fields).map(([k, name]) => [
          name,
          (spec.required.includes(k) ? '必填' : '选填') +
            (['from', 'until', 'checkin'].includes(k)
              ? ' · 文本格式 2027-01-08 09:00'
              : k === 'code'
                ? ' · 唯一编号，请使用文本格式'
                : ''),
        ]),
      ],
    },
  ])
}
function tableRows(batch, kind, rows) {
  const columns = table(batch.plan, kind).fields
  return [
    [...Object.values(columns), '来源', '原表行号', '核对说明'],
    ...rows.map((r) => [
      ...Object.keys(columns).map((key) => r.values[key]),
      sources[r.source],
      r.line || '',
      r.excluded || r.errors.join('、') || r.wait || '通过',
    ]),
  ]
}
function sheets(project, batch) {
  const { plan } = batch
  const report = inspect(batch)
  const form = forms[plan.form]
  const totals = {
    name: '资源汇总',
    rows: [
      ['资源', '有效记录', form.unit + '数'],
      ...report.resources.map((r) => [r.name, r.lines, r.units]),
    ],
  }
  if (form.fields.children) totals.rows.push(['其中儿童', report.ready.length, report.children])
  const areas = {
    name: '分组安排',
    rows: [
      [plan.areaLabel, '资源', '有效记录', form.unit + '数'],
      ...report.areas.flatMap((a) => a.resources.map((r) => [a.name, r.name, r.lines, r.units])),
    ],
  }
  const tasks = {
    name: '任务与交付',
    rows: [
      [
        '编号',
        plan.areaLabel,
        form.fields.reference,
        '资源',
        '数量',
        '经手岗',
        '状态',
        '回执说明',
        '处理人',
        '确认人',
        '记录时间',
        ...(quantified(plan) ? ['已承诺', '待认领', '认领待发', '在途', '已收', '尚未实收'] : []),
      ],
      ...report.ready.map((row) => {
        const d = row.task.delivery
        return [
          row.values.code,
          row.area,
          row.values.reference,
          row.resource,
          row.units,
          row.task.owner,
          row.split && row.task.stage !== 'done' ? '分批交付中' : status(plan, row.task.stage),
          d?.note || '',
          d?.by || '',
          d?.confirmedBy || '',
          d ? localTime(d.at) : '',
          ...(quantified(plan)
            ? row.split
              ? [
                  row.split.pledged,
                  row.split.unclaimed,
                  row.split.unshipped,
                  row.split.inTransit,
                  row.split.received,
                  row.split.unreceived,
                ]
              : [
                  '',
                  '',
                  '',
                  '',
                  d?.received ?? (row.task.stage === 'done' ? '历史整单未核量' : 0),
                  row.task.stage === 'done' ? (d?.received ? 0 : '') : row.units,
                ]
            : []),
        ]
      }),
    ],
  }
  const result = [totals, areas, tasks]
  if (report.ready.some((r) => r.movements))
    result.push({
      name: '分批交接',
      rows: [
        [
          '需求编号',
          '操作版本',
          '操作',
          '承诺方',
          '接收方',
          '本次数量',
          '关联发出版本',
          '经手人',
          '登记时间',
        ],
        ...report.ready.flatMap((r) =>
          (r.movements || []).map((e) => [
            r.values.code,
            e.revision,
            actions[e.type],
            e.from,
            e.to,
            e.quantity,
            e.shipment || '',
            e.by,
            localTime(e.at),
          ]),
        ),
      ],
    })
  for (const kind of enabled(plan))
    result.push({ name: names[kind], rows: tableRows(batch, kind, inspect(batch, kind).lines) })
  if (plan.shifts)
    result.push({
      name: '排班与签到',
      rows: [
        [
          '岗位',
          '分组',
          '班次开始',
          '计划分钟',
          '成员编号',
          '成员代号',
          '签到时间',
          '核定分钟',
          '登记方式',
          '录入时间',
          '登记人',
          '补录原因',
        ],
        ...batch.shifts.flatMap((s) =>
          (s.slots.length ? s.slots : [null]).map((p) => {
            const person = p && batch.volunteers[p.person - 1].values
            return [
              s.role,
              s.area,
              s.start,
              s.minutes,
              person?.code || '',
              person?.name || '待安排',
              p?.checkedAt ? localTime(p.checkedAt) : '',
              p?.minutes || '',
              p?.attendance
                ? p.attendance.method === 'paper'
                  ? '补录'
                  : '现场'
                : p?.checkedAt
                  ? '历史记录'
                  : '',
              p?.attendance ? localTime(p.attendance.recordedAt) : '',
              p?.attendance?.by || '',
              p?.attendance?.reason || '',
            ]
          }),
        ),
      ],
    })
  if (plan.hours) {
    const records = ledger(batch)
    result.push({
      name: '工时汇总',
      rows: [
        ['成员代号或编号', '已核定人次', '合计分钟'],
        ...records.persons.map((r) => [r.name, r.count, r.minutes]),
      ],
    })
    result.push({
      name: '工时明细',
      rows: [
        ['记录编号', '成员代号或编号', '签到时间', '核定分钟', '核定人', '来源'],
        ...records.rows.map((r) => [r.code, r.member, localTime(r.checkin), r.minutes, r.by, r.source]),
      ],
    })
  }
  result.push({
    name: '批次操作',
    rows: [
      ['项目版本', '时间', '经手人', '操作'],
      ...project.audit.flatMap((r, i) =>
        r.batchId === batch.id ? [[i + 1, localTime(r.at), r.by, r.message]] : [],
      ),
    ],
  })
  return result
}
function announcement(project, batch, type) {
  const { plan } = batch
  const form = forms[plan.form]
  const parts = ['【' + project.team + '】' + batch.name]
  if (type === 'recruit') {
    const need = batch.shifts.filter((s) => s.slots.length < s.minimum)
    parts.push(
      ...(need.length
        ? need.map(
            (s) =>
              `${s.start} · ${s.area || '全组'} · ${s.role} 还需 ${s.minimum - s.slots.length} 人${s.requires ? '（' + s.requires + '）' : ''}`,
          )
        : ['需要 ' + plan.role + '，请联系值班负责人确认可用时间。']),
    )
  } else {
    if (plan.from || plan.until)
      parts.push(`登记时间 ${plan.from || '即日起'} 至 ${plan.until || '另行通知'}（北京时间）`)
    parts.push(
      '分配方式 · ' +
        strategies[plan.strategy] +
        (plan.perAccount ? '，每户或每位上限 ' + plan.perAccount + ' ' + form.unit : ''),
    )
    if (plan.limit) parts.push('总量上限 ' + plan.limit + ' ' + form.unit)
    if (plan.children) parts.push('儿童名额 ' + plan.children + ' 人')
    if (plan.resources.length)
      parts.push(
        '可选资源 · ' +
          plan.resources.map((r) => r.name + (r.limit ? '（' + r.limit + ' 份）' : '')).join('、'),
      )
    if (plan.roster.length)
      parts.push(plan.strategy === 'priority' ? '按预先核对的名册优先分配。' : '限预先核对的服务名册。')
    parts.push(
      plan.notice,
      plan.faq ? '常见问题 · ' + plan.faq : '',
      '如需代办或调整，请联系值班人员，避免在群内发送个人信息。',
    )
  }
  return parts.filter(Boolean).join('\n')
}
module.exports = { template, tableRows, sheets, announcement }
