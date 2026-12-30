// Rehearsal stays in memory. It deliberately uses the same projections, grant
// checks and reducer as a deployment, and is only offered on sample data.
const { html, dialog, button, site } = require('../base')
const { form, select } = require('./parts')
const { ensure } = require('../../core/validate')
const { batchOf } = require('../../core/work/project')
const { inspect } = require('../../core/work/inspect')
const { roles, permissions, grantScope, scopedView, scopedChange } = require('../../core/work/access')
const actors = {
  worker: '向南',
  intake: '登记入口',
  desk: '值班甲',
  planner: '排班乙',
  reviewer: '审核丙',
  observer: '观察丁',
  leader: '领队戊',
  publisher: '转发己',
}
function controls() {
  return html`${button('rehearse', '切换角色', 'soft', 'switch')}${button('endRole', '返回管理员', 'link', 'back')}`
}
function rehearsal(ui, adopt, navigate, render, id) {
  function choose() {
    const project = ui.exercise?.project || ui.project
    ensure(!site.online && project?.sample, 'SAMPLE', '仅能在虚构样例中切换体验角色')
    const batch = batchOf(project, ui.batchId)
    const report = inspect(batch)
    const areas = report.areas.map((a) => a.name)
    const preferred =
      ui.exercise?.grant.area || report.ready.find((row) => row.task.owner === actors.worker)?.area
    const choices = Object.entries(roles).filter(([role]) => {
      if (role === 'worker') return areas.length
      if (role === 'leader' || role === 'publisher') return batch.plan.opening === 'dual'
      if (role === 'planner') return batch.plan.shifts
      if (role === 'reviewer') return batch.plan.shifts && batch.plan.hours
      return true
    })
    form(
      '体验多人协作',
      html`<div class="stack">
      <div class="note"><b>${batch.name} · 虚构样例</b>
      <p>在本页轮流扮演不同角色，操作会保留在同一个样例中。实际多人登录请使用团队自建的在线协作服务。</p></div>
      ${select('role', '体验身份', choices, ui.role === 'admin' ? choices[0][0] : ui.role)}
      <p data-permission aria-live="polite"></p>
      ${select('area', batch.plan.areaLabel, areas, preferred)}
      <small>试着让排班员安排签到，再切换为工时核定人确认分钟。返回管理员可查看整体变化。</small>
    </div>`,
      '进入这个角色',
      (data) => {
        const grant = {
          ...grantScope(project, data.role, batch.id, data.area),
          actor: actors[data.role],
        }
        ui.exercise = { project, grant, original: ui.exercise?.original || ui.actor }
        ui.sent = null
        navigate('overview')
        refresh()
        dialog.close()
        render(true)
      },
    )
    const role = dialog.querySelector('[name=role]')
    role.onchange = () => {
      dialog.querySelector('[data-permission]').textContent = permissions[role.value]
      dialog.querySelector('[name=area]').closest('label').hidden = role.value !== 'worker'
    }
    role.onchange()
  }
  function refresh() {
    const { project, grant } = ui.exercise
    adopt({ view: scopedView(project, grant, Date.now()) })
  }
  function write(operation) {
    const { project, grant } = ui.exercise
    const { project: next, result } = scopedChange(project, grant, operation, {
      now: Date.now(),
      code: () => 'R' + id().slice(0, 12),
    })
    ui.exercise.project = next
    if (operation.type === 'submit') ui.sent = result
    refresh()
  }
  function leave() {
    if (!ui.exercise) return
    const { project, original } = ui.exercise
    Object.assign(ui, {
      project,
      actor: original,
      role: 'admin',
      remote: null,
      sent: null,
      exercise: null,
    })
    navigate('overview')
    dialog.close()
    render(true)
  }
  return { choose, write, leave }
}
module.exports = { controls, rehearsal }
