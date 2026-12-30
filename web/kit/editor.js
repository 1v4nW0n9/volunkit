const { html, site, dialog } = require('../base')
const { select, field, number, date, textArea, check, form, grid } = require('./parts')
const { localTime, ensure } = require('../../core/validate')
const {
  sources,
  table,
  forms,
  names,
  defaults,
  strategies,
  openings,
  status,
  policy,
} = require('../../core/work/plan')
const { preset } = require('../../demo/projects')

function brandFields(p) {
  return html`<div class="fields">
    ${field('team', '团队名称', p.team, { limit: 32, required: true })}
    ${field('title', '项目名称', p.title, { required: true })}
    ${field('color', '主题色', p.color, { type: 'color' })}
    ${p.teamKey && html`<label class="field">团队标识<input name="teamKey" value="${p.teamKey}" maxlength="40" ${p.id && html`readonly`} required></label>`}
  </div>`
}
const custom = {
  name: '通用项目',
  id: 'custom',
  title: '志愿服务',
  batch: '第一批',
  plan: { form: 'individual' },
}
function createForm(options, run) {
  const { tool, template, project, batch, teamKey, sample } = options
  const scenes = [
    { ...custom, plan: { form: tool === 'resources' ? 'resources' : 'individual' } },
    ...site.scenes,
  ]
  const existing = !!batch
  const selection = existing
    ? { ...custom, id: 'previous', batch: '新批次', name: '沿用当前批次', plan: batch.plan }
    : null
  if (selection) scenes.unshift(selection)
  if (sample)
    scenes.unshift({
      id: 'trial',
      name: '沿用刚体验的规则',
      title: sample.title,
      batch: sample.name,
      plan: sample.plan,
    })
  const scene = scenes.find((s) => s.id === template) || scenes[0]
  const plan = preset(scene)
  const simple = !existing && scene.id === 'custom'
  form(
    existing ? '增加一个批次' : '新建协作项目',
    html`<div class="stack">
    ${select(
      'template',
      existing ? '从哪套规则开始' : '选择起点',
      scenes.map((s) => [s.id, s.name]),
      scene.id,
    )}
    ${!existing && brandFields({ team: project?.team || site.team.brand.team, title: scene.title, color: project?.color || site.team.theme.primary, teamKey })}
    ${field('name', '本批活动或批次名称', scene.batch, { required: true, limit: 120 })}
    <div class="fields">
      ${select(
        'form',
        '登记方式',
        Object.entries(forms).map(([k, v]) => [k, v.name]),
        plan.form,
      )}
      ${field('areaLabel', '分组称呼', plan.areaLabel, { required: true, limit: 18 })}
    </div>
    <div class="flex wrap">${check('shifts', '启用志愿者排班', simple ? tool === 'shifts' : plan.shifts)}${check('hours', '启用工时核定', simple ? ['shifts', 'hours'].includes(tool) : plan.hours)}</div>
    ${select('opening', '自主登记条件', Object.entries(openings), plan.opening || 'independent')}
    <small>${sample ? '沿用体验规则时将清空名册、时间窗、通知和问答，恢复按登记顺序分配。' : ''}${existing ? '新批次使用独立的规则副本。不会带入人员或需求。' : '只带入模板规则，不带入样例。首次创建时，请将团队标识与微信配置保持一致。可用小写字母、数字、短横线或下划线，以字母开头。'}</small>
  </div>`,
    existing ? '建立新批次' : '进入工作台',
    async (data) => {
      const chosen = scenes.find((s) => s.id === data.template)
      const initial = chosen.plan.form === data.form ? preset(chosen) : defaults(data.form)
      const plan = policy({
        ...initial,
        areaLabel: data.areaLabel,
        opening: data.opening,
        shifts: !!data.shifts,
        hours: !!data.hours,
      })
      const meta = { name: data.name, plan }
      if (!existing)
        Object.assign(meta, {
          team: data.team,
          teamKey: data.teamKey,
          title: data.title,
          color: data.color,
        })
      await run(meta)
    },
    true,
  )
  const fields = dialog.querySelector('form').elements
  fields.template.onchange = () => {
    const s = scenes.find((x) => x.id === fields.template.value)
    const plan = preset(s)
    if (!existing) fields.title.value = s.title
    fields.namedItem('name').value = s.batch
    fields.form.value = plan.form
    fields.areaLabel.value = plan.areaLabel
    fields.opening.value = plan.opening || 'independent'
    fields.shifts.checked = plan.shifts
    fields.hours.checked = plan.hours
  }
  fields.form.onchange = () => {
    fields.areaLabel.value = defaults(fields.form.value).areaLabel
  }
}
function showBrand(p, run) {
  form(
    '项目与团队',
    html`${brandFields(p)}<p class="small">团队标识用于迁移核对，创建后保持不变。项目名称和主题色会在所有批次更新。</p>`,
    '保存设置',
    (data) => run({ type: 'brand', ...data }),
    true,
  )
}
const lines = (value) =>
  value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
function catalog(text) {
  return lines(text).map((line) => {
    const [name, n, ...extra] = line.split(/[=＝]/)
    ensure(
      !extra.length && (n === undefined || /^\d+$/.test(n.trim())),
      'LIMIT',
      '请按每行“名称=上限”填写',
    )
    return { name, limit: Number(n || 0) }
  })
}
const describe = (entries) => entries.map((o) => o.name + (o.limit ? '=' + o.limit : '')).join('\n')
function settings(batch, run) {
  const p = batch.plan
  const spec = forms[p.form]
  form(
    '批次规则',
    html`<div class="stack">
    ${field('name', '活动或批次名称', batch.name, { required: true, limit: 120 })}
    <div class="fields">
      ${field('areaLabel', '分组称呼', p.areaLabel, { limit: 18, required: true })}
      ${field('role', '默认岗位', p.role, { limit: 18, required: true })}
      ${!spec.fields.resource && field('resource', '资源名称', p.resource, { limit: 18, required: true })}
      ${number('limit', '全批上限', p.limit)}
      ${number('perAccount', spec.accountLabel, p.perAccount)}
      ${spec.fields.children && number('children', '儿童上限', p.children)}
    </div>
    <small>上限为 0 表示不限。多项额度按一笔需求整体检查，额度不足则候补。调整前请核对是否影响已有任务。</small>
    <div class="flex wrap">${check('shifts', '启用排班', p.shifts)}${check('hours', '启用工时', p.hours)}</div>
    <details open><summary>登记时间和分配方式</summary>
      <div class="fields">${date('from', '开始（北京时间）', p.from)}${date('until', '截止（北京时间）', p.until)}
      ${select('opening', '自主登记条件', Object.entries(openings), p.opening || 'independent', 'full')}
      <small class="full">联动时，须启用排班并设置最低人数。调整规则或班次、出现缺员后须重新确认。原登记保留。</small>
      ${select('strategy', '分配策略', Object.entries(strategies), p.strategy, 'full')}</div>
      <small>统一时间作用于自主登记。启用岗位联动后，人工新增也须等到开放，管理员可凭依据补录已有纸单或表格。优先名册与抽签在截止后由管理员一次性执行。抽签以每条需求为单位。</small></details>
    <details><summary>服务范围、配额与名册</summary>
      <div class="stack"><p class="small">清单留空表示不限。每行一个名称，可写“名称=上限”。清单有值时，未列入的名称会进入待核对。</p>
      ${textArea('areas', p.areaLabel + '清单', describe(p.areas), p.areaLabel + '名称=20')}
      ${spec.fields.resource && textArea('resources', '资源清单', describe(p.resources), '资源名称=100')}
      ${textArea('roster', '服务对象代号（每行一个）', p.roster.join('\n'), '代号')}
      <small>有名册时只接收名册内对象。选“优先名册”时也接收其他人，名册内优先，同一优先级按登记顺序。代号不能代替身份核验。</small></div>
    </details>
    <details><summary>通知与常见问题</summary><div class="stack">
      ${textArea('notice', '公开须知', p.notice, '不超过 300 字，单行')}${textArea('faq', '公开问答', p.faq, '不超过 300 字，单行')}</div></details>
  </div>`,
    '保存并重新计算',
    (f) =>
      run({
        type: 'configure',
        name: f.name,
        plan: {
          ...p,
          role: f.role,
          resource: f.resource ?? p.resource,
          areaLabel: f.areaLabel,
          shifts: !!f.shifts,
          hours: !!f.hours,
          limit: +f.limit,
          perAccount: +f.perAccount,
          children: +(f.children || 0),
          areas: catalog(f.areas),
          resources: catalog(f.resources || ''),
          roster: lines(f.roster),
          strategy: f.strategy,
          opening: f.opening,
          from: f.from.replace('T', ' '),
          until: f.until.replace('T', ' '),
          notice: f.notice,
          faq: f.faq,
        },
      }),
    true,
  )
}

function intakeFields(spec, values, kind, publicView = false) {
  const fields = Object.entries(spec.fields).map(([key, title]) => {
    const required = spec.required.includes(key)
    const placeholder = {
      quantity: '1',
      children: '1',
      adults: '1',
      skills: '如 基础培训、急救',
      from: '2027-01-08 09:00',
      until: '2027-01-08 12:00',
      checkin: '2027-01-08 09:00',
    }[key]
    const choices = key === 'area' ? spec.areas : key === 'resource' ? spec.resources : null
    return [
      key,
      choices?.length
        ? select(key, title, [['', '请选择'], ...choices], values[key])
        : field(key, title + (required ? ' *' : ''), values[key] || '', {
            limit: publicView ? 48 : 300,
            placeholder,
            required: required && publicView,
          }),
    ]
  })
  const party = (key) => ['requester', 'beneficiary', 'notify', 'confirmer'].includes(key)
  return html`<div class="fields">${fields.filter(([k]) => !party(k)).map(([, v]) => v)}</div>
    ${
      kind === 'demands' &&
      html`<details ${fields.some(([k]) => party(k) && values[k]) && html`open`}><summary>代办与服务关系（选填）</summary>
      <div class="fields">${fields.filter(([k]) => party(k)).map(([, v]) => v)}</div>
      <small>可由不同人员提交、接受服务、接收通知和确认完成。请用团队代号，勿填证件、联系方式或儿童姓名。</small></details>`
    }`
}
function editForm(batch, kind, row, source, run) {
  const spec = table(batch.plan, kind)
  const reset = row?.task && (row.task.stage !== 'pending' || row.task.owner)
  const options = ['desk', 'phone', 'paper'].map((s) => [s, sources[s]])
  const phone = html`<div id="confirm-phone" ${source !== 'phone' && html`hidden`}>${check('confirmed', '已获得代办授权，并已向对方回读确认')}</div>`
  form(
    row ? '核对与更正' : kind === 'demands' ? '登记服务需求' : '新增' + names[kind],
    html`<div class="stack">
    ${row ? html`<div class="note">${sources[row.source]} ${row.line ? '· 原表第 ' + row.line + ' 行' : ''} ${row.errors.join('、') || row.wait || ''}</div>` : select('source', '登记方式', options, source)}
    ${
      row?.original &&
      html`<details><summary>查看首次录入内容</summary>${grid(
        ['字段', '原值'],
        Object.entries(spec.fields).map(([key, name]) => [name, row.original[key]]),
      )}</details>`
    }
    ${intakeFields(spec, row?.values || {}, kind)}
    ${!row && phone}
    ${reset && check('correct', '已核实，同意重置原指派和交付结果')}
    <small>带 * 的字段用于校验。缺失或重复将进入待核对，保留原始内容。时间请填 2027-01-08 09:00 格式。</small>
  </div>`,
    row ? '更正并复核' : '保存登记',
    (data) => {
      const { source, correct, confirmed, ...values } = data
      ensure(
        Object.values(values).some((v) => v.trim()),
        'EMPTY',
        '请先输入登记内容',
      )
      return run(
        row
          ? { type: 'edit', kind, values, id: row.id, correct: !!correct }
          : { type: 'add', kind, values, source, confirmed: !!confirmed },
      )
    },
    true,
  )
  if (!row) {
    const select = dialog.querySelector('[name=source]')
    select.onchange = () => (dialog.querySelector('#confirm-phone').hidden = select.value !== 'phone')
  }
}
function shiftForm(batch, run, current) {
  const d = localTime(Date.now() + 86400000).slice(0, 10)
  const s = current || {
    role: batch.plan.role,
    area: '',
    start: d + ' 09:00',
    minutes: 120,
    minimum: 1,
    maximum: 4,
    requires: '',
  }
  form(
    current ? '调整岗位班次' : '增加岗位班次',
    html`<div class="fields">
    ${field('role', '岗位名称', s.role, { required: true, limit: 24 })}${field('area', batch.plan.areaLabel, s.area, { limit: 32 })}
    ${date('start', '开始时间（北京时间）', s.start)}${number('minutes', '计划分钟', s.minutes, 1, 1440)}
    ${number('minimum', '至少需要（选配岗位可填 0）', s.minimum, 0, 500)}${number('maximum', '最多安排', s.maximum, 1, 500)}
    ${field('requires', '必备资质（选填）', s.requires, { placeholder: '多项资质用逗号分隔，需同时具备', full: true })}
  </div>`,
    current ? '更新并复核人员' : '增加班次',
    (f) =>
      run({
        type: current ? 'editShift' : 'addShift',
        shiftId: current?.id,
        shift: {
          ...f,
          start: f.start.replace('T', ' '),
          minutes: +f.minutes,
          minimum: +f.minimum,
          maximum: +f.maximum,
        },
      }),
    true,
  )
}
function progressForm(plan, row, submit) {
  const kind = forms[plan.form]
  const prior = row.task?.stage || row.stage
  const options = ['active', 'issue', 'done', ...(row.task ? ['pending'] : [])].map((s) => [
    s,
    status(plan, s),
  ])
  form(
    '登记结果 · ' + row.values.code,
    html`<div class="stack">
    <div class="note">${row.area} · ${row.values.reference} · ${row.resource} × ${row.units}</div>
    ${select('stage', '进度', options, prior === 'pending' ? 'active' : prior === 'done' ? 'issue' : 'done')}
    ${
      kind.fields.quantity &&
      html`${number('received', '整单实收数量', '', 1, row.units)}
    <small>整单收齐请填写全部实收数量。部分交付请返回使用「分批办理」。有差异请登记异常。</small>`
    }
    ${field('confirmedBy', kind.fields.quantity ? '实际确认人代号（整单收齐必填）' : '实际确认人代号（选填）', row.parties.confirmer)}
    ${field('note', '说明（异常必填）', '', { limit: 100, placeholder: kind.reasons.join('、') })}
    ${prior === 'done' && check('correct', '已核实，需要更正原完成记录')}
    <small>完成前请与服务对象确认。反馈仅作服务记录，不会自动计入工时。</small>
  </div>`,
    '保存结果',
    (data) =>
      submit({
        type: 'progress',
        id: row.id,
        stage: data.stage,
        note: data.note,
        confirmedBy: data.confirmedBy,
        ...(kind.fields.quantity && data.stage === 'done' ? { received: +data.received } : {}),
        ...(row.task ? { correct: !!data.correct } : {}),
      }),
  )
  if (kind.fields.quantity) {
    const fields = dialog.querySelector('form').elements
    fields.stage.onchange = () => {
      const done = fields.stage.value === 'done'
      for (const [name, show] of [
        ['received', done],
        ['note', !done],
      ]) {
        fields[name].disabled = !show
        fields[name].closest('label').hidden = !show
      }
    }
    fields.stage.onchange()
  }
}
module.exports = { showBrand, createForm, settings, intakeFields, editForm, shiftForm, progressForm }
