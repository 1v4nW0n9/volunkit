// Only synthetic rows. Shared by the cutover suite and the isolated cloud test.
const { NOW, defaults } = require('./fixture')
const { create, change } = require('../core/work/project')
const { defaults: plan } = require('../core/work/plan')
const config = defaults()
const ctx = { now: NOW, actor: '登记甲' }
const sample = (count = 4) => {
  let p = create(
    {
      id: 'cutover_demo',
      title: '守护河流',
      name: '自然课堂',
      color: '#116654',
      team: '独立小队',
      teamKey: config.team.key,
      plan: plan('family'),
    },
    ctx,
  )
  const rows = Array.from({ length: count }, (_, i) => ({
    line: i + 2,
    values: {
      code: 'F' + (i + 1),
      area: '北组',
      reference: '林间家庭' + (i + 1),
      adults: '1',
      children: '2',
      requester: '代办' + (i + 1) + '甲'.repeat(35),
      beneficiary: '家长' + (i + 1) + '乙'.repeat(35),
      notify: '陪同' + (i + 1) + '丙'.repeat(35),
      confirmer: '接送' + (i + 1) + '丁'.repeat(35),
    },
  }))
  p = change(p, { type: 'import', batchId: 1, kind: 'demands', rows }, ctx)
  for (const entry of [
    {
      type: 'add',
      source: 'paper',
      kind: 'volunteers',
      values: { code: 'M001', name: '阿希', skills: '基础培训' },
    },
    {
      type: 'addShift',
      shift: {
        role: '讲解',
        area: '北组',
        requires: '基础培训',
        start: '2027-04-06 09:00',
        minutes: 120,
        minimum: 1,
        maximum: 1,
      },
    },
    { type: 'schedule' },
  ])
    p = change(p, { ...entry, batchId: 1 }, ctx)
  return p
}
module.exports = { sample }
