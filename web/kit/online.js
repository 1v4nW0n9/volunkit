const { html, button, modal, dialog } = require('../base')
const { header } = require('./home')
const { intakeFields } = require('./editor')
const { select, number, field, form, pill, block, grid } = require('./parts')
const { localTime, RuleError } = require('../../core/validate')
const { strategies } = require('../../core/work/plan')

let credential = ''
function login(key) {
  credential = key
}
function fragment() {
  const value = new URLSearchParams(location.hash.slice(1)).get('access')
  if (value) history.replaceState(null, '', '/')
  return value
}
async function request(body) {
  const payload = JSON.stringify(body)
  for (let i = 0; i < 2; ++i) {
    try {
      const response = await fetch('/api', {
        method: 'POST',
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + credential },
        body: payload,
      })
      const reply = await response.json()
      if (!reply.ok) throw new RuleError(reply.code, reply.message)
      return reply
    } catch (error) {
      if (error instanceof RuleError) throw error
      if (i || body.op !== 'apply') throw new RuleError('NETWORK', '连接暂时中断，请刷新并核对操作结果')
    }
  }
}

function gate(ui) {
  if (!ui.role)
    return html`${header(pill('独立团队服务'))}<main class="frame narrow stack">
    <h1>进入团队工作台</h1>
    <p>已有协作链接请直接打开。管理员可在启动服务的电脑上查看私有目录中的 admin.txt。</p>
    <form class="stack panel box" id="login"><label class="field">本机管理员凭据<input name="key" type="password" maxlength="43" autocomplete="off" required></label>
    <button class="button primary" type="submit">进入</button><small>凭据只用于本次访问，刷新页面后需重新进入。</small></form>
    </main>`
  if (ui.role === 'admin')
    return html`${header(button('logout', '退出', 'link'))}<main class="frame narrow stack"><h1>启用团队协作</h1>
    <p>当前是空实例。已有离线项目时，先保留一份备份，停止原端写入，再选择最新文件。</p>
    ${button('open', '迁入项目文件', 'primary', 'upload')}${button('new', '新建空白项目', 'light', 'plus')}
    <small>每个实例承载一个团队项目，可在项目内新增多个批次。已启用的项目不会被新文件覆盖。</small></main>`
  const v = ui.remote
  const top = header(
    html`${button('refresh', '刷新', 'link', 'reset')}${button('logout', '退出', 'link')}`,
  )
  const title = html`<div><div class="eyebrow">${v.team} · ${v.title}</div><h1>${v.name}</h1></div>`
  if (ui.role === 'worker')
    return html`${top}<main class="frame narrow stack">${title}
    <p>${v.area} · ${v.actor} · 只展示可认领或已分配给你的任务。</p>
    ${!v.rows.length && html`<div class="panel empty">本组暂无可用任务</div>`}
    ${v.rows.map((r) =>
      block(
        r.resource + ' × ' + r.units,
        r.mine
          ? html`<div class="stack"><div><b>${r.code} · ${r.reference}</b><p>${r.method} 通知 ${r.notify || '现场核实'} · 确认 ${r.confirmer || '现场核实'}</p>${r.note}</div>
        ${r.stage !== 'done' && button('progress', '登记结果', 'primary', 'edit', r.id)}</div>`
          : button('claim', '认领任务', 'soft', 'plus', r.id),
        pill(r.status, r.stage === 'issue'),
      ),
    )}
  </main>`
  if (ui.sent)
    return html`${top}<main class="frame narrow stack">${title}<div class="note"><h2>${ui.sent.waiting ? '已登记，等待分配' : '已登记'}</h2>
   <p>请保存本次编号 <b>${ui.sent.code}</b>。如需更正请联系组织者。</p></div></main>`
  return html`${top}<main class="frame narrow stack">${title}
    <div class="note">${strategies[v.strategy]} ${v.limit ? '总量 ' + v.limit + ' ' + v.unit : ''} ${v.children ? '儿童名额 ' + v.children + ' 人' : ''}
      ${v.perAccount ? '同一户或代号限 ' + v.perAccount + ' ' + v.unit : ''}
      <p>${v.from || '即日起'} 至 ${v.until || '另行通知'}（北京时间）</p><p>${v.notice}</p>${v.faq && html`<p>${v.faq}</p>`}</div>
    ${
      v.open
        ? html`<form class="stack panel box" id="submit" autocomplete="off">
      ${intakeFields(v, {}, 'demands', true)}
      <small>带 * 的字段为必填。请使用团队代号，勿填写真实姓名或联系方式。登记内容由该团队管理。</small>
      <label class="check"><input type="checkbox" required>我已核对信息，代办时已取得授权</label>
      <button class="button primary" type="submit">提交登记</button>
    </form>`
        : html`<div class="warning">当前尚未开放或已截止。到开放时间后请点刷新。</div>`
    }
  </main>`
}

const roles = { worker: '分组执行人', intake: '自主登记', desk: '值班员' }
function links(ui, b, issue) {
  const { links } = ui
  const rows = links.map((l) => [
    l.actor,
    roles[l.role] + (l.role === 'desk' ? ' · 整个项目' : ' · 批次 ' + l.batchId + ' ' + l.area),
    localTime(l.expires),
    button('revoke', '撤销', 'mini warn', null, l.id),
  ])
  const { summary } = require('../../core/work/access')
  form(
    '协作入口',
    html`<div class="stack">
    <div class="note">当前批次 · ${b.name}<p class="small">持有链接即拥有相应权限。仅向指定人员单独提供，离岗请撤销。登记入口可按服务范围分发。</p></div>
    <div class="fields">
    ${select('role', '权限', Object.entries(roles), 'worker')}
    ${field('actor', '唯一代号', '', { limit: 32, required: true, placeholder: '如 早班甲' })}
    ${select('area', b.plan.areaLabel + '（分组执行人必选）', [['', '选择分组'], ...summary(ui.project, b).areas], '')}
    ${number('hours', '有效小时', 24, 1, 168)}</div>
    <small>分组执行人只能认领和处理本组任务。自主登记不能读取名单。值班员可查看、编辑和导出整个项目明细。</small>
    ${grid(['代号', '范围', '到期时间', '操作'], rows, '当前没有有效的协作入口')}
    </div>`,
    '生成临时链接',
    async (f) => {
      const result = await issue({
        role: f.role,
        actor: f.actor,
        batchId: b.id,
        area: f.area,
        hours: +f.hours,
      })
      const url = location.origin + '/#access=' + result.secret
      modal(
        '仅显示本次入口',
        html`<div class="stack"><b>${f.actor} · ${roles[f.role]}</b><p>该链接包含临时凭据，转发前核对接收人。关闭后无法再次查看，可撤销并重新生成。</p>
        <textarea readonly aria-label="临时协作链接" rows="3" autofocus>${url}</textarea>
        ${location.hostname === '127.0.0.1' && html`<div class="warning">当前为本机测试链接，其他设备无法访问。请先配置 HTTPS 域名。</div>`}
        ${button('dismiss', '已妥善保存', 'primary', 'check')}</div>`,
      )
      dialog.querySelector('textarea').select()
    },
    true,
  )
}
module.exports = { login, fragment, request, gate, links }
