const { ensure, keys, oneOf, bool, parseTime } = require('../validate')
const { defaults, policy, strategies } = require('./plan')

// The shared format has no free-text fields. Even descriptions, team names,
// custom catalog labels and attachment packages can contain identifying data.
const FORMAT = 'volunkit-method-1'
const parameters = ['form', 'shifts', 'hours', 'limit', 'perAccount', 'children', 'opening']
function method(plan) {
  const settings = {}
  for (const key of parameters) if (plan[key] !== undefined) settings[key] = plan[key]
  return { format: FORMAT, settings, strategy: plan.strategy, restricted: !!plan.roster.length }
}
function readMethod(file) {
  keys(file, ['format', 'settings', 'strategy', 'restricted'], '协作模板')
  ensure(file.format === FORMAT, 'FORMAT', '请选择协作模板文件')
  keys(file.settings, parameters, '模板参数')
  ensure(
    parameters.every((k) => k === 'opening' || Object.prototype.hasOwnProperty.call(file.settings, k)),
    'FORMAT',
    '协作模板缺少必要参数',
  )
  const strategy = oneOf(file.strategy, Object.keys(strategies), '分配策略')
  bool(file.restricted, '使用名册')
  ensure(strategy !== 'priority' || file.restricted, 'LIST', '优先分配须启用名册')
  const plan = policy({ ...defaults(file.settings.form), ...file.settings })
  return { plan, strategy, restricted: file.restricted }
}
// An unbound method is not a project. No placeholder cutoff, team or
// historic roster can accidentally reach the operational registration form.
function freshPlan(seed, values, now) {
  keys(values, ['from', 'until', 'roster'], '新批次设置')
  const { from = '', until = '', roster = [] } = values
  const plan = policy({ ...seed.plan, from, until, roster, strategy: seed.strategy })
  if (until) ensure(parseTime(until) > now, 'WINDOW', '请重新指定未来的登记截止时间')
  if (seed.restricted) ensure(plan.roster.length, 'LIST', '请填写接收团队自己的名册')
  return plan
}
module.exports = { FORMAT, method, readMethod, freshPlan }
