const { html, icon, button, site } = require('./base')
const { ART } = require('../core/config')
const arts = { estuary: '河口白鹭', forest: '森林步道', night: '星空观测', meadow: '山野花草' }

function imageSrc(value) {
  return site.images[value] || value
}
function option(value, label, current) {
  return html`<option value="${value}" ${value === current ? html`selected` : ''}>${label}</option>`
}
function input(path, label, value, type = 'text', extra = '') {
  return html`<label class="field">${label}<input type="${type}" data-path="${path}" value="${value}" ${extra}></label>`
}
function select(path, label, value, options) {
  return html`<label class="field">${label}<select data-path="${path}">${options.map(([key, title]) => option(key, title, value))}</select></label>`
}
function check(path, label, value) {
  return html`<label class="check"><input type="checkbox" data-path="${path}" ${value ? html`checked` : ''}>${label}</label>`
}
function asset(path, label, value, logo = false) {
  return html`<div class="asset full">
    <strong>${label}</strong>
    <div class="flex">
      <img src="${imageSrc(value)}" alt="" class="${logo ? 'logo-preview' : ''}">
      <div class="grow">
        <select data-path="${path}" aria-label="${label}">
          ${!site.images[value] && option('upload', '自定义图片', 'upload')}
          ${logo ? option('sprout', '默认标志', value) : ART.map((key) => option(key, arts[key], value))}
        </select>
      </div>
      <label class="button light mini">${icon('upload', 16)}上传<input class="file" type="file" accept="image/png,image/jpeg" data-upload="${path}" aria-label="上传${label}"></label>
    </div>
  </div>`
}

function section(title, body, sub = '') {
  return html`<section class="panel edit-section">
    <h2>${title}</h2>${sub && html`<p class="small">${sub}</p>`}<div class="fields">${body}</div>
  </section>`
}

function brandEditor(t) {
  const b = t.brand
  const titles = {
    owner: '活动负责人',
    publisher: '邀请转发人',
    admin: '运营管理',
    member: '成员称呼',
    household: '家庭参与者',
    individual: '个人参与者',
  }
  return html`
  ${section(
    '名称与介绍',
    html`
    ${input('team.brand.name', '产品名称', b.name)}
    ${input('team.brand.team', '团队名称', b.team)}
    ${input('team.brand.headline', '首页标题', b.headline)}
    ${input('team.key', '部署标识', t.key)}
    <label class="field full">首页标语<input data-path="team.brand.tagline" value="${b.tagline}"></label>
  `,
    '部署标识用于区分数据。云端启用后请保持不变。',
  )}
  ${section(
    '视觉风格',
    html`
    ${input('team.theme.primary', '品牌主色', t.theme.primary, 'color')}
    ${input('team.theme.accent', '强调色', t.theme.accent, 'color')}
    ${select('team.theme.font', '标题字体', t.theme.font, [
      ['sans', '黑体'],
      ['serif', '宋体'],
    ])}
    ${select('team.theme.layout', '首页布局', t.theme.layout, [
      ['cover', '插图封面'],
      ['compact', '紧凑列表'],
    ])}
    <label class="field full">卡片圆角<input data-path="team.theme.radius" type="range" min="0" max="28" value="${t.theme.radius}"></label>
    ${asset('team.brand.logo', '团队标志', b.logo, true)}
    ${asset('team.brand.cover', '首页封面', b.cover)}
  `,
    '可使用内置插图或你有权使用的 PNG、JPEG，单张不超过 200 KB。',
  )}
  ${section(
    '业务称谓',
    Object.entries(titles).map(([key, title]) => input('team.terms.' + key, title, t.terms[key])),
  )}
  ${section(
    '导航与纪念卡',
    html`
    ${['events', 'inbox', 'profile'].map((key, i) => input('team.navigation.' + key, ['活动页', '消息页', '个人页'][i], t.navigation[key]))}
    ${input('team.card.name', '纪念卡名称', t.card.name)}
    ${input('team.card.prefix', '纪念卡编号前缀', t.card.prefix)}
    ${input('team.inviteTitle', '邀请标题', t.inviteTitle)}
    <small class="full">邀请标题中的 {title} 会自动替换为活动名称。</small>
  `,
  )}
  ${section(
    '团队资质',
    html`
    ${Object.entries(t.qualifications).map(
      ([key, label]) => html`<div class="cert flex">
      <div class="grow">${input('team.qualifications.' + key, key, label)}</div>
      <button class="icon" data-action="remove-cert" data-value="${key}" aria-label="移除${label}">${icon('close')}</button></div>`,
    )}
    <div class="full">${button('add-cert', '新增资质', 'soft mini', 'plus')}</div>
  `,
    '资质标识保持稳定，名称可修改。已被模板引用的资质须先解除引用。',
  )}
  `
}

function templateEditor(config, active) {
  const { team, templates } = config
  const tpl = templates[active]
  const { staff: s, audience: a } = tpl
  const p = 'templates.' + active + '.'
  const certs = Object.entries(team.qualifications)
  const { owner, publisher } = team.terms
  return html`<section class="panel edit-section">
    <div class="flex between wrap">
      <h2>活动模板</h2><div class="flex">
        ${button('duplicate', '复制新增', 'soft mini', 'plus')}
        ${templates.length > 1 && button('remove', '删除', 'light mini')}
      </div>
    </div>
    <div class="choices">${templates.map((t, i) => html`<button data-action="template" data-value="${i}" aria-pressed="${String(i === active)}"><img alt="" src="${imageSrc(t.art)}"><span>${t.name || '未命名'}</span></button>`)}</div>
    <div class="fields">
      ${input(p + 'name', '模板名称', tpl.name)}
      ${input(p + 'id', '模板标识', tpl.id)}
      ${input(p + 'version', '版本', tpl.version, 'number', html`min="1"`)}
      ${input(p + 'minutes', '计划分钟', tpl.minutes, 'number', html`min="1" max="1440"`)}
      ${asset(p + 'art', '活动插图', tpl.art)}
      <div class="full">${check(p + 'publication.review', '发起后须由' + team.terms.admin + '审批', tpl.publication.review)}</div>
    </div>
  </section>
  ${section(
    '内部招募',
    html`
    ${input(p + 'staff.role', '岗位名称', s.role)}
    ${select(p + 'staff.signup', '报名方式', s.signup, [
      ['instant', '即时确认'],
      ['review', '负责人审核'],
      ['assigned', '人工指派'],
    ])}
    ${input(p + 'staff.minimum', '最低人数', s.minimum, 'number', html`min="1" max="500"`)}
    ${input(p + 'staff.maximum', '人数上限', s.maximum, 'number', html`min="1" max="500" placeholder="留空代表不限"`)}
    <div class="full"><strong>必备资质</strong><div class="flex wrap">${certs.map(([k, label]) => html`<label class="check"><input type="checkbox" data-cert="${k}" ${s.requires.includes(k) ? html`checked` : ''}>${label}</label>`)}</div></div>
  `,
    '所有岗位仅限在册成员。待审人员不计入已确认人数，人员变化时会重新检查资格。',
  )}
  ${section(
    '对外预约',
    html`
    ${select('unit', '预约对象', a ? a.unit : 'none', [
      ['none', '不开放'],
      ['household', team.terms.household + ' · 整户'],
      ['individual', team.terms.individual + ' · 单人'],
    ])}
    ${
      a &&
      select(p + 'opening.approvals', '人员达标后', tpl.opening.approvals.join(','), [
        ['', '自动开放'],
        ['event_owner', owner + '确认'],
        ['publisher', publisher + '确认'],
        ['event_owner,publisher', owner + ' → ' + publisher],
      ])
    }
    ${a && a.unit === 'household' && input(p + 'audience.capacity.children', '儿童名额', a.capacity.children, 'number', html`min="1"`)}
    ${a && input(p + 'audience.capacity.people', '外部总人数上限', a.capacity.people, 'number', a.unit === 'household' ? html`min="2" placeholder="可不设上限"` : html`min="1"`)}
    ${a && input(p + 'opening.leadMinutes', '开场前多久开放（分钟）', tpl.opening.leadMinutes ?? '', 'number', html`min="1" max="525600" placeholder="留空沿用原流程"`)}
    ${a && html`<div class="note full">仅凭邀请预约。设置开放时间后，可提前分享，统一时间到达且人员和审批均达标后才能预约。减员时保留已有预约并暂停新增。</div>`}
  `,
  )}
  ${section(
    '签到与结算',
    html`
    ${select('settlement', '现场签到后的处理', tpl.settlement.grant ? 'grant' : tpl.settlement.hours, [
      ['approved_minutes', '核定实际服务分钟'],
      ['none', '仅记录出勤'],
      ...(certs.length ? [['grant', '经确认后授予资质']] : []),
    ])}
    ${tpl.settlement.grant && select(p + 'settlement.grant', '授予资质', tpl.settlement.grant, certs)}
  `,
    '仅本场负责人可以核定。外部参与者不计志愿服务时长。',
  )}`
}

module.exports = { brandEditor, templateEditor, imageSrc }
