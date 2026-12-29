// A service or item requested in units. No address or household is required.
const area = (value) => value.trim()
function units(f, errors) {
  const quantity = /^[1-9]\d{0,3}$/.test(f.quantity) ? Number(f.quantity) : 0
  if (!quantity) errors.push('份数应为 1 至 9999 的整数')
  if (!f.resource) errors.push('缺少资源名称')
  return quantity
}
function demand(f, plan, errors) {
  if (!f.reference) errors.push('请填写需求方代号')
  return {
    area: area(f.area) || '未分组',
    account: f.reference,
    units: units(f, errors),
    resource: f.resource,
  }
}
const resources = {
  name: '通用资源',
  area,
  demand,
  unit: '份',
  metric: '资源用量',
  accountLabel: '同一需求方份数上限',
  task: '资源交接',
  complete: '确认完成',
  stages: ['待安排', '进行中', '待跟进', '已确认'],
  fields: {
    code: '需求编号',
    reference: '需求方代号',
    area: '服务点',
    resource: '资源名称',
    quantity: '份数',
    method: '交接方式',
  },
  required: ['code', 'reference', 'resource', 'quantity'],
  reasons: ['需要补充', '未完成', '需改期', '待确认'],
}
module.exports = { resources, units }
