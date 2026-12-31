const { html, button, modal, site, dialog, error } = require('./base')
const { formWarning } = require('../core/coverage')
const { qualificationDeadline } = require('../client/submission')
const { createForm } = require('../client/present')
const { localTime } = require('../core/validate')
const { templates, team } = site.config

function form(title, fields, submit, handler, wide = false) {
  modal(
    title,
    html`<form>
    <div class="fields">${fields}</div><div class="actions">
      ${button('dismiss', '返回', 'light')}
      <button type="submit" class="button primary">${submit}</button>
    </div>
  </form>`,
    wide,
  )
  dialog.querySelector('form').onsubmit = (event) => {
    event.preventDefault()
    try {
      handler(Object.fromEntries(new FormData(event.currentTarget)))
    } catch (e) {
      error(e.message)
    }
  }
}
function field(name, label, value = '', type = 'text', extra = '', full = true) {
  return html`<label class="field ${full ? 'full' : ''}">${label}<input type="${type}" name="${name}" value="${value}" required ${extra}></label>`
}
function note(label, content = '') {
  return html`<div class="small full">${label}${content}</div>`
}

function compose(editing, run, publication) {
  const next = localTime(Date.now() + 7 * 86400000).slice(0, 10)
  const e = editing || {}
  let tpl = editing ? null : templates[0]
  form(
    editing ? '修改申请' : '发起活动',
    html`
    ${!editing && html`<label class="field full">活动模板<select name="template">${templates.map((t) => html`<option value="${t.id}">${t.name} · v${t.version}</option>`)}</select></label>`}
    ${field('title', '活动名称', e.title, 'text', html`maxlength="48" autofocus`)}
    ${field('location', '集合地点', e.location, 'text', html`maxlength="64"`)}
    ${field('date', '活动日期', e.date || next, 'date', '', false)}${field('time', '开始时间（北京时间）', e.start ? e.start.slice(11) : '09:30', 'time', '', false)}
    <div id="parameters" class="fields full"></div>
    <div id="coverage" class="warning full" aria-live="polite" hidden></div>
    <label class="field full">活动说明<textarea name="note" rows="3" maxlength="500" placeholder="请介绍活动安排与注意事项">${e.note}</textarea></label>
    ${note('创建后将保存本场规则，后续修改模板不会影响本场。')}
  `,
    '提交审批',
    (v) =>
      run(editing ? 'resubmit' : 'create', createForm(tpl, v), editing ? '已重新提交' : '活动已创建'),
    true,
  )
  const formNode = dialog.querySelector('form')
  function dates() {
    const warn = dialog.querySelector('#coverage')
    const v = Object.fromEntries(new FormData(formNode))
    const limit = editing
      ? e.leadLimit
      : publication.find((b) => b.id === tpl.id && b.version === tpl.version)?.leadLimit
    warn.textContent =
      v.date && v.time
        ? formWarning(limit, v.date + ' ' + v.time, editing ? e.minutes : Number(v.minutes))
        : ''
    warn.hidden = !warn.textContent
  }
  formNode.addEventListener('input', dates)
  if (editing) return dates()
  const picker = dialog.querySelector('[name="template"]')
  function parameters() {
    tpl = templates.find((t) => t.id === picker.value)
    const a = tpl.audience
    dialog.querySelector('#parameters').innerHTML = html`
      ${field('minutes', '计划时长（分钟）', tpl.minutes, 'number', html`min="1" max="1440"`, false)}
      ${field('minimum', tpl.staff.role + '最低人数', tpl.staff.minimum, 'number', html`min="1" max="${tpl.staff.maximum || 500}"`, false)}
      ${a && a.unit === 'household' && field('children', '儿童名额', a.capacity.children, 'number', html`min="1" max="1000"`, false)}
      ${a && html`<label class="field">预约总人数上限<input type="number" name="people" min="${a.unit === 'household' ? 2 : 1}" value="${a.capacity.people}" placeholder="可不设上限" ${a.unit === 'individual' ? html`required` : ''}></label>`}
    `
    const decision = publication.find((b) => b.id === tpl.id && b.version === tpl.version)
    const submit = dialog.querySelector('[type=submit]')
    submit.textContent = decision?.pending ? '提交审批' : '发布招募'
    submit.disabled = !decision?.allowed
    dialog
      .querySelector('#parameters')
      .insertAdjacentHTML('beforeend', note(decision?.message || '请核对模板版本'))
    dates()
  }
  picker.onchange = parameters
  parameters()
}

function book(e, run) {
  form(
    e.unit + '预约',
    html`<div class="note full">${e.title}<br>${e.when}<br>${e.spots}</div>
    ${field('name', '预约称呼', '', 'text', html`maxlength="20" autofocus placeholder="请填写成人称呼"`)}
    ${
      e.isFamily &&
      html`
      ${field('adults', '成人数', 1, 'number', html`min="1"`, false)}
      ${field('children', '儿童数', 1, 'number', html`min="1"`, false)}
      <details class="full"><summary>代办与陪同（选填）</summary>
       <label class="field">参加家庭代号<input name="beneficiary" maxlength="24" placeholder="留空沿用预约称呼"></label>
       <label class="field">通知对象代号<input name="notify" maxlength="24"></label>
       <label class="field">陪同确认人代号<input name="confirmer" maxlength="24"></label></details>
      ${note('按儿童人数占位，整户预约。若超过可预约人数，整笔申请不占用名额。')}`
    }
    ${note('仅用于活动组织，请勿填写儿童姓名、证件或联系方式。每个账号限约一次，签到开放前可自行取消。')}
  `,
    '提交预约',
    (v) =>
      run(
        'book',
        {
          name: v.name,
          parties: e.isFamily
            ? { requester: v.name, beneficiary: v.beneficiary, notify: v.notify, confirmer: v.confirmer }
            : {},
          adults: e.isFamily ? Number(v.adults) : 1,
          children: e.isFamily ? Number(v.children) : 0,
        },
        '预约成功',
      ),
  )
}

function member(m, run) {
  const roleKeys = ['owner', 'publisher']
  form(
    '管理成员',
    html`
    <div class="note full">${m.name} · ${m.statusLabel}<small>账号 ${m.id}</small></div>
    <label class="field full">在册状态<select name="status"><option value="active">确认在册</option>
    ${m.status === 'applying' ? html`<option value="declined">退回申请</option>` : html`<option value="suspended" ${m.status === 'suspended' ? html`selected` : ''}>暂停成员资格</option>`}</select></label>
    <div class="full"><strong>角色权限</strong><div class="flex wrap">${roleKeys.map((key) => html`<label class="check"><input type="checkbox" name="role-${key}" ${(m.appointed || m.roles).includes(key) ? html`checked` : ''}>${team.terms[key]}</label>`)}</div></div>
    <div class="full"><strong>业务资质</strong><small>仅勾选已核实的项目，到期日期留空即为长期有效。</small></div>
    ${Object.entries(team.qualifications).map(
      ([key, label]) => html`
      <label class="check"><input type="checkbox" name="qual-${key}" ${key in m.qualifications ? html`checked` : ''}>${label}</label>
      <label class="field"><input name="until-${key}" aria-label="${label}有效至" type="date" value="${m.qualifications[key] ? localTime(m.qualifications[key]).slice(0, 10) : ''}"></label>`,
    )}
    ${note('资格变化可能导致岗位失效和预约暂停。暂停成员时将清除其角色与资质。')}
  `,
    '保存并生效',
    (values) => {
      const qualifications = {}
      for (const key of Object.keys(team.qualifications)) {
        if (!values['qual-' + key]) continue
        const date = values['until-' + key]
        qualifications[key] = qualificationDeadline(m.qualifications[key], date)
      }
      run(
        'member',
        {
          userId: m.id,
          status: values.status,
          roles: roleKeys.filter((k) => values['role-' + k]),
          qualifications,
        },
        '已更新成员',
      )
    },
    true,
  )
}

function enter(type, e, id, run, publication) {
  const person = e && e.roster && e.roster.find((row) => row.userId === id)
  switch (type) {
    case 'create':
      return compose(null, run, publication)
    case 'resubmit':
      return compose(e, run)
    case 'apply':
      return form(
        '申请加入团队',
        html`${field('name', '成员称呼', '', 'text', html`maxlength="20" autofocus`)}${note('团队管理员会看到你的称呼和内部账号标识，用于核验成员资格。')}`,
        '提交申请',
        (v) => run('apply', { name: v.name }, '申请已提交'),
      )
    case 'rejectEvent':
      return form(
        '退回活动申请',
        field('reason', '修改建议', '', 'text', html`maxlength="160" autofocus`),
        '退回修改',
        (v) => run('review', { accept: false, reason: v.reason }, '已退回'),
      )
    case 'substitute':
      return form(
        '替换 ' + person.name,
        html`<label class="field full">替补人员<select name="userId" required><option value="">选择合格成员</option>${e.substitutes.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>${field('reason', '替补原因')}${note('保留原始报名和出勤。请替补成员本人签到。')}`,
        '确认替补',
        (v) => run(type, { out: id, userId: v.userId, reason: v.reason }),
      )
    case 'openPaper':
    case 'beginPaper':
      return form(
        type === 'openPaper' ? '事后核对纸质签到表' : '补录实际开场',
        html`${note(type === 'openPaper' ? '锁定原名单，关闭待审岗位申请，仅按纸质记录补录。' : '系统按当时已到岗的合格人员核对最低要求。补录后可登记结果和核时。')}
        ${type === 'beginPaper' && field('actual', '实际开场（北京时间 YYYY-MM-DD HH:mm）')}
        ${field('reason', '补录原因与依据')}`,
        '确认补录',
        (v) => run(type, v),
      )
    case 'backfill':
      return form(
        '补录 ' + person.name + ' 的签到',
        html`${field('actual', '实际到场（北京时间 YYYY-MM-DD HH:mm）', e.can.beginPaper || e.onPaper || e.stage === 'closed' ? '' : localTime(Date.now()))}${field('reason', '补录原因与依据', '', 'text', html`maxlength="80"`)}${note('请对照纸质签到表。演示可用当前时间。')}`,
        '确认补录',
        (v) => run(type, { userId: id, actual: v.actual, reason: v.reason }),
      )
    case 'delay':
      return form(
        '延迟开场',
        html`${field('until', '新开场时间', e.delayedTo || e.start)}${field('reason', '延迟原因')}${note('预定结束时间不变。将通知已报名人员。')}`,
        '确认延迟',
        (v) => run(type, { until: v.until, reason: v.reason }),
      )
    case 'abort':
      return form(
        '中止活动',
        html`${field('reason', '中止原因')}${note('结束本次活动并通知参与者。已有记录保留，仍可核定工时。')}`,
        '确认中止',
        (v) => run(type, { reason: v.reason }),
      )
    case 'offerHandoff':
    case 'takeover':
      return form(
        type === 'offerHandoff' ? '申请交接' : '应急接管',
        html`<label class="field full">接任负责人<select name="userId" required><option value="">请选择成员</option>${e.successors.map((p) => html`<option value="${p.id}">${p.name}</option>`)}</select></label>
        ${field('reason', '移交原因', '', 'text', html`maxlength="120"`)}
        ${e.handoff && note('将结束现有交接申请并通知双方。')}
        ${note('原邀请或签到码失效，按本场规则重新开放或开码。已有预约和出勤保留，操作将留痕。')}`,
        type === 'offerHandoff' ? '提交审批' : '确认移交',
        (v) =>
          run(
            type,
            {
              userId: v.userId,
              ...(type === 'takeover' ? { previous: e.ownerId } : {}),
              ownerVersion: e.ownerVersion,
              reason: v.reason,
            },
            type === 'offerHandoff' ? '已提交' : '已移交负责人',
          ),
      )
    case 'cancel':
      return form(
        '取消整场活动',
        html`${field('reason', '取消原因', '', 'text', html`maxlength="160" autofocus`)}${note('本场全部报名将被取消，已报名人员会收到站内通知。')}`,
        '确认取消整场',
        (v) => run('cancel', { reason: v.reason }, '活动已取消'),
      )
    case 'book':
      return book(e, run)
    case 'deliveryIssue':
      return form(
        '核对参与情况',
        field('note', '请说明需要跟进的事项', '', 'text', html`maxlength="100" autofocus`),
        '记录异常',
        (v) =>
          run('deliver', { bookingId: id, stage: 'issue', note: v.note, correct: true }, '已登记待跟进'),
      )
    case 'checkin':
      return form(
        '现场签到',
        html`${field('code', '签到码', '', 'text', html`inputmode="numeric" pattern="[0-9]{6}" maxlength="6" autofocus placeholder="输入现场的 6 位签到码"`)}${note('请向现场负责人获取签到码，有效期 15 分钟。')}`,
        '确认签到',
        (v) => run('checkin', { code: v.code }, '已完成签到'),
      )
    case 'assign':
      return form(
        '指派' + e.role,
        html`<label class="field full">符合条件的成员<select name="userId">${e.candidates.map((c) => html`<option value="${c.id}">${c.name}</option>`)}</select></label>`,
        '确认指派',
        (v) => run('assign', { userId: v.userId }, '已指派'),
      )
    case 'settle':
      return form(
        '核定服务时长',
        html`<div class="note full">${person.name} · ${e.title}<br>${person.detail}</div>${field('minutes', '实际服务分钟', e.minutes, 'number', html`min="1" max="${e.minutes}" autofocus`)}${note('本场计划 ' + e.minutes + ' 分钟。请按实际情况填写，核定后不可重复入账。')}`,
        '确认入账',
        (v) => run('settle', { userId: id, minutes: Number(v.minutes) }, '服务时长已入账'),
      )
  }
}
module.exports = { enter, member, form, field }
