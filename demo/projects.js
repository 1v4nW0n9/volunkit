const { localTime } = require('../core/validate')
const { defaults, policy } = require('../core/work/plan')
const { create, entry, note } = require('../core/work/project')
const { restore, valuesFor } = require('../core/work/portable')

function preset(scene) {
  return policy({ ...defaults(scene.plan.form), ...scene.plan })
}

function example(scene, team, id, ctx) {
  const plan = preset(scene)
  const project = create(
    {
      id,
      teamKey: team.key,
      team: team.brand.team,
      color: team.theme.primary,
      title: scene.title,
      name: scene.batch,
      plan,
      sample: true,
    },
    ctx,
  )
  const batch = project.batches[0]
  batch.demands = scene.rows.map((cells, i) =>
    entry(plan, 'demands', i + 1, 1, 'sample', {
      values: valuesFor(plan, 'demands', cells),
      line: i + 2,
    }),
  )
  const earlier = localTime(ctx.now - 4 * 3600000)
  const later = localTime(ctx.now + 2 * 3600000)
  const names = ['江雨', '向南', '夏天', '林溪']
  batch.volunteers = names.map((name, i) =>
    entry(plan, 'volunteers', i + 1, 1, 'sample', {
      values: {
        code: 'M0' + (i + 1),
        name,
        skills: i === 2 ? '' : '基础培训',
        from: earlier,
        until: later,
      },
    }),
  )
  batch.shifts = [
    {
      id: 1,
      role: plan.role,
      area: '',
      start: earlier,
      minutes: 120,
      requires: '基础培训',
      minimum: 2,
      maximum: 4,
      slots: [
        {
          person: 1,
          checkedAt: ctx.now - 4 * 3600000,
          minutes: plan.hours ? 105 : null,
          by: plan.hours ? '示例值班员' : '',
          at: plan.hours ? ctx.now : null,
        },
      ],
    },
  ]
  batch.demands[0].task = {
    owner: '江雨',
    stage: 'done',
    delivery: { by: '江雨', at: ctx.now, confirmedBy: '', note: '已当面确认' },
  }
  batch.demands[1].task = { owner: '向南', stage: 'active', delivery: null }
  if (batch.demands.length > 4)
    batch.demands[3].task = {
      owner: '向南',
      stage: 'issue',
      delivery: { by: '向南', at: ctx.now, confirmedBy: '', note: '联系不上' },
    }
  project.audit[0] = note(1, ctx, '载入虚构样例，可在不影响正式项目的情况下试用')
  return restore(project)
}
module.exports = { example, preset }
