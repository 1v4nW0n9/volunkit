const { html, site, app, dialog, toast, download, clipboard } = require('./base')
const { field, number, date, select, form, grid, failure, check } = require('./kit/parts')
const { home, help, savePackage, deployForm, starterForm } = require('./kit/home')
const { shareMethod, complete, bindMethod, importMethod } = require('./kit/template')
const { FORMAT: METHOD } = require('../core/work/template')
const { starter } = require('../io/deployment')
const { board, menu, filtered, intakeBlocked } = require('./kit/board')
const { showBrand, createForm, settings, editForm, shiftForm, progressForm } = require('./kit/editor')
const { importForm, exportForm, print } = require('./kit/files')
const online = require('./kit/online')
const { movementForm } = require('./kit/fulfillment')
const { handover } = require('./kit/team')
const { ensure, RuleError } = require('../core/validate')
const { label } = require('../core/service')
const { LIMIT, MAX_HOPS, FORMAT: TRANSFER } = require('../core/work/transfer')
const migration = require('./kit/transfer')
const { create, change, batchOf, identity } = require('../core/work/project')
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
  if (!ui.project && (site.online || ui.exercise)) app.innerHTML = String(online.gate(ui))
  else if (ui.home || !ui.project) app.innerHTML = String(home(ui))
  else if (ui.travel?.pending) app.innerHTML = String(migration.paused(ui))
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
function openProject(p, tab = 'overview', batchId = 1, dirty = false, travel = null) {
  if (!site.online) ui.travel = travel
  Object.assign(ui, { home: false, project: p, batchId, dirty })
  navigate(menu(current().plan).some(([t]) => t === tab) ? tab : 'overview')
  dialog.close()
  render(true)
}
function clear() {
  login('')
  Object.assign(ui, {
    project: null,
    remote: null,
    role: '',
    actor: '',
    sent: null,
    links: [],
    batchId: 1,
    travel: null,
    cursor: 0,
  })
  navigate('overview')
  document.getElementById('printing')?.replaceChildren()
  dialog.close()
  dialog.innerHTML = ''
  render(true)
}
function adopt(reply) {
  const v = reply.view
  Object.assign(ui, {
    role: v.role,
    actor: v.actor,
    project: v.project ?? null,
    links: v.links ?? [],
    remote: v,
    home: false,
    cursor: reply.cursor,
    travel: v.travel ?? null,
  })
  if (ui.project) {
    if (!ui.project.batches.some((b) => b.id === ui.batchId)) ui.batchId = ui.project.batches[0].id
    const available = menu(current().plan, ui.role)
    if (!available.some(([id]) => id === ui.tab)) navigate(available[0][0])
  }
}
const { request, refresh, login, logout, start } = require('./kit/session').connect(ui, {
  adopt,
  clear,
  render,
})
function confirm(title, description, submit, handler) {
  form(title, html`<div class="stack">${description}</div>`, submit, handler)
}
function preview(cmd) {
  // This throwaway preview still has to classify identical and conflicting
  // rows. Committing new rows requires the administrator's own evidence.
  const paper =
    cmd.type === 'import' && cmd.kind === 'demands' && ui.role === 'admin' && current().plan.opening
  const trial = paper ? { ...cmd, paperReason: '本机预览' } : cmd
  return batchOf(change(ui.project, { batchId: ui.batchId, ...trial }, ctx()), ui.batchId)
}
async function mutate(cmd) {
  ensure(!ui.travel?.pending, 'FROZEN', '项目已暂停写入')
  if (cmd.kind === 'demands' && ['add', 'import'].includes(cmd.type) && !cmd.paperReason) {
    const reason = intakeBlocked(ui, current())
    if (reason) {
      ensure(
        ui.role === 'admin' && (cmd.type === 'import' || cmd.source === 'paper'),
        'WINDOW',
        reason + '。仅管理员可补录已有纸单或表格',
      )
      const { revision, id: projectId } = ui.project,
        batchId = ui.batchId
      return confirm(
        '核对原登记依据',
        html`<p>${reason}。仅可补录已受理的记录，补录会占用名额。此次操作不会开放新登记。</p>
        ${field('paperReason', '补录原因与依据', '', { limit: 80, required: true, placeholder: '例如 现场已受理的纸单' })}`,
        '确认补录',
        (data) => {
          ensure(
            ui.project?.id === projectId && ui.project.revision === revision && ui.batchId === batchId,
            'STALE',
            '名单已变化，请重新核对',
          )
          return mutate({ ...cmd, paperReason: label(data.paperReason, '补录原因与依据', 80) })
        },
      )
    }
  }
  if (cmd.kind === 'demands' && ['edit', 'restore'].includes(cmd.type) && !cmd.confirmDisplacement) {
    try {
      preview(cmd)
    } catch (error) {
      if (error.code !== 'DISPLACES') throw error
      const version = ui.project.revision,
        batchId = ui.batchId
      return confirm('确认候补变化', html`<p>${error.message}</p>`, '确认调整', () => {
        ensure(
          version === ui.project.revision && batchId === ui.batchId,
          'STALE',
          '名单已变化，请重新核对',
        )
        return mutate({ ...cmd, confirmDisplacement: true })
      })
    }
  }
  const op = ui.project ? { ...cmd, batchId: ui.batchId } : cmd
  if (ui.exercise) exercise.write(op)
  else if (site.online) {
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
  const available = menu(current().plan, ui.role)
  if (!available.some(([k]) => k === ui.tab)) navigate(available[0][0])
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
  ensure(ui.role === 'admin', 'ACCESS', '只有管理员可以保存项目')
  const p = ui.project
  const full = !site.online && ui.travel?.trail?.length >= MAX_HOPS
  confirm(
    '保存项目文件',
    html`<b>${p.title} · 第 ${p.revision} 版</b><p>包含 ${p.batches.length} 个批次的完整明细、排班、进度及历史。文件未加密，请存入受控目录，勿在群内发送。</p>
    ${
      p.sample
        ? html`<div class="warning">这是虚构样例，不能作为正式项目迁入线上。</div>`
        : site.online
          ? html`<div class="note">这是独立备份。切换工作端并保留回迁路径，请使用「迁移项目」。</div>`
          : full
            ? html`<div class="warning">已达 ${MAX_HOPS} 次交接上限。本次只保存普通备份，含项目明细和操作记录，不再包含交接路径。可在空实例恢复，无法接回已暂停的来源端。</div>`
            : ui.travel?.trail?.length
              ? html`<div class="note">本次保存将保留离线交接路径。切换到网页或微信时请使用「迁移项目」。</div>`
              : ''
    }`,
    full ? '下载普通备份' : '下载交接文件',
    async () => {
      const file = !full && !site.online && ui.travel?.trail?.length ? await migration.backup(ui) : p
      download(
        'VolunKit-' + (p.sample ? '样例' : '项目') + '-v' + p.revision + '-' + Date.now() + '.json',
        JSON.stringify(file),
      )
      ui.dirty = false
      dialog.close()
      render()
      toast('请在下载目录核对文件，确认可恢复后再关闭')
    },
  )
}
async function install(p, tab, dirty, raw = p, travel = null) {
  if (site.online) {
    await request({ op: 'install', data: raw })
    p = ui.project
  }
  openProject(p, tab, 1, dirty && !site.online, travel)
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
    '打开项目或协作模板',
    html`<div class="stack">
    <label class="field">选择 JSON 文件<input type="file" name="project" accept=".json" required></label>
    <p class="small">支持协作模板、带校验的迁移文件、项目备份和旧版试算台交接。请仅打开可信文件，Excel 名单从项目内导入。</p>
  </div>`,
    '检查文件',
    async (data, target) => {
      ensure(data.project.size <= LIMIT, 'SIZE', '交接文件过大，项目内容不能超过 16 MB')
      let raw
      try {
        raw = JSON.parse(await data.project.text())
      } catch {
        throw new RuleError('JSON', '无法读取项目文件，请检查 JSON 内容')
      }
      const old = raw?.format === LEGACY
      const moving = raw?.format === TRANSFER
      const returning = !!ui.travel?.pending
      ensure(!returning || moving, 'BRANCH', '请使用由接收端迁回的文件，普通备份无法接回')
      if (raw?.format === METHOD) {
        if (!dialog.open || !target.isConnected) return
        return bindMethod(raw, (input) =>
          install(create({ ...input, id: id() }, ctx()), 'overview', true),
        )
      }
      const next = moving ? await migration.examine(raw, ui, request) : null
      const p = next
        ? next.project
        : old
          ? migrate(
              raw,
              {
                teamKey: teamKey(),
                team: site.team.brand.team,
                color: site.team.theme.primary,
                id: id(),
              },
              ctx(),
            )
          : restore(raw)
      if (site.online && !moving) await request({ op: 'preflight', data: p })
      if (!dialog.open || !target.isConnected) return
      form(
        '核对项目再继续',
        html`<div class="stack">
      ${migration.report(p, returning ? ui.project : null)}
      ${moving && migration.details(raw)}
      ${next?.paused && html`<div class="warning">这是从离线端迁出的文件。仅能在本页恢复暂停状态，用于接回后续更新。</div>`}
      ${old && html`<div class="note">旧版数据已转换。打开后请重新保存为项目文件。</div>`}
      ${site.online && html`<div class="warning">请确认原端已停止写入并另存备份，接收后请重新分配权限。</div>`}
      ${moving && check('verified', '已核实交接来源、项目编号和各批次数据')}
      </div>`,
        returning
          ? '接回项目'
          : next?.paused
            ? '恢复暂停状态'
            : site.online
              ? '迁入团队服务'
              : '打开项目',
        (f) => {
          ensure(!moving || f.verified, 'CHECK', '请先核实交接信息')
          return install(p, 'overview', old, moving ? raw : p, next?.travel)
        },
        true,
      )
    },
  )
}
function showLinks() {
  render()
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
  if (action === 'backfill')
    return form(
      '补录 ' + who + ' 的签到',
      html`<div class="stack"><p>${shift.start} · ${shift.role}。请对照纸质签到表，实际到场须在开班前 30 分钟至计划结束前。录入时间另外保存。</p>
    ${date('actual', '实际到场时间（北京时间）', shift.start)}
    ${field('reason', '补录原因与依据', '', { limit: 80, required: true })}</div>`,
      '确认补录',
      (f) =>
        mutate({ type: 'backfill', ...target, actual: f.actual.replace('T', ' '), reason: f.reason }),
    )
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

const exercise = require('./kit/rehearsal').rehearsal(ui, adopt, navigate, render, id)
const actions = {
  ...migration.transferActions(ui, request, render, fileOpen),
  rehearse: exercise.choose,
  endRole: exercise.leave,
  home: () => {
    if (ui.exercise) exercise.leave()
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
  method: () => shareMethod(current()),
  useMethod: () => importMethod(ui.project, (data) => mutate({ type: 'batch', ...data })),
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
  add: (key) =>
    editForm(
      current(),
      key,
      null,
      key === 'demands' && intakeBlocked(ui, current()) ? 'paper' : 'desk',
      mutate,
    ),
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
  purge: (key) => {
    const ids = current()
      .demands.filter(
        (row) =>
          row.source === 'self' &&
          !row.task.owner &&
          row.task.stage === 'pending' &&
          (key === 'excluded' ? row.excluded : row.id === Number(key)),
      )
      .map((row) => row.id)
    return confirm(
      '永久清理自主登记',
      html`<p>将从本批清理 ${ids.length} 条未分工的自主登记，删除内容与原始值，保留行号和清理记录。无法恢复，已分发的文件和备份不会改变。入口总量不会重置。</p>`,
      '确认清理',
      () => mutate({ type: 'purge', ids }),
    )
  },
  restore: (key) => mutate({ type: 'restore', kind: kind(), id: +key }),
  confirmOpening: (step) =>
    confirm(
      step === 'leader' ? '领队确认排班' : '转发人启用登记',
      html`<p>请核对班次、人员与时间。将以 ${ui.actor} 记录此次确认。开放时间仍受登记窗口限制。</p>`,
      '确认办理',
      () =>
        mutate({ type: 'confirmOpening', step, batchId: ui.project ? ui.batchId : ui.remote.batchId }),
    ),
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
  split: (key) =>
    movementForm(
      ui.project
        ? inspect(current()).ready.find((r) => r.id === +key)
        : ui.remote.rows.find((r) => r.id === +key),
      ui,
      mutate,
    ),
  assign: (key) =>
    form('分配任务', field('owner', '负责人代号（清空可解除）', selected(key).task.owner), '确认', (f) =>
      mutate({ type: 'assign', id: +key, owner: f.owner }),
    ),
  assignArea: (area) =>
    form(
      '分工 · ' + area,
      html`<div class="stack">
    <p>覆盖本组全部未完成的整单任务，包括当前筛选未显示的任务。分批交接另行办理。线上协作时，请使用执行人入口对应的代号。</p>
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
  handover: (key) => handover(ui, current(), key, mutate),
  links: async () => {
    await request({ op: 'view' })
    showLinks()
  },
  security: () => online.security(ui),
  activate: async () => {
    const result = await request({ op: 'activate' })
    render()
    online.showKey(result.secret)
  },
  revise: (key) =>
    online.revise(
      ui,
      current(),
      ui.links.find((g) => g.id === +key),
      async (data) => {
        await request({ op: 'revise', data })
        showLinks()
      },
    ),
  resetMember: (key) => {
    const member = ui.links.find((g) => g.id === +key)
    confirm(
      '重发一次性邀请',
      html`<p>${member.actor} 的登录码和所有旧会话会立即失效。新邀请最长有效 24 小时，成员原到期时间保留。</p>`,
      '重发邀请',
      async () => {
        const result = await request({ op: 'reset', data: { id: +key } })
        online.showInvitation(result.secret, member, true)
      },
    )
  },
  review: (key) => {
    const { rows, batchId } = ui.remote
    const row = rows.find((r) => r.shiftId + '/' + r.person === key)
    return form(
      '核定 ' + row.name + ' 的工时',
      html`<div class="stack">
    <p>${row.start} · ${row.role} · 核定人 ${ui.actor}</p>
    ${number('minutes', '实际服务分钟', row.maximum, 1, row.maximum)}
    <small>如需更正已核定的记录，请联系项目管理员。</small></div>`,
      '确认核定',
      (f) =>
        mutate({
          type: 'approve',
          batchId,
          shiftId: row.shiftId,
          person: row.person,
          minutes: +f.minutes,
        }),
    )
  },
  revoke: (key) =>
    confirm(
      '撤销入口',
      html`<p>${ui.links.find((g) => g.id === +key)?.actor} 的原入口和已登录会话将失效。历史记录和任务分工保留，可从「成员与交班」移交未完成任务。</p>`,
      '撤销',
      async () => {
        await request({ op: 'revoke', data: { id: +key } })
        if (ui.tab === 'team') {
          dialog.close()
          render()
        } else showLinks()
      },
    ),
  refresh: () => refresh(),
  logout,
  claim: (key) => mutate({ type: 'claim', id: +key }),
}
for (const action of ['staff', 'checkin', 'backfill', 'unassign', 'approve', 'correctAttendance'])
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
      login(data.key.trim())
      await refresh('signin')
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
if (!site.online && site.starter) {
  const seed = site.starter
  if (seed.restricted || (seed.strategy && seed.strategy !== 'queue')) {
    render()
    complete(seed, identity(seed), (input) =>
      openProject(create({ ...input, id: id() }, ctx()), 'overview', 1, true),
    )
  } else openProject(create({ ...seed, id: id() }, ctx()))
} else render()
if (site.online) start().catch(failure)
