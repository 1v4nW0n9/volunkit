const { partySize } = require('../core/service')
const { RuleError } = require('../core/validate')
function area(s) {
  return s.trim()
}
function demand(f, plan, errors) {
  const family = plan.form === 'family'
  const adults = family && /^\d+$/.test(f.adults) ? Number(f.adults) : family ? 0 : 1
  const children = family && /^\d+$/.test(f.children) ? Number(f.children) : 0
  try {
    partySize(adults, children, family)
  } catch (error) {
    if (!(error instanceof RuleError)) throw error
    errors.push(error.message)
  }
  if (!f.reference) errors.push('请填写服务对象代号')
  return {
    area: area(f.area) || '未分组',
    account: f.reference,
    units: adults + children,
    resource: plan.resource,
    adults,
    children,
  }
}
const common = {
  name: '个人参与',
  area,
  demand,
  unit: '人',
  metric: '参与人数',
  accountLabel: '同一代号人数上限',
  task: '现场服务',
  complete: '参与确认',
  stages: ['待安排', '进行中', '待跟进', '已确认'],
  fields: { code: '登记编号', reference: '参加人代号', area: '小组' },
  required: ['code', 'reference'],
  reasons: ['未到场', '信息有误', '等待确认', '需补办'],
}
const family = {
  ...common,
  name: '家庭参与',
  fields: {
    code: '预约编号',
    reference: '家庭代号',
    adults: '成人数',
    children: '儿童数',
    area: '小组',
  },
  required: ['code', 'reference', 'adults', 'children'],
}
module.exports = { individual: common, family }
