const { html, site, app, dialog, toast, download, clipboard } = require('./base')
const { field, number, select, form, grid, failure, check } = require('./kit/parts')
const { home, help, savePackage, deployForm, starterForm } = require('./kit/home')
const { starter } = require('../io/deployment')
const { board, menu, filtered } = require('./kit/board')
const { showBrand, createForm, settings, editForm, shiftForm, progressForm } = require('./kit/editor')
const { importForm, exportForm, print } = require('./kit/files')
const online = require('./kit/online')
const { ensure, RuleError } = require('../core/validate')
const { label } = require('../core/service')
const { MAX_BYTES } = require('../core/work/plan')
const { create, change, batchOf } = require('../core/work/project')
const { inspect } = require('../core/work/inspect')
const { restore, migrate, LEGACY } = require('../core/work/portable')
const { suggest, choices } = require('../core/work/shifts')
const { example } = require('../demo/projects')
const { announcement } = require('../io/reports')

const ui = {
  mode: 'try',
  checks: Array(6).fill(false),
  home: true,
  project: null,
  batchId: 1,
  actor: '值班员',
  role: site.online ? '' : 'admin',
  tab: 'overview',
  num: 0,
  filter: 'all',
  area: '',
  search: '',
  stage: '',
  sheet: '',
  dirty: false,
}
const id = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
function pick(n) {
  const max = 2 ** 32 - (2 ** 32 % n)
  let value
  do value = crypto.getRandomValues(new Uint32Array(1))[0]
  while (value >= max)
  return value % n
}
const ctx = () => ({ now: Date.now(), actor: ui.actor, pick })
const current = () => ui.project && batchOf(ui.project, ui.batchId)
const kind = () => (['volunteers', 'hours'].includes(ui.sheet) ? ui.sheet : 'demands')
const selected = (key) => inspect(current(), kind()).lines.find((r) => r.id === Number(key))
const teamKey = () =>
  ui.project && !ui.project.sample
    ? ui.project.teamKey
    : site.team.key === 'volunkit-demo'
      ? 'team-' + id().slice(0, 8)
      : site.team.key

function render(top = false) {
  if (!ui.project && site.online) app.innerHTML = String(online.gate(ui))
  else if (ui.home || !ui.project) app.innerHTML = String(home(ui))
  else app.innerHTML = String(board(ui, current()))
  if (top) window.scrollTo(0, 0)
}
function navigate(target) {
  const tab = ['issues', 'waiting'].includes(target)
    ? 'demands'
    : target === 'followup'
      ? 'tasks'
      : target
  Object.assign(ui, {
    tab,
    num: 0,
    filter: ['issues', 'waiting'].includes(target) ? target : 'all',
    area: '',
    stage: target === 'followup' ? 'issue' : '',
    search: '',
    sheet: tab === 'shifts' ? 'schedule' : tab === 'hours' ? 'summary' : '',
  })
}
function openProject(p, tab = 'overview', batchId = 1, dirty = false) {
  Object.assign(ui, { home: false, project: p, batchId, dirty })
  navigate(menu(current().plan).some(([t]) => t === tab) ? tab : 'overview')
  dialog.close()
  render(true)
}
function clear() {
  online.login('')
  Object.assign(ui, {
    project: null,
    remote: null,
    role: '',
    actor: '',
    sent: null,
    links: [],
    batchId: 1,
  })
  dialog.close()
  dialog.innerHTML = ''
  render(true)
}
async function request(body) {
  try {
    const reply = await online.request(body)
    const v = reply.view
    Object.assign(ui, {
      role: v.role,
      actor: v.actor,
      project: v.project ?? null,
      links: v.links ?? [],
      remote: v,
      home: false,
    })
    return reply.result
  } catch (error) {
    if (error.code === 'AUTH') clear()
    throw error
  }
}
async function refresh() {
  await request({ op: 'view' })
  if (ui.project && !ui.project.batches.some((b) => b.id === ui.batchId)) ui.batchId = 1
  if (ui.project && !menu(current().plan).some(([k]) => k === ui.tab)) navigate('overview')
  dialog.close()
  render()
}
function confirm(title, description, submit, handler) {
  form(title, html`<div class="stack">${description}</div>`, submit, handler)
}
function preview(cmd) {
  return batchOf(change(ui.project, { batchId: ui.batchId, ...cmd }, ctx()), ui.batchId)
}
async function mutate(cmd) {
  const op = ui.project ? { ...cmd, batchId: ui.batchId } : cmd
  if (site.online) {
    const revision = ui.project?.revision ?? ui.remote.revision
    const response = await request({ op: 'apply', revision, requestId: id(), data: op })
    if (cmd.type === 'submit') ui.sent = response
  } else {
    ui.project = change(ui.project, op, ctx())
    ui.dirty = true
  }
  dialog.close()
  if (!ui.project) {
    render()
    toast('已提交')
    return
  }
  if (cmd.type === 'batch') {
    ui.batchId = ui.project.batches.length
    navigate('overview')
  }
  if (!menu(current().plan).some(([k]) => k === ui.tab)) navigate('overview')
  if (['add', 'import'].includes(cmd.type)) {
    const kind = cmd.kind
    navigate({ demands: 'demands', volunteers: 'shifts', hours: 'hours' }[kind])
    if (kind !== 'demands') ui.sheet = kind
    const report = inspect(current(), kind)
    if (report.issues.length) ui.filter = 'issues'
    render(true)
    toast(`已录入 · ${report.ready.length} 条有效，${report.issues.length} 条待核对`)
  } else {
    render()
    toast('操作已记录 · 第 ' + ui.project.revision + ' 版')
  }
}

function save() {
  const p = ui.project
  confirm(
    '保存项目文件',
    html`<b>${p.title} · 第 ${p.revision} 版</b><p>包含 ${p.batches.length} 个批次的完整明细、排班、进度及历史。文件未加密，请存入受控目录，勿在群内发送。</p>
    ${p.sample && html`<div class="warning">这是虚构样例，不能作为正式项目迁入线上。</div>`}`,
    '下载交接文件',
    () => {
      download(
        'VolunKit-' + (p.sample ? '样例' : '项目') + '-v' + p.revision + '-' + Date.now() + '.json',
        JSON.stringify(p),
      )
      ui.dirty = false
      dialog.close()
      render()
      toast('请在下载目录核对文件，确认可恢复后再关闭')
    },
  )
}
async function install(p, tab, dirty) {
  if (site.online) {
    await request({ op: 'install', data: p })
    p = ui.project
  }
  openProject(p, tab, 1, dirty && !site.online)
}
function replace(action) {
  if (!ui.project || site.online || (!ui.dirty && ui.project.sample)) return action()
  confirm(
    '切换项目',
    html`<p>当前项目会从本页移出。${ui.dirty ? '本页仍有未导出的改动，请先取消并保存。' : '请确认已有最新备份。'}</p>${check('ready', '我已保存所需内容，可以切换')}`,
    '继续',
    (data) => {
      ensure(data.ready, 'SAVE', '请先确认已保存所需内容')
      dialog.close()
      return action()
    },
  )
}
function fileOpen() {
  form(
    '打开项目交接文件',
    html`<div class="stack">
    <label class="field">选择 JSON 文件<input type="file" name="project" accept=".json" required></label>
    <p class="small">支持 VolunKit 项目和旧版试算台交接。只打开可信文件，来源与历史须人工核对。Excel 名单请从项目内导入。</p>
  </div>`,
    '检查文件',
    async (data, target) => {
      ensure(data.project.size <= MAX_BYTES, 'SIZE', '交接文件不能超过 16 MB')
      let raw
      try {
        raw = JSON.parse(await data.project.text())
      } catch {
        throw new RuleError('JSON', '无法读取项目文件，请检查 JSON 内容')
      }
      const old = raw?.format === LEGACY
      const p = old
        ? migrate(
            raw,
            { teamKey: teamKey(), team: site.team.brand.team, color: site.team.theme.primary, id: id() },
            ctx(),
          )
        : restore(raw)
      if (!dialog.open || !target.isConnected) return
      confirm(
        '核对项目再继续',
        html`<div><h3>${p.title}</h3><p>${p.team} · ${p.teamKey} · 第 ${p.revision} 版</p></div>
      ${grid(
        ['批次', '有效', '待核对', '已完成'],
        p.batches.map((b) => {
          const r = inspect(b)
          return [b.name, r.ready.length, r.issues.length, r.done]
        }),
      )}
      ${old && html`<div class="note">旧版数据已转换。打开后请重新保存为项目文件。</div>`}
      ${site.online && html`<div class="warning">请确认已停止原端写入并另存备份。本实例不能直接覆盖已有项目。</div>`}`,
        site.online ? '迁入团队服务' : '打开项目',
        () => install(p, 'overview', old),
      )
    },
  )
}
function showLinks() {
  online.links(ui, current(), (data) => request({ op: 'issue', data }))
}
function taskProgress(key) {
  if (ui.project) {
    const b = current(),
      row = inspect(b).ready.find((r) => r.id === +key)
    return progressForm(b.plan, row, mutate)
  }
  const v = ui.remote,
    row = v.rows.find((r) => r.id === +key)
  return progressForm(
    v,
    {
      ...row,
      parties: { confirmer: row.confirmer },
      area: v.area,
      values: { code: row.code, reference: row.reference },
    },
    mutate,
  )
}

function staffing(action, value) {
  const [shiftId, person] = value.split('/').map(Number)
  const b = current()
  const shift = b.shifts.find((s) => s.id === shiftId)
  const target = { shiftId, person }
  if (action === 'staff') {
    const people = choices(b, shift)
    ensure(people.length, 'SHIFT', '没有可用人选，请核对资质、排班冲突或先添加人员')
    return form(
      '安排人员',
      select(
        'person',
        '可用成员',
        people.map((p) => [p.id, p.values.name + ' · ' + p.values.code]),
      ),
      '确认安排',
      (f) => mutate({ type: 'assignShift', shiftId, person: +f.person }),
    )
  }
  const who = b.volunteers[person - 1].values.name
  if (action === 'correctAttendance') {
    const slot = shift.slots.find((p) => p.person === person)
    return form(
      '核实 ' + who + ' 的出勤记录',
      html`<div class="stack">
      <p>${slot.minutes ? '撤回本次核定的 ' + slot.minutes + ' 分钟，保留签到。请重新核定。' : '撤回本次签到，保留岗位安排。'}更正原因将保存在操作记录中。</p>
      ${field('reason', '更正原因', '', { required: true, limit: 80 })}
    </div>`,
      '确认撤回',
      (f) => mutate({ type: action, ...target, reason: f.reason }),
    )
  }
  if (action === 'approve') {
    return form(
      '核定 ' + who + ' 的工时',
      html`<div class="stack">
      ${number('minutes', '实际服务分钟', shift.minutes, 1, shift.minutes)}
      <small>由 ${ui.actor} 核定，已核定的记录不会重复入账。</small>
    </div>`,
      '确认核定',
      (f) => mutate({ type: 'approve', ...target, minutes: +f.minutes }),
    )
  }
  return confirm(
    action === 'checkin' ? '现场签到' : '移出班次',
    html`<p>${shift.start} · ${shift.role} · ${who}</p>`,
    '确认',
    () => mutate({ type: action === 'checkin' ? 'checkin' : 'removeShift', ...target }),
  )
}

const actions = {
  home: () => {
    if (site.online) return ui.role ? refresh() : render()
    ui.home = true
    render(true)
  },
  mode: (key) => {
    ui.home = true
    ui.mode = key
    render(true)
  },
  resume: () => {
    ui.home = false
    render(true)
  },
  help,
  package: savePackage,
  wechat: () => deployForm(ui.project && !ui.project.sample ? ui.project : null),
  open: () => replace(fileOpen),
  save,
  starter: () => starterForm(ui.project, current()),
  try: (key) =>
    replace(() =>
      openProject(
        example(
          site.scenes.find((s) => s.id === key),
          site.team,
          id(),
          ctx(),
        ),
      ),
    ),
  new: (tool) =>
    replace(() =>
      createForm(
        {
          tool,
          project: ui.project,
          teamKey: teamKey(),
          sample: !ui.home && ui.project?.sample ? starter(ui.project, current()) : null,
        },
        (data) => install(create({ ...data, id: id() }, ctx()), tool || 'overview', true),
      ),
    ),
  batch: () => createForm({ batch: current() }, (data) => mutate({ type: 'batch', ...data })),
  brand: () => showBrand(ui.project, mutate),
  actor: () =>
    form(
      '切换经手人',
      field('actor', '团队内部代号', ui.actor, { limit: 48, required: true }),
      '使用代号',
      (f) => {
        ui.actor = label(f.actor, '经手人')
        dialog.close()
        render()
      },
    ),
  settings: () => settings(current(), mutate),
  go: (tab) => {
    navigate(tab)
    render(true)
  },
  zone: (key) => {
    navigate('tasks')
    ui.area = key
    render(true)
  },
  sheet: (key) => {
    ui.sheet = key
    ui.num = 0
    ui.filter = 'all'
    render()
  },
  filter: (key) => {
    ui.filter = key
    ui.num = 0
    render()
  },
  page: (key) => {
    ui.num = Number(key)
    render(true)
  },
  add: (key) => editForm(current(), key, null, 'desk', mutate),
  phone: () => editForm(current(), 'demands', null, 'phone', mutate),
  edit: (key) => editForm(current(), kind(), selected(key), 'desk', mutate),
  exclude: (key) =>
    form(
      '排除记录 · ' + selected(key).values.code,
      html`<div class="stack"><p>原始内容和排除原因会保留。${kind() === 'demands' && current().order ? '本批已统一分配，排除后按固定顺序递补，无法恢复。' : '可在“已排除”中恢复并重新校验。'}</p>
    ${field('reason', '排除原因', '', { required: true, limit: 80, placeholder: '例如 已电话核实重复' })}</div>`,
      '确认排除',
      (f) => mutate({ type: 'exclude', kind: kind(), id: +key, reason: f.reason }),
    ),
  restore: (key) => mutate({ type: 'restore', kind: kind(), id: +key }),
  allocate: () =>
    confirm(
      '统一分配',
      html`<p>系统会按本批策略固定参与顺序。分配后不可再次抽签、调整规则或追加需求。排除无效记录时按原顺序递补。</p>`,
      '确认分配',
      () => mutate({ type: 'allocate' }),
    ),
  import: (key) => importForm(current(), key, preview, mutate),
  export: () => exportForm(ui.project, current()),
  print: () => print(ui.project, current(), filtered(inspect(current()), ui)),
  printArea: (key) =>
    print(
      ui.project,
      current(),
      inspect(current()).ready.filter((r) => r.area === key),
    ),
  printTotals: () => print(ui.project, current(), inspect(current()).ready, true),
  progress: taskProgress,
  assign: (key) =>
    form('分配任务', field('owner', '负责人代号（清空可解除）', selected(key).task.owner), '确认', (f) =>
      mutate({ type: 'assign', id: +key, owner: f.owner }),
    ),
  assignArea: (area) =>
    form(
      '分工 · ' + area,
      html`<div class="stack">
    <p>覆盖本组全部未完成任务的负责人，包括当前筛选未显示的任务。线上协作时，请使用执行人入口对应的代号。</p>
    ${field('owner', '负责人代号（清空可解除）')}</div>`,
      '确认整组分工',
      (f) => mutate({ type: 'assignArea', area, owner: f.owner }),
    ),
  shift: () => shiftForm(current(), mutate),
  editShift: (key) => shiftForm(current(), mutate, current().shifts[+key - 1]),
  suggest: () => {
    const b = current(),
      result = suggest(b)
    ensure(result.additions.length, 'SHIFT', '当前没有符合条件的可补岗位，请检查人员名单与班次要求')
    confirm(
      '核对排班建议',
      html`<p>仅补最低缺口，不更改已有分配。优先安排选择较少的班次，尽量平衡已排时间。</p>
      ${grid(
        ['时间', '岗位', '建议人员'],
        result.additions.map((a) => [
          b.shifts[a.shift - 1].start,
          b.shifts[a.shift - 1].role,
          b.volunteers[a.person - 1].values.name,
        ]),
      )}`,
      '采用建议',
      () => mutate({ type: 'schedule' }),
    )
  },
  copy: (key) => clipboard(announcement(ui.project, current(), key)),
  links: showLinks,
  revoke: (key) =>
    confirm(
      '撤销入口',
      html`<p>持有旧链接的用户将无法继续使用该入口。历史记录保留。</p>`,
      '撤销',
      async () => {
        await request({ op: 'revoke', data: { id: +key } })
        showLinks()
      },
    ),
  refresh,
  logout: clear,
  claim: (key) => mutate({ type: 'claim', id: +key }),
}
for (const action of ['staff', 'checkin', 'unassign', 'approve', 'correctAttendance'])
  actions[action] = (key) => staffing(action, key)
document.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-action]')
  if (!btn || btn.disabled || !Object.hasOwn(actions, btn.dataset.action)) return
  btn.disabled = true
  try {
    await actions[btn.dataset.action](btn.dataset.value)
  } catch (error) {
    failure(error)
  } finally {
    btn.disabled = false
  }
})
app.addEventListener('change', (e) => {
  const { name, value, checked } = e.target
  if (name.startsWith('step-')) {
    ui.checks[+name.slice(5)] = checked
    render()
    app.querySelector('[name="' + name + '"]')?.focus({ preventScroll: true })
  } else if (name === 'batch') {
    ui.batchId = Number(value)
    navigate('overview')
    render(true)
  } else if (name === 'nav') actions.go(value)
  else if (e.target.form?.id === 'task-search' && ['stage', 'area'].includes(name)) {
    ui[name] = value
    ui.num = 0
    render()
  }
})
app.addEventListener('submit', async (e) => {
  e.preventDefault()
  const target = e.target
  const data = Object.fromEntries(new FormData(target))
  const button = target.querySelector('[type=submit]')
  button.disabled = true
  try {
    if (target.id === 'task-search') {
      Object.assign(ui, data, { num: 0 })
      render()
    }
    if (target.id === 'login') {
      online.login(data.key.trim())
      await refresh()
    }
    if (target.id === 'submit') await mutate({ type: 'submit', values: data })
  } catch (error) {
    failure(error)
  } finally {
    button.disabled = false
  }
})
window.addEventListener('beforeunload', (event) => {
  if (ui.dirty && !ui.project?.sample) {
    event.preventDefault()
    event.returnValue = true
  }
})
const printing = document.createElement('div')
printing.id = 'printing'
document.body.appendChild(printing)
window.addEventListener('afterprint', () => printing.replaceChildren())
dialog.addEventListener('close', () => {
  if (!dialog.open) dialog.innerHTML = ''
})
if (!site.online && site.starter) openProject(create({ ...site.starter, id: id() }, ctx()))
else render()
if (site.online) {
  const key = online.fragment()
  if (key) {
    online.login(key)
    refresh().catch(failure)
  }
}
