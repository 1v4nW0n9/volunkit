const { html, button } = require('./base')
const ui = require('../client/organization')
function select(path, label, value, options) {
  return html`<label class="field">${label}<select data-path="${path}">
    ${!options.some((o) => o.id === value) && html`<option disabled selected value="">请选择岗位</option>`}
    ${options.map((o) => html`<option value="${o.id}" ${value === o.id && html`selected`}>${o.name}</option>`)}
  </select></label>`
}
function templateControls(config, index) {
  const policy = ui.policyFromConfig(config)
  const rule = ui.bindings(config, policy)[index]
  const b = policy.templates[index]
  const prefix = 'templates.' + index + '.publication.'
  return html`<div class="full"><h3>内部发布审批</h3>
    <p class="small">${rule.description}。人员配备、对外开放和工时核定仍单独判断。</p>
    </div>
    ${select(prefix + 'mode', '审批方式', b.mode, ui.choices)}
    ${rule.fields.filter((field) => field.visible || b[field.key] !== 'admin').map((field) => select(prefix + field.key, field.label, b[field.key], field.options))}
    <div class="full small">“管理员免审”仅在发起人兼任选定复核岗位且资质生效时适用。团队最低要求和任职资格可在「组织运营」调整。</div>`
}
function postEditor(config, index) {
  const policy = ui.policyFromConfig(config)
  const p = ui.positions(config, policy)[index]
  const prefix = 'team.operations.positions.' + index + '.'
  function number(key, name, min, max) {
    return html`<label class="field">${name}<input type="number" min="${min}" max="${max}" data-path="${prefix + key}" value="${p[key]}" placeholder="${key === 'maximum' ? '不限' : '0'}"></label>`
  }
  function checks(key, name, items) {
    return html`<div class="full"><strong>${name}</strong><div class="flex wrap">
      ${items.map((v) => html`<label class="check"><input type="checkbox" data-list="${key}" value="${v.id}" ${v.checked && html`checked`}>${v.name}</label>`)}
    </div></div>`
  }
  return html`<section class="panel edit-section">
    <h2>团队审批原则</h2>
    <p class="small">适用于新团队。已启用的组织请由超级管理员在小程序发布规则。更改任职条件不会替代专业资质核验。</p>
    <div class="fields">
      ${select('team.operations.minimum', '最低审批要求', policy.minimum, ui.modes)}
      ${select('team.operations.defaultMode', '模板跟随团队时', policy.defaultMode, ui.modes)}
    </div>
    <p class="small">各模板可选更严格的方式。请到「活动模板」设置发起、复核与免审岗位。</p>
  </section>
  <section class="panel edit-section">
    <div class="flex between wrap"><h2>运营岗位</h2>${button('new-post', '新增岗位', 'soft mini', 'plus')}</div>
    <div class="flex wrap post-tabs">
      ${policy.positions.map((q, i) => html`<button data-action="post" data-value="${i}" aria-pressed="${String(i === index)}">${q.name || '未命名'}</button>`)}
    </div>
    <div class="fields">
      <label class="field">岗位名称<input data-path="${prefix}name" maxlength="24" value="${p.name}"></label>
      <div class="field">岗位标识<code>${p.id}</code></div>
      ${p.builtin ? html`<p class="small full">${p.id === 'admin' ? '可管理成员、协作项目、运营任务及业务记录，能复核活动。仅由超级管理员任免，不能转授管理权。' : p.permissionsLabel + ' · 内置权限固定'}</p>` : checks('permissions', '岗位权限', p.capabilities)}
      ${p.certs.length ? checks('requires', '须同时具备的有效资质', p.certs) : html`<p class="small full">可先在团队品牌中新增专业资质。</p>`}
      ${
        p.id !== 'admin' &&
        html`
        ${select(prefix + 'route', '任职方式', p.route, ui.routes)}
        ${select(prefix + 'approver', '任免审批岗位', p.approver, p.appointments)}`
      }
      ${number('minimum', '最低人数', 0, 500)}
      ${p.id !== 'admin' && number('maximum', '人数上限（留空不限）', 1, 500)}
      ${number('termDays', '任期天数（0 为长期）', 0, 3650)}
      <p class="small full">管理人员的本人任职须他人复核。自助认领适用于普通岗位，不能用于取得审核或运营管理权限。</p>
    </div>
    ${!p.builtin && button('remove-post', '删除此岗位', 'link')}
  </section>
  <section class="panel edit-section">
    <h2>复用工作方法</h2>
    <p class="small">模板建议只含模板标识、版本和审批方式。完整方案还包括岗位及资质要求，可在其他团队的配置器中核对。都不含人员名单和任职记录。</p>
    <div class="flex wrap">
      ${button('load-policy', '载入建议或完整方案', 'light mini', 'upload')}
      ${button('export-hints', '导出模板建议', 'soft mini', 'download')}
      ${button('export-policy', '导出完整方案', 'soft mini', 'download')}
    </div>
  </section>`
}
function overview(config) {
  const policy = ui.policyFromConfig(config)
  return html`<section class="panel edit-section policy-summary">
    <h3>内部招募</h3>
    ${ui.bindings(config, policy).map(
      (r) => html`<div class="policy-row">
      <div class="flex between wrap"><strong>${r.name}</strong><span class="badge">${r.title}</span></div>
      <p class="small">${r.description}</p>
    </div>`,
    )}
    <h3>任职条件</h3>
    ${ui.positions(config, policy).map(
      (p) => html`<div class="policy-row">
      <strong>${p.name}</strong>
      <p class="small">${
        p.certs
          .filter((c) => c.checked)
          .map((c) => c.name)
          .join('、') || '无额外资质'
      } · ${p.termDays ? p.termDays + ' 天' : '长期'}</p>
      <p class="small">${p.routeLabel} · ${p.approverLabel}办理</p>
    </div>`,
    )}
    <p class="small">不允许本人审批本人发起的活动。超级管理员保管管理权，业务管理员按任职条件履职。</p>
  </section>`
}
module.exports = { templateControls, postEditor, overview }
