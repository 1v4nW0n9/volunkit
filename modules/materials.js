// The only module that knows what a building or a door number looks like.
// Never infer either from a street, a floor or a long unstructured address.
const { resources, units } = require('./resources')
const normalize = (s) => s.normalize('NFKC').trim().toUpperCase()
function area(value) {
  const v = normalize(value).replace(/\s/g, '')
  if (/^\d{1,5}(?:号楼|幢|栋|号|楼)?$/.test(v)) {
    const n = Number.parseInt(v, 10)
    return n > 0 ? n + '号楼' : ''
  }
  if (/^[A-Z]\d{0,3}(?:幢|栋|号楼)$/.test(v)) return v.replace(/[幢栋]$/, '号楼')
  if (
    /^[\u4e00-\u9fffA-Z0-9]{1,14}(?:楼|座|栋|幢)$/.test(v) &&
    !/[层室弄路街巷号单元栋幢楼座]/.test(v.slice(0, -1).replace(/号$/, ''))
  )
    return v
  return ''
}
function demand(f, plan, errors) {
  const zone = area(f.area)
  if (!zone) errors.push('楼栋不明确，请分开填写楼栋和房号')
  const door = normalize(f.reference)
    .replace(/[－—–]/g, '-')
    .replace(/^(\d+)单元(?=\d)/, '$1-')
    .replace(/(\d)室$/, '$1')
  if (
    !/^[A-Z0-9\u4e00-\u9fff#-]{1,20}$/.test(door) ||
    /[路弄栋幢楼层街]/.test(door) ||
    !/[0-9一二三四五六七八九十]/.test(door)
  )
    errors.push('请核对单元及房号')
  return { area: zone, account: zone + '/' + door, units: units(f, errors), resource: f.resource }
}
module.exports = {
  ...resources,
  name: '实物供应',
  metric: '物资用量',
  accountLabel: '每户份数上限',
  address: true,
  area,
  demand,
  task: '配送',
  complete: '签收',
  stages: ['待分拣', '已交接', '待回访', '已签收'],
  fields: {
    code: '明细编号',
    area: '楼栋',
    reference: '房号（含单元）',
    resource: '套餐',
    quantity: '份数',
    method: '交接方式',
  },
  required: ['code', 'area', 'reference', 'resource', 'quantity'],
  reasons: ['漏发', '错发', '未领取', '联系不上'],
}
