const { html, button, modal, dialog } = require('../base')
const { header } = require('./home')
const { balance } = require('./fulfillment')
const { intakeFields } = require('./editor')
const { select, number, field, form, pill, block, grid, check, page } = require('./parts')
const { localTime } = require('../../core/validate')
const { strategies } = require('../../core/work/plan')
const { steps, confirmation } = require('../../core/work/opening')
const { roles, permissions, personal, summary } = require('../../core/work/access')
const { controls } = require('./rehearsal')

function gate(ui) {
  if (!ui.role)
    return html`${header(pill('独立团队服务'))}<main class="frame narrow stack">
    <h1>进入团队工作台</h1>
    <p>首次加入团队请打开管理员发来的一次性邀请。已有临时链接可直接打开。</p>
    <form class="stack panel box" id="login"><label class="field">个人登录码或本机管理员凭据<input name="key" type="password" maxlength="43" autocomplete="off" required></label>
    <button class="button primary" type="submit">进入</button><small>每次登录最长 8 小时，刷新页面后需重新进入。管理员可在服务电脑私有目录查看 admin.txt。</small></form>
    </main>`
  if (ui.role === 'admin')
    return html`${header(button('logout', '退出', 'link'))}<main class="frame narrow stack"><h1>启用团队协作</h1>
    <p>当前是空实例。已有离线项目时，先保留一份备份，停止原端写入，再选择最新文件。</p>
    ${button('open', '迁入项目文件', 'primary', 'upload')}${button('new', '新建空白项目', 'light', 'plus')}
    <small>每个实例承载一个团队项目，可在项目内新增多个批次。已启用的项目不会被新文件覆盖。</small></main>`
  const v = ui.remote
  const top = header(
    ui.exercise
      ? controls()
      : html`${button('refresh', '刷新', 'link', 'reset')}${button('logout', '退出', 'link')}`,
  )
  const title = html`<div><div class="eyebrow">${ui.exercise ? '虚构样例 · ' : ''}${v.team} · ${v.title}</div><h1>${v.name}</h1></div>`
  if (ui.role === 'invite')
    return html`${top}<main class="frame narrow stack">
      <div class="eyebrow">${v.team} · 一次性邀请</div><h1>以「${v.actor}」加入协作</h1>
      ${block(
        roles[v.permission],
        html`<div class="stack">
        <b>批次 ${v.batchId} ${v.area}</b><p>${permissions[v.permission]}</p>
        <small>邀请截止 ${localTime(v.expires)} · ${v.ceiling ? '成员有效至 ' + localTime(v.ceiling) : '领取后有效 ' + v.days + ' 天'}（北京时间）</small>
        <div class="note">确认团队和代号属于你。领取后邀请即失效，个人登录码只显示一次。</div>
        ${button('activate', '领取个人登录码', 'primary', 'check')}
      </div>`,
      )}
    </main>`
  const status = html`<div class="sync-state flex between wrap">
    <span>${v.actor} · ${roles[v.role]}</span><small data-sync role="status">第 ${v.revision} 版 · ${ui.exercise ? '本页角色演练' : '自动更新中'}</small></div>`
  if (ui.role === 'observer') {
    const r = v.totals
    return html`${top}<main class="frame narrow stack">${title}${status}
    ${block(
      '本批服务进度',
      html`<div class="stack">
      <div class="flex between wrap"><strong>完成 ${r.done} / ${r.ready}</strong><span>有效用量 ${r.units} ${v.unit}</span></div>
      <progress aria-label="完成进度" value="${r.done}" max="${r.ready || 1}"></progress>
      ${grid(['待核对', '候补或待分配', '已核定工时'], [[r.issues, r.waiting, r.minutes + ' 分钟']])}
      ${r.split && html`<div><b>分批交付 · 需求 ${r.split.target} ${v.unit}</b>${balance(r.split)}</div>`}
      <small>${permissions.observer}</small></div>`,
    )}
    </main>`
  }
  if (steps.includes(ui.role)) {
    const info = v.opening
    return html`${top}<main class="frame narrow stack">${title}${status}${block(
      '自主登记 · ' + (info.open ? '已开放' : info.reason),
      html`<div class="stack"><p>${permissions[v.role]}</p><p>已排 ${info.assigned} 人次 · 最低 ${info.minimum} 人次 · 逐班缺口 ${info.missing} 人次</p>
    <p>${v.from || '即日起'} 至 ${v.until || '另行通知'}（北京时间）</p>
    ${info.next === v.role && button('confirmOpening', confirmation[v.role], 'primary', 'check', v.role)}</div>`,
    )}</main>`
  }
  if (ui.role === 'reviewer')
    return html`${top}<main class="frame narrow stack">${title}${status}
    ${block(
      '出勤核定',
      html`<div class="stack"><p>${permissions.reviewer}</p>
      ${page(v.rows, ui.num, (slice) =>
        grid(
          ['成员', '班次', '签到时间', '服务工时'],
          slice.map((row) => [
            html`<b>${row.name}</b><small>${row.code}</small>`,
            html`${row.role}<small>${row.start}</small>`,
            html`${localTime(row.checkedAt)}${row.attendance?.method === 'paper' && html`<small>${row.attendance.by} 于 ${localTime(row.attendance.recordedAt)} 补录 · ${row.attendance.reason}</small>`}`,
            row.imported && row.minutes === null
              ? '请在原活动办理'
              : row.minutes === null
                ? button('review', '核定', 'primary mini', 'clock', row.shiftId + '/' + row.person)
                : pill(row.minutes + ' 分钟'),
          ]),
          '暂无已签到的成员',
        ),
      )}
    </div>`,
    )}
    </main>`
  if (ui.role === 'worker')
    return html`${top}<main class="frame narrow stack">${title}${status}
    <p>${v.area} · 只展示可认领或已分配给你的任务。</p>
    ${!v.rows.length && html`<div class="panel empty">本组暂无可用任务</div>`}
    ${page(v.rows, ui.num, (slice) =>
      slice.map((r) =>
        block(
          r.resource + ' × ' + r.units,
          html`<div class="stack">
          ${r.mine && html`<div><b>${r.code} · ${r.reference}</b><p>${r.method} 通知 ${r.notify || '现场核实'} · 确认 ${r.confirmer || '现场核实'}</p>${r.note}</div>`}
          ${r.split && balance(r.split)}
          ${r.split?.incoming.length > 0 && html`<b>有 ${r.split.incoming.length} 批待你核收</b>`}
          ${!r.split && (r.mine ? r.stage !== 'done' && button('progress', '登记结果', 'primary', 'edit', r.id) : button('claim', '认领任务', 'soft', 'plus', r.id))}
          ${r.quantified && !['done', 'issue'].includes(r.stage) && button('split', '分批办理', 'light', 'switch', r.id)}</div>`,
          pill(r.status, r.stage === 'issue'),
        ),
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
      ${!ui.exercise && html`<small data-sync role="status"></small>`}
      <label class="check"><input type="checkbox" required>我已核对信息，代办时已取得授权</label>
      <button class="button primary" type="submit">提交登记</button>
    </form>`
        : html`<div class="warning">${v.reason || '当前尚未开放或已截止'}。${!ui.exercise && '网页会按服务器时间检查开放状态，也可手动刷新。'}</div>`
    }
  </main>`
}

function showKey(key) {
  modal(
    '保存个人登录码',
    html`<div class="stack">
    <div class="note">你已加入协作。下次登录或更换设备时，打开本团队首页并输入此码。</div>
    <p>${location.origin}</p>
    <textarea readonly aria-label="个人登录码" rows="2" autofocus>${key}</textarea>
    <small>建议存入密码管理器。请勿转发或截图发群，遗失后由管理员重新邀请。</small>
    ${button('dismiss', '已妥善保存', 'primary', 'check')}
  </div>`,
  )
  dialog.querySelector('textarea').select()
}
function showInvitation(secret, g, member) {
  const url = location.origin + (member ? '/#join=' : '/#access=') + secret
  modal(
    member ? '发送一次性邀请' : '仅显示本次入口',
    html`<div class="stack">
    <b>${g.actor} · ${roles[g.role]}</b>
    <p>${member ? '请通过可信渠道单独交给本人。第一位领取者会获得个人登录码，请核对领取情况。' : '持有链接即可使用相应权限，转发前核对接收人。'}关闭后无法再次查看。</p>
    <textarea readonly aria-label="${member ? '一次性邀请' : '临时协作链接'}" rows="3" autofocus>${url}</textarea>
    ${['127.0.0.1', 'localhost'].includes(location.hostname) && html`<div class="warning">当前为本机测试链接，其他设备无法访问。请先配置 HTTPS 域名。</div>`}
    ${button('dismiss', '已妥善保存', 'primary', 'check')}
  </div>`,
  )
  dialog.querySelector('textarea').select()
}
function scopeFields(ui, b, existing) {
  const available = Object.entries(roles).filter(
    ([id]) =>
      (!steps.includes(id) || b.plan.opening === 'dual') &&
      !(existing && id === 'intake') &&
      (id !== 'reviewer' || (b.plan.hours && b.plan.shifts)) &&
      (id !== 'planner' || b.plan.shifts),
  )
  return html`<div class="fields">
    ${select('role', '权限', available, existing?.role || 'worker')}
    ${select('area', b.plan.areaLabel + '（分组执行人必选）', [['', '选择分组'], ...summary(ui.project, b).areas], existing?.area || '')}
    <small class="full" data-permission aria-live="polite"></small>
  </div>`
}
function watchRole() {
  const el = dialog.querySelector('[name=role]')
  const target = dialog.querySelector('[data-permission]')
  const method = dialog.querySelector('[name=method]')
  function sync() {
    const role = el.value
    target.textContent = permissions[role]
    dialog.querySelector('[name=area]').disabled = role !== 'worker'
    if (!method) return
    if (role === 'intake') method.value = 'link'
    const cap = dialog.querySelector('[name=intakeLimit]')
    cap.disabled = role !== 'intake'
    cap.closest('label').hidden = cap.disabled
    if (personal.includes(role)) method.value = 'member'
    method.disabled = role === 'intake' || personal.includes(role)
    const member = method.value === 'member'
    const days = dialog.querySelector('[name=days]')
    days.disabled = !member
    days.closest('label').hidden = !member
    dialog.querySelector('[type=submit]').textContent = member ? '生成一次性邀请' : '生成临时链接'
    dialog.querySelector('[data-method]').textContent = member
      ? '邀请仅能领取一次，成员使用个人登录码，可分别在多台设备登录。'
      : '持有链接即可访问。请控制有效期，离岗时撤销。'
  }
  el.onchange = sync
  if (method) method.onchange = sync
  sync()
}
function links(ui, b, issue) {
  const rows = ui.links.map((g) => [
    html`<b>${g.actor}</b><small>${g.kind === 'invite' ? '等待领取' : g.kind === 'member' ? '个人成员 · ' + g.devices + ' 个会话' : '临时链接'}</small>`,
    html`${roles[g.role]}${g.role === 'intake' ? ' · 上限 ' + (g.intakeLimit || 500) + ' 条' : ''}<small>批次 ${g.batchId} ${g.area}</small>`,
    localTime(g.expires),
    html`<div class="flex wrap">
    ${g.kind === 'member' && html`${button('revise', '调整', 'mini light', null, g.id)}${button('resetMember', '重发', 'mini light', null, g.id)}`}
    ${button('revoke', '撤销', 'mini warn', null, g.id)}
    </div>`,
  ])
  form(
    '协作入口',
    html`<div class="stack">
    <div class="flex wrap between"><h3>批次 ${b.id} · ${b.name}</h3>${button('security', '权限记录', 'light mini', 'book')}</div>
    ${scopeFields(ui, b)}
    <div class="fields">
      ${field('actor', '唯一代号', '', { limit: 32, required: true, placeholder: '如 早班甲' })}
      ${select(
        'method',
        '加入方式',
        [
          ['link', '临时链接'],
          ['member', '个人成员'],
        ],
        'link',
      )}
      ${number('hours', '链接有效小时', 24, 1, 168)}
      ${number('days', '领取后有效天数', 30, 1, 365)}
      ${number('intakeLimit', '入口累计登记上限（最多 500 条）', 500, 1, 500)}
    </div>
    <small data-method></small>
    <details><summary>接续已有代号或任务</summary>
      ${check('bind', '已核对本人身份，允许接续该代号下的原任务及明细')}
    </details>
    <h3>所有批次的有效入口 · ${rows.length}</h3>
    ${grid(['代号', '权限范围', '到期时间', '管理'], rows, '当前没有有效的协作入口')}
  </div>`,
    '生成临时链接',
    async (f, target) => {
      const member = target.elements.method.value === 'member'
      const result = await issue({
        role: f.role,
        actor: f.actor,
        batchId: b.id,
        area: f.area || '',
        hours: +f.hours,
        member,
        ...(member ? { days: +f.days } : {}),
        ...(f.role === 'intake' ? { intakeLimit: +f.intakeLimit } : {}),
        bind: !!f.bind,
      })
      showInvitation(result.secret, f, member)
    },
    true,
  )
  watchRole()
}
function revise(ui, b, g, run) {
  form(
    '调整 ' + g.actor + ' 的权限',
    html`<div class="stack">
    <div class="warning">原有授权会替换为批次 ${b.id} · ${b.name} 的新权限。所有已登录设备会立即退出，个人登录码及原有效期保留。</div>
    ${scopeFields(ui, b, g)}
  </div>`,
    '调整并退出旧设备',
    (f) => run({ id: g.id, role: f.role, area: f.area || '', batchId: b.id }),
  )
  watchRole()
}
function security(ui) {
  modal(
    '权限和迁移记录',
    html`<div class="stack">
    <p>本实例最近 100 条记录 · 北京时间。随项目迁出的业务记录可在「交接记录」中查看。</p>
    ${grid(
      ['时间', '经手人', '操作', '范围'],
      ui.remote.events.map((e) => [localTime(e.at), e.actor, e.action, e.detail]),
    )}
  </div>`,
    true,
  )
}
module.exports = { gate, links, showKey, showInvitation, revise, security }
