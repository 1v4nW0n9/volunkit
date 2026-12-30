const { html, icon, button, site } = require('../base')
const { header } = require('./home')
const { line, grid, block, pill, page, select } = require('./parts')
const { localTime } = require('../../core/validate')
const { stages } = require('../../core/service')
const { table, names, sources, status, forms, strategies, normalize } = require('../../core/work/plan')
const { inspect } = require('../../core/work/inspect')
const { balance } = require('./fulfillment')
const { quantified } = require('../../core/work/fulfillment')
const { ledger } = require('../../core/work/shifts')
const { registration, confirmation } = require('../../core/work/opening')
const { roles } = require('../../core/work/access')
const { banner } = require('./transfer')
const { controls } = require('./rehearsal')
const { team } = require('./team')
const { announcement } = require('../../io/reports')

const nav = {
  overview: ['项目概览', 'sprout'],
  demands: ['需求名单', 'users'],
  resources: ['资源汇总', 'sliders'],
  tasks: ['任务与交付', 'check'],
  ...(site.online ? { team: ['成员与交班', 'users'] } : {}),
  shifts: ['志愿者排班', 'calendar'],
  hours: ['工时统计', 'clock'],
  notice: ['通知与答疑', 'bell'],
  history: ['交接记录', 'book'],
}
function menu(plan, role = 'admin') {
  const allowed = { desk: ['overview', 'demands', 'resources', 'tasks', 'notice'], planner: ['shifts'] }
  return Object.entries(nav).filter(
    ([id]) =>
      (!allowed[role] || allowed[role].includes(id)) && (!['shifts', 'hours'].includes(id) || plan[id]),
  )
}
function tabs(choices, current, key) {
  return html`<div class="tabs">${choices.map(([id, label]) => html`<button data-action="${key}" data-value="${id}" aria-pressed="${String(id === current)}">${label}</button>`)}</div>`
}
const compact = (action, text, value, ico, kind = 'light') =>
  button(action, text, kind + ' mini', ico, value)
function empty(title, action) {
  return html`<div class="empty"><p>${title}</p>${action}</div>`
}
function metrics(batch, report) {
  const form = forms[batch.plan.form]
  const entries = [
    ['demands', '有效需求', report.ready.length, '条', '共 ' + report.lines.length + ' 条原始记录'],
    [
      'resources',
      form.metric,
      report.units,
      form.unit,
      form.fields.children
        ? '其中儿童 ' + report.children + ' 人'
        : report.areas.length + ' 个' + batch.plan.areaLabel + '分组',
    ],
    ['issues', '待核对', report.issues.length, '条', report.waiting.length + ' 条候补或待分配'],
    ['tasks', '已完成', report.done, '/ ' + report.ready.length, report.open + ' 条异常待跟进'],
  ]
  return html`<div class="metrics">${entries.map(
    ([
      key,
      title,
      value,
      unit,
      foot,
    ]) => html`<button class="panel metric ${key === 'issues' && value ? 'attention' : ''}" data-action="go" data-value="${key}">
    <span class="flex between">${title}${icon('right', 16)}</span><strong>${value} <span>${unit}</span></strong><small>${foot}</small>
  </button>`,
  )}</div>`
}
function intakeBlocked(ui, b) {
  if (ui.role === 'desk') return ui.remote.intakeBlocked || ''
  return b.plan.opening ? registration(b, site.online ? ui.remote.asOf : Date.now()).reason : ''
}
function quick(ui, b) {
  const reason = intakeBlocked(ui, b)
  if (reason)
    return html`<div class="stack"><small>${reason}</small>${
      ui.role === 'admin' &&
      html`<div class="flex wrap">
    ${button('import', '核对已有表格', 'light', 'upload', 'demands')}
    ${button('add', '补录纸单', 'light', 'plus', 'demands')}</div>`
    }</div>`
  return html`<div class="flex wrap">
    ${button('import', '导入表格', 'primary', 'upload', 'demands')}
    ${button('add', '人工登记', 'light', 'plus', 'demands')}
    ${button('phone', '电话代录', 'light', 'users')}
  </div>`
}
function openingPanel(ui, b) {
  if (!b.plan.opening || ui.role !== 'admin') return ''
  const info = registration(b, site.online ? ui.remote.asOf : Date.now())
  return block(
    '自主登记 · ' + (info.open ? '已开放' : info.reason),
    html`<div class="stack"><p>已排 ${info.assigned} 人次 · 最低 ${info.minimum} 人次 · 逐班缺口 ${info.missing} 人次</p>
 ${(b.approvals || []).map((a) => html`<small>${confirmation[a.step]} · ${a.by} · ${localTime(a.at)}</small>`)}
 ${
   info.next &&
   (site.online
     ? html`<p>请在「成员与交班」邀请登记领队与转发人，两人分别使用个人登录码办理。</p>`
     : html`<div class="flex wrap">${compact('confirmOpening', confirmation[info.next], info.next, 'check', 'primary')}
 <small>离线按纸质记录由两位不同经手人分别确认。请先核对本页的经手人代号。</small></div>`)
 }</div>`,
    info.missing || !info.minimum ? line('go', '核对排班', 'shifts') : '',
  )
}
function summary(ui, b, r) {
  const { plan } = b
  const form = forms[plan.form]
  const shortage = b.shifts.reduce((n, s) => n + Math.max(0, s.minimum - s.slots.length), 0)
  const actions = [
    [r.issues.length, 'issues', '检查重复、缺失等问题', 'alert'],
    [
      r.waiting.length,
      'waiting',
      b.order || plan.strategy === 'queue' ? '查看候补名单' : '检查统一分配',
      'users',
    ],
    [shortage, 'shifts', '补齐班次人手', 'calendar'],
    [r.open, 'followup', '跟进交付异常', 'bell'],
    [r.ready.length - r.done - r.open, 'tasks', '安排和确认任务', 'check'],
  ].filter(([n]) => n)
  return html`<div class="stack">
    ${metrics(b, r)}
    ${r.split && block('分批交付 · 需求 ' + r.split.target + ' ' + form.unit, balance(r.split), line('go', '核对交接', 'tasks'))}
    ${openingPanel(ui, b)}
    ${
      !r.lines.length &&
      html`<div class="panel box launch">
      <div><h2>从第一条需求开始</h2><p>${intakeBlocked(ui, b) ? '请先核对开放条件，已有登记保留。' : '可以上传 Excel、粘贴表格，或直接代录。已有名单会保留。'}</p></div>${quick(ui, b)}</div>`
    }
    <div class="split">
      ${block('接下来要做', actions.length ? html`<div class="queue">${actions.map(([n, key, text, ico]) => html`<button data-action="go" data-value="${key}">${icon(ico, 19)}<span class="grow">${text}</span>${pill(n, key === 'issues' || key === 'followup')}${icon('right', 15)}</button>`)}</div>` : empty(r.lines.length ? '本批暂无待处理事项' : '添加记录后，这里会提示待办。', line('go', '查看需求名单', 'demands')))}
      ${block(
        '分组进度',
        r.areas.length
          ? html`<div class="progress-list">${r.areas.slice(0, 5).map(
              (a) => html`<button data-action="zone" data-value="${a.name}">
        <span class="flex between"><b>${a.name}</b><small>${a.units} ${form.unit} · 完成 ${a.done} / ${a.rows.length}</small></span><progress aria-label="${a.name}已完成" value="${a.done}" max="${a.rows.length}"></progress></button>`,
            )}</div>`
          : empty('有有效需求后可按组安排任务。', ''),
        line('go', '全部', 'tasks'),
      )}
    </div>
    ${block(
      '当前规则',
      html`<div class="flex wrap rule-pills">${[
        form.name,
        strategies[plan.strategy],
        plan.limit ? '全批上限 ' + plan.limit + ' ' + form.unit : '总量不限',
        plan.children ? '儿童 ' + plan.children + ' 人' : '',
        plan.perAccount ? '每户或每位 ' + plan.perAccount + ' ' + form.unit : '',
        plan.roster.length ? '名册 ' + plan.roster.length + ' 人' : '',
        plan.shifts ? '排班' : '',
        plan.hours ? '核定工时' : '',
      ]
        .filter(Boolean)
        .map((t) => html`<span class="chip">${t}</span>`)}</div>
      ${(plan.from || plan.until) && html`<small>登记时间 ${plan.from || '即日起'} 至 ${plan.until || '另行通知'}（北京时间）</small>`}
      ${plan.notice && html`<p class="small">${plan.notice}</p>`}`,
      ui.role === 'admin' && !b.order ? line('settings', '调整规则') : '',
    )}
  </div>`
}
function tableControls(kind) {
  return html`<div class="flex wrap">${compact('import', '导入表格', kind, 'upload')}${compact('add', '新增记录', kind, 'plus', 'primary')}</div>`
}
function records(ui, b, kind, r = inspect(b, kind)) {
  const frozen = kind === 'demands' && b.order
  const spec = table(b.plan, kind)
  const filters = [
    ['all', '全部 ' + r.lines.length],
    ['ready', '有效 ' + r.ready.length],
    ['issues', '待核对 ' + r.issues.length],
    ...(kind === 'demands' ? [['waiting', '候补 / 待分配 ' + r.waiting.length]] : []),
    ['removed', '已排除 ' + r.removed.length],
  ]
  const rows = ui.filter === 'all' ? r.lines : r[ui.filter]
  const body = html`<div class="stack">
    ${tabs(filters, ui.filter, 'filter')}
    ${kind === 'demands' && !frozen && ui.role === 'admin' && r.removed.some((r) => r.source === 'self') && compact('purge', '清理已排除的自主登记', 'excluded')}
    ${
      kind === 'demands' &&
      b.plan.strategy !== 'queue' &&
      html`<div class="note flex between wrap">
      ${b.order ? '本次分配顺序已固定' : strategies[b.plan.strategy] + ' · ' + b.plan.until + ' 截止（北京时间）'}
      ${!b.order && ui.role === 'admin' && compact('allocate', '统一分配', null, 'switch', 'primary')}</div>`
    }
    ${
      kind === 'demands' &&
      b.order &&
      b.plan.strategy === 'lottery' &&
      html`<details><summary>复核抽签顺序</summary>
      <p>${b.draws ? '按原行号从小到大排列，从末位向前，与序列指向的位置交换（位置从 0 开始）。' : '旧版记录仅保留最终顺序。'}</p>
      ${b.draws && html`<p>抽取位置 · ${b.draws.join('、') || '仅一条记录'}</p>`}<p>最终行号 · ${b.order.join('、')}</p></details>`
    }
    ${page(rows, ui.num, (slice) =>
      grid(
        ['来源与编号', '记录内容', '校验结果', '操作'],
        slice.map((row) => {
          const f = row.values
          const summary = Object.keys(spec.fields)
            .filter((k) => k !== 'code' && f[k])
            .map((k) => spec.fields[k] + ' ' + f[k])
            .join(' · ')
          return [
            html`<b>${f.code || '未填编号'}</b><small>${sources[row.source]} ${row.line ? '· 行 ' + row.line : '#' + row.id}</small>`,
            html`<div class="record-text">${summary || '未填写'}</div>`,
            row.excluded || row.errors.length || row.wait
              ? html`<span class="flag">${row.excluded || row.errors.join('、') || row.wait}</span>`
              : pill('通过'),
            row.movements
              ? '分批交接中，保留原记录'
              : row.excluded
                ? frozen
                  ? '已固定'
                  : html`<div class="flex wrap">${compact('restore', '恢复', row.id)}${ui.role === 'admin' && row.source === 'self' && line('purge', '清理', row.id, null)}</div>`
                : ui.role === 'desk' && (row.task.owner || row.task.stage !== 'pending')
                  ? '已分工，请联系管理员更正'
                  : html`<div class="flex wrap">${!frozen && compact('edit', '核对', row.id, 'edit')}${line('exclude', '排除', row.id, null)}${!frozen && ui.role === 'admin' && row.source === 'self' && !row.task.owner && row.task.stage === 'pending' && line('purge', '清理', row.id, null)}</div>`,
          ]
        }),
        '当前分类没有记录',
      ),
    )}
    </div>`
  return block(
    names[kind],
    body,
    frozen
      ? '仅可排除无效记录'
      : kind === 'demands' && intakeBlocked(ui, b)
        ? '暂停新增'
        : tableControls(kind),
  )
}
function limits(ui, b, r) {
  const { plan } = b
  const form = forms[plan.form]
  const rows = r.resources.map((x) => [x.name, x.lines, x.units + form.unit])
  if (form.fields.children) rows.push(['其中儿童', r.ready.length, r.children + ' 人'])
  return html`<div class="stack">
    ${block(
      '有效资源 · ' + r.units + ' ' + form.unit,
      html`<div class="stack"><small>未计入 ${r.issues.length} 条待核对、${r.waiting.length} 条候补或待分配和 ${r.removed.length} 条已排除记录。</small>
    ${grid(['资源', '有效记录', '用量'], rows, '尚无有效需求')}</div>`,
      html`<div class="flex wrap">${compact('printTotals', '打印汇总', null, 'note')}${ui.role === 'admin' && compact('export', '导出报表', null, 'download', 'primary')}</div>`,
    )}
    ${block(
      plan.areaLabel + '明细',
      page(r.areas, ui.num, (areas) =>
        grid(
          [plan.areaLabel, '资源明细', '合计', '任务'],
          areas.map((a) => [
            a.name,
            a.resources.map((x) => x.name + ' × ' + x.units).join('、'),
            a.units + form.unit,
            html`<div class="flex wrap">${line('zone', '安排', a.name, null)}${compact('printArea', '打印', a.name, 'note')}</div>`,
          ]),
        ),
      ),
    )}
  </div>`
}
function filtered(r, ui) {
  return r.ready.filter(
    (row) =>
      (!ui.area || row.area === ui.area) &&
      (!ui.stage || (ui.stage === 'open' ? row.task.stage !== 'done' : row.task.stage === ui.stage)) &&
      (!ui.search || normalize(Object.values(row.values).join(' ')).includes(normalize(ui.search))),
  )
}
function tasks(ui, b, r) {
  const { plan } = b
  const rows = filtered(r, ui)
  return block(
    '任务与交付',
    html`<div class="stack">
    <form class="filters" id="task-search">
      ${select('area', plan.areaLabel, [['', '全部分组'], ...r.areas.map((a) => a.name)], ui.area)}
      ${select('stage', '进度', [['', '全部进度'], ['open', '未完成'], ...stages.map((s) => [s, status(plan, s)])], ui.stage)}
      <label class="field grow">查找<input type="search" placeholder="编号或代号" name="search" value="${ui.search}"></label>
      <button class="button soft" type="submit">查找</button>
    </form>
    <div class="flex between wrap"><small>共 ${rows.length} 条 · 打印含当前筛选的所有页</small>${ui.area && compact('assignArea', '整组分工', ui.area, 'users')}</div>
    ${page(rows, ui.num, (slice) =>
      grid(
        ['编号与分组', '任务内容', '经手岗与进度', '操作'],
        slice.map((row) => [
          html`<b>${row.values.code}</b><small>${row.area} · ${row.values.reference}</small>`,
          html`${row.resource} × ${row.units} ${row.values.method}
        <small>通知 ${row.parties.notify || '现场核实'} · 确认 ${row.parties.confirmer || '现场核实'}</small>`,
          html`${pill(row.split && row.task.stage !== 'done' ? '分批交付中' : status(plan, row.task.stage), row.task.stage === 'issue')}
          ${
            row.split
              ? balance(row.split)
              : html`<small>${row.task.owner || '待分工'} ${row.task.delivery?.note}</small>
          ${quantified(plan) && row.task.stage === 'done' && html`<small>${row.task.delivery.received ? '已收 ' + row.task.delivery.received : '历史整单未核量'}</small>`}`
          }`,
          html`<div class="flex wrap">${!row.split && row.task.stage !== 'done' && line('assign', '分工', row.id, null)}
          ${!row.split && (ui.role === 'admin' || row.task.stage !== 'done') && compact('progress', '登记', row.id, 'edit')}
          ${ui.role === 'admin' && quantified(plan) && (row.split || !row.task.delivery) && compact('split', row.task.stage === 'done' ? '交接明细' : '分批办理', row.id, 'switch')}</div>`,
        ]),
        '没有符合筛选条件的有效任务',
      ),
    )}
    </div>`,
    compact('print', '分组打印', null, 'note', 'primary'),
  )
}

function shifts(ui, b) {
  const toolbar = tabs(
    [
      ['schedule', '班次安排'],
      ['volunteers', '可用人员 ' + b.volunteers.length],
    ],
    ui.sheet,
    'sheet',
  )
  if (ui.sheet === 'volunteers')
    return html`<div class="stack">${toolbar}${records(ui, b, 'volunteers')}</div>`
  return html`<div class="stack">${toolbar}
    <div class="panel box flex wrap between"><div><h2>安排班次</h2><p class="small">现场签到从开班前 30 分钟到计划结束前。漏签请核实后补录。</p></div>
      <div class="flex wrap">${compact('import', '导入人员', 'volunteers', 'upload')}${compact('shift', '新增班次', null, 'plus', 'primary')}${compact('suggest', '排班建议', null, 'switch')}</div></div>
    ${!b.shifts.length && empty('还没有班次。可为不同岗位、区域、时间段分别设班。', line('shift', '新增班次'))}
    ${b.shifts.map((s) =>
      block(
        s.role + (s.area ? ' · ' + s.area : ''),
        html`<div class="stack">
      <small>${s.start} · ${s.minutes} 分钟 · ${s.slots.length} 人已安排 · 需要 ${s.minimum} 至 ${s.maximum} 人 · ${s.requires ? '需 ' + s.requires : '不限资质'}</small>
      ${grid(
        ['成员', '出勤', '处理'],
        s.slots.map((p) => {
          const member = b.volunteers[p.person - 1].values
          const ids = s.id + '/' + p.person
          return [
            member.name + ' · ' + member.code,
            p.checkedAt
              ? html`${localTime(p.checkedAt)} 已签到${p.attendance?.method === 'paper' && html`<small>${p.attendance.by} 于 ${localTime(p.attendance.recordedAt)} 补录 · ${p.attendance.reason}</small>`}`
              : '待签到',
            b.volunteers[p.person - 1].source === 'activity'
              ? p.minutes
                ? pill(p.minutes + ' 分钟')
                : '请在原活动办理'
              : p.checkedAt
                ? html`<div class="flex wrap">${p.minutes ? pill(p.minutes + ' 分钟') : b.plan.hours ? compact('approve', '核定分钟', ids, 'clock') : '仅出勤'}
            ${ui.role === 'admin' && b.volunteers[p.person - 1].source !== 'activity' && line('correctAttendance', p.minutes ? '撤回核定' : '撤回签到', ids, null)}</div>`
                : html`<div class="flex wrap">${line('unassign', '移出', ids, null)}${compact('checkin', '登记签到', ids, 'check')}${line('backfill', '纸质补录', ids, null)}</div>`,
          ]
        }),
        '等待安排志愿者',
      )}
    </div>`,
        html`<div class="flex wrap">${!s.slots.some((p) => p.checkedAt) && line('editShift', '调整班次', s.id, 'edit')}${s.slots.length < s.maximum ? compact('staff', '安排人员', s.id, 'plus') : '已满'}</div>`,
      ),
    )}
  </div>`
}
function hours(ui, b) {
  const result = ledger(b)
  const toolbar = tabs(
    [
      ['summary', '工时汇总'],
      ['hours', '历史核定 ' + b.hours.length],
    ],
    ui.sheet,
    'sheet',
  )
  return html`<div class="stack">${toolbar}
    ${
      ui.sheet === 'hours'
        ? records(ui, b, 'hours')
        : html`${block(
            '已核定 ' + result.minutes + ' 分钟',
            html`<div class="stack">
      <small>本批已排班签到且核定的记录，加上核对通过的历史工时。同一人请始终使用同一成员编号，勿重复导入本批数据。</small>
      ${page(result.persons, ui.num, (slice) =>
        grid(
          ['成员编号或代号', '服务人次', '分钟', '小时'],
          slice.map((s) => [s.name, s.count, s.minutes, +(s.minutes / 60).toFixed(2)]),
          '尚无有效核定记录',
        ),
      )}
    </div>`,
            compact('import', '导入历史工时', 'hours', 'upload', 'primary'),
          )}
    ${inspect(b, 'hours').issues.length > 0 && html`<div class="warning">历史工时中有待核对项。 ${line('sheet', '查看明细', 'hours')}</div>`}`
    }
  </div>`
}
function notices(ui, b) {
  return html`<div class="stack">${['public', 'recruit'].map((kind) => {
    const text = announcement(ui.project, b, kind)
    return block(
      kind === 'public' ? '报名须知与常见问答' : '补招文案',
      html`<div class="stack"><div class="message-copy">${text}</div>
      <small>请核对时间、服务范围和人数后自行发送。文案不含名单和入口凭据。</small></div>`,
      compact('copy', '复制文案', kind, 'copy'),
    )
  })}</div>`
}
function history(ui, b) {
  const { audit, legacyEvents } = ui.project
  const items = audit.flatMap((e, i) => (e.batchId === b.id ? [{ ...e, version: i + 1 }] : [])).reverse()
  return html`<div class="stack">
    ${block(
      '交接与迁移',
      html`<div class="stack"><p>当前项目共 ${ui.project.batches.length} 批。保存项目文件会带走规则、所有批次、明细、排班、核定记录和进度。换端前先停止原端写入。</p>
      <div class="flex wrap">${button('save', '保存项目', 'primary', 'download')}
      ${button('transfer', '迁移项目', 'light', 'switch')}
      ${button('method', '给其他团队复制规则', 'light', 'copy')}
      ${button('useMethod', '从模板增加批次', 'light', 'plus')}
      ${!site.online && html`${!ui.project.sample && button('starter', '本队复用空白工具', 'light', 'download')}${button('mode', '准备在线协作', 'light', 'users', 'web')}${button('mode', '准备独立小程序', 'light', 'code', 'wechat')}`}</div>
      <small>明文文件只交给受权人。新环境需重新授权成员。离线经手人是手填代号，记录不构成身份认证。</small></div>`,
    )}
    ${block(
      '本批操作记录',
      page(items, ui.num, (rows) =>
        grid(
          ['项目版本', '记录时间', '经手人', '操作'],
          rows.map((r) => [r.version, localTime(r.at), r.by, r.message]),
        ),
      ),
    )}
    ${!!legacyEvents.length && block('旧版交接记录', html`<details><summary>共 ${legacyEvents.length} 条</summary>${legacyEvents.map((e) => html`<p>${e}</p>`)}</details>`)}
  </div>`
}

function board(ui, b) {
  const p = ui.project
  const admin = ui.role === 'admin'
  const r = inspect(b)
  const tab = ui.tab
  const content = {
    overview: () => summary(ui, b, r),
    demands: () => records(ui, b, 'demands', r),
    resources: () => limits(ui, b, r),
    tasks: () => tasks(ui, b, r),
    team: () => team(ui, b, r),
    shifts: () => shifts(ui, b),
    hours: () => hours(ui, b),
    notice: () => notices(ui, b),
    history: () => history(ui, b),
  }
  return html`${header(html`
    ${
      ui.exercise
        ? controls()
        : site.online
          ? html`${button('refresh', '刷新', 'link', 'reset')}${admin && button('links', '协作入口', 'light', 'users')}${button('logout', '退出', 'link')}`
          : html`${button('home', '首页', 'link', 'back')}${button('open', '打开项目', 'light', 'upload')}`
    }
    ${admin && button('save', '保存项目', 'primary', 'download')}`)}
  <div class="frame work">
    <aside class="sidebar">
      <div class="project-title"><div class="flex"><span class="dot" style="background:${p.color}"></span><small>${p.team}</small></div>
      <h2>${p.title}</h2>${admin && line('brand', '项目设置', null, 'edit')}</div>
      <nav aria-label="项目功能">${menu(b.plan, ui.role).map(([id, [label, ico]]) => html`<button data-action="go" data-value="${id}" aria-pressed="${String(id === tab)}">${icon(ico, 19)}${label}${id === 'demands' && !!r.issues.length && pill(r.issues.length, true)}</button>`)}</nav>
      <div class="side-help">${line('help', '使用指南', null, 'help')}<small>VolunKit · ${site.version}</small></div>
    </aside>
    <main class="stack workspace">
      <div class="flex between wrap context">
        <div class="flex wrap">
          ${p.sample || ui.exercise ? pill('虚构样例', true) : pill(site.online ? '在线协作' : '本机离线')}
          ${p.sample ? html`${line('rehearse', '体验多人协作', null, 'users')}${line('new', '新建正式项目')}` : html`<small>第 ${p.revision} 版</small>`}
          ${site.online || ui.exercise ? html`<small>${ui.actor}${!admin && ' · ' + roles[ui.role]}</small>` : line('actor', '经手人 · ' + ui.actor, null, 'edit')}
        </div>
        <div class="flex wrap">
          ${p.batches.length > 1 && html`<select aria-label="选择批次" name="batch">${p.batches.map((x) => html`<option value="${x.id}" ${x.id === b.id && html`selected`}>${x.name}</option>`)}</select>`}
          ${admin && line('batch', '新批次', null, 'plus')}
          ${admin && !b.order && line('settings', '批次规则', null, 'sliders')}
          ${admin && line('transfer', '迁移项目', null, 'switch')}
        </div>
      </div>
      ${admin && banner(ui)}
      <div class="work-head flex between wrap">
        <div class="grow"><h1>${b.name}</h1>
          <small data-sync role="status">${ui.exercise ? '本页角色演练 · 操作只更新虚构样例' : site.online ? '已连接团队服务器 · 自动更新中' : ui.dirty ? '本页有未导出的改动，请及时保存项目' : '仅在当前页面处理，关闭前请保存项目'}</small>
        </div>
        <div class="flex wrap">${!b.order && ['overview', 'demands'].includes(tab) && (!!r.lines.length || (tab === 'demands' && intakeBlocked(ui, b))) && quick(ui, b)}
          ${admin && !['resources', 'history', 'team'].includes(tab) && button('export', '导出', 'light', 'download')}
        </div>
      </div>
      <div class="mobile-nav">${select(
        'nav',
        '项目功能',
        menu(b.plan, ui.role).map(([id, [label]]) => [id, label]),
        ui.tab,
      )}</div>
      ${content[tab]()}
    </main>
  </div>`
}
module.exports = { board, menu, filtered, intakeBlocked }
