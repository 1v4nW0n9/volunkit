const { ensure, keys, integer, oneOf, bool, parseTime } = require('../validate')
const { label, stages } = require('../service')
const forms = {
  ...require('../../modules/attendance'),
  resources: require('../../modules/resources').resources,
  materials: require('../../modules/materials'),
}
const FORMAT = 'volunkit-project-1'
const MAX_ROWS = 2000
const MAX_AUDIT = 25000
const MAX_BYTES = 16 * 1024 * 1024
const formulaMark = '〔公式、日期或错误值，请核对〕'
const normalize = (s) => s.normalize('NFKC').trim().toUpperCase()
const sameArea = (a, b) =>
  typeof a === 'string' && typeof b === 'string' && normalize(a) === normalize(b)
const openings = {
  independent: '独立登记',
  staff: '全部班次达到最低人数',
  dual: '岗位到位 → 领队确认 → 转发人启用',
}
const strategies = { queue: '按登记顺序', lottery: '截止后抽签', priority: '优先名册' }
const sources = {
  sheet: '表格导入',
  phone: '电话代录',
  paper: '纸单补录',
  desk: '现场登记',
  sample: '虚构样例',
  legacy: '旧版交接',
  self: '自主登记',
  activity: '活动转入',
}
const names = { demands: '服务需求', volunteers: '可用人员', hours: '历史工时' }
const partyFields = {
  requester: '提交人代号',
  beneficiary: '服务对象代号',
  notify: '通知对象代号',
  confirmer: '确认人代号',
}
const standard = {
  volunteers: {
    fields: { code: '成员编号', name: '成员代号', skills: '资质', from: '可用开始', until: '可用结束' },
    required: ['code', 'name'],
  },
  hours: {
    fields: {
      code: '记录编号',
      member: '成员代号',
      checkin: '签到时间',
      minutes: '核定分钟',
      reviewer: '核定人代号',
    },
    required: ['code', 'member', 'checkin', 'minutes', 'reviewer'],
  },
}
function table(plan, key) {
  oneOf(key, Object.keys(names), '数据表')
  if (key !== 'demands') return standard[key]
  const form = forms[plan.form]
  return { ...form, fields: { ...form.fields, area: plan.areaLabel, ...partyFields } }
}
function enabled(plan) {
  return ['demands', ...(plan.shifts ? ['volunteers'] : []), ...(plan.hours ? ['hours'] : [])]
}
function status(plan, stage) {
  return forms[plan.form].stages[stages.indexOf(stage)]
}
function list(input, max, title) {
  ensure(Array.isArray(input) && input.length <= max, 'LIST', title + '最多 ' + max + ' 项')
  return input
}
function catalog(values, title, clean = (s) => s) {
  const seen = new Set()
  return list(values, 200, title).map((v) => {
    keys(v, ['name', 'limit'], title)
    const name = clean(label(v.name, title))
    ensure(name && !seen.has(normalize(name)), 'LIST', title + '名称不明确或重复')
    seen.add(normalize(name))
    return { name, limit: integer(v.limit, '限额', 0, 20000000) }
  })
}
function timestamp(v) {
  return v ? parseTime(v) : null
}
function interval(from, until) {
  const start = timestamp(from),
    end = timestamp(until)
  ensure(start === null || end === null || start < end, 'WINDOW', '结束应晚于开始时间')
  return { start, end }
}
function defaults(form) {
  return {
    form,
    areaLabel: forms[form]?.fields.area || '小组',
    role: '志愿者',
    resource: '参与名额',
    shifts: true,
    hours: true,
    limit: 0,
    perAccount: 0,
    children: 0,
    areas: [],
    resources: [],
    roster: [],
    strategy: 'queue',
    from: '',
    until: '',
    notice: '',
    faq: '',
  }
}
// Snapshot plain policy data for each batch. User configurations may select
// registered modules, but cannot provide executable expressions or imports.
function policy(input) {
  keys(input, [...Object.keys(defaults()), 'opening'], '服务规则')
  const form = oneOf(input.form, Object.keys(forms), '登记方式')
  const plan = defaults(form)
  for (const [k, name] of [
    ['areaLabel', '分组称呼'],
    ['role', '岗位'],
    ['resource', '资源名称'],
  ])
    plan[k] = label(input[k], name, 18)
  for (const k of ['shifts', 'hours']) {
    bool(input[k], k)
    plan[k] = input[k]
  }
  for (const k of ['limit', 'perAccount', 'children']) plan[k] = integer(input[k], '限额', 0, 20000000)
  if (input.opening !== undefined && input.opening !== 'independent') {
    ensure(plan.shifts, 'MODULE', '人员联动需要启用排班')
    plan.opening = oneOf(input.opening, ['staff', 'dual'], '自主登记条件')
  }
  plan.areas = catalog(input.areas, '服务分组', forms[form].area)
  plan.resources = catalog(input.resources, '资源')
  ensure(forms[form].fields.resource || !plan.resources.length, 'MODULE', '此模板使用名额，无需资源清单')
  ensure(forms[form].fields.children || !plan.children, 'MODULE', '儿童名额仅适用于家庭参与')
  plan.roster = list(input.roster, MAX_ROWS, '名册').map((s) => label(s, '名册代号'))
  ensure(new Set(plan.roster.map(normalize)).size === plan.roster.length, 'DUPLICATE', '名册含重复代号')
  plan.strategy = oneOf(input.strategy, Object.keys(strategies), '分配策略')
  if (plan.strategy === 'priority') ensure(plan.roster.length, 'LIST', '请填写优先名册')
  for (const k of ['from', 'until']) plan[k] = label(input[k], '开放时间', 16, true)
  interval(plan.from, plan.until)
  if (plan.strategy !== 'queue') ensure(plan.until, 'WINDOW', '集中分配需要设置登记截止时间')
  for (const k of ['notice', 'faq']) plan[k] = label(input[k], '通知或答疑', 300, true)
  return plan
}
module.exports = {
  FORMAT,
  MAX_ROWS,
  MAX_AUDIT,
  MAX_BYTES,
  forms,
  strategies,
  openings,
  sources,
  names,
  formulaMark,
  normalize,
  sameArea,
  table,
  enabled,
  status,
  list,
  timestamp,
  interval,
  defaults,
  policy,
}
