const { html, button } = require('../base')
const { grid, block, page, pill, form, select } = require('./parts')
const { ensure, localTime } = require('../../core/validate')
const { roles } = require('../../core/work/access')
const { loads, workers } = require('../../core/work/dispatch')
const { inspect } = require('../../core/work/inspect')

function team(ui, batch, report) {
  const links = ui.links.filter((g) => g.batchId === batch.id)
  const groups = loads(report, links, batch.id, ui.remote.asOf)
  const open = groups.filter((g) => !g.covered && g.from).reduce((n, g) => n + g.count, 0)
  return html`<div class="stack">
    ${open > 0 && html`<div class="warning">${open} 条未完成任务的原负责人没有本组有效执行权限。请核对分工，安排接班或重新开放认领。</div>`}
    ${block(
      '按人交班',
      html`<div class="stack">
      <small>按分组显示尚未完成的任务。换班保留异常说明和进度，已完成的任务仍记在原经手人名下。</small>
      ${page(groups, ui.num, (slice) =>
        grid(
          [batch.plan.areaLabel, '负责人', '未完成', '其中异常', '操作'],
          slice.map((g) => [
            g.area,
            g.from ? html`${g.from} ${!g.covered && pill('无有效入口', true)}` : '待认领',
            g.count,
            g.issues,
            button('handover', g.from ? '交班' : '分配', 'mini soft', 'switch', groups.indexOf(g)),
          ]),
          '没有待交班的任务',
        ),
      )}
    </div>`,
      button('go', '查看任务', 'mini light', 'right', 'tasks'),
    )}
    ${block(
      '本批授权 · ' + links.length,
      grid(
        ['代号', '角色', '范围', '到期时间', '操作'],
        links.map((g) => [
          html`<b>${g.actor}</b><small>${g.kind === 'member' ? g.devices + ' 个会话' : g.kind === 'invite' ? '等待领取' : '临时链接'}</small>`,
          roles[g.role],
          g.area || '本批',
          localTime(g.expires),
          html`<div class="flex wrap">${g.kind === 'member' && button('revise', '调整', 'mini light', null, g.id)}${button('revoke', '撤销', 'mini warn', null, g.id)}</div>`,
        ]),
        '请通过协作入口邀请同伴',
      ),
      button('links', '邀请同伴', 'mini primary', 'plus'),
    )}
    ${block(
      '最近的权限变化',
      grid(
        ['时间', '经手人', '操作', '范围'],
        ui.remote.events.slice(0, 5).map((e) => [localTime(e.at), e.actor, e.action, e.detail]),
      ),
      button('security', '查看记录', 'mini light', 'book'),
    )}
  </div>`
}
function handover(ui, batch, key, run) {
  const job = loads(inspect(batch), ui.links, batch.id, ui.remote.asOf)[+key]
  ensure(job, 'STALE', '任务已更新，请刷新核对')
  const { area, from, count, issues } = job
  const options = workers(ui.links, batch.id, area, ui.remote.asOf)
    .filter((g) => g.actor !== from)
    .map((g) => [g.actor, g.actor + ' · 有效至 ' + localTime(g.expires)])
  if (from) options.push(['', '解除分工，交给本组认领'])
  ensure(options.length, 'AREA', '请先邀请本组执行人并确认其已领取')
  form(
    '交接未完成任务',
    html`<div class="stack">
    <p>${area} · ${from || '待认领'} · ${count} 条未完成，其中 ${issues} 条异常。</p>
    ${select('owner', '交给本组执行人', options)}
    <small>当前进度和已有反馈都会保留。本操作不改变成员权限，离岗请另行撤销授权。</small></div>`,
    '确认交接',
    (f) => run({ type: 'handover', area, from, owner: f.owner }),
  )
}
module.exports = { team, handover }
