const { html, icon, button, site, modal } = require('../base')
const { line, check, field, form } = require('./parts')
const { gunzipSync, strFromU8 } = require('fflate')
const { download, toast, dialog } = require('../base')
const { wechat, configure, decode, fillShell, starter } = require('../../io/deployment')
const { ensure, RuleError } = require('../../core/validate')
const { forms, strategies } = require('../../core/work/plan')
const modes = [
  ['try', '立即体验', '虚构样例，打开就能试', 'sprout'],
  ['local', '离线工具', '用自己的表格开始', 'download'],
  ['web', '在线协作', '团队自建，共享进度', 'users'],
  ['wechat', '微信小程序', '独立部署，长期运营', 'code'],
]
const tools = [
  ['demands', '名单检查', '找出重复与缺失，保留原始行', 'users'],
  ['shifts', '志愿者排班', '按资质和可用时间安排人手', 'calendar'],
  ['hours', '工时统计', '按人汇总已签到、已核定的分钟', 'clock'],
  ['resources', '资源计算', '核对名额、物资与分组用量', 'sliders'],
  ['tasks', '任务与交付', '指派任务，打印分组单并登记回执', 'check'],
  ['notice', '通知生成', '生成报名须知、常见问答与补招文案', 'bell'],
]
const questions = [
  ['团队已持有小程序账号', '确认管理员、主体、服务类目和开发权限。'],
  ['已准备独立云环境', '核对小程序关联、数据库类型、访问权限和预算。'],
  ['已获得本机开发授权', '使用团队自己的开发者工具，不在网页提交密钥。'],
  ['已部署并通过双机测试', '检查云函数、成员授权、重复请求和备份恢复。'],
  ['已核实正式使用条件', '按实际用途核对备案、隐私告知与数据处理规则。'],
  ['已审核并正式发布', '确认微信后台的版本、访问人群和入口。'],
]
const nextSteps = [
  '可先用离线版收集和整理数据。',
  '请在团队名下准备并绑定云环境。',
  '先取得负责人的开发授权。',
  '可生成技术部署包。解压并运行本地检查，先在测试环境完成部署。',
  '完成隐私和备案核对后，再决定是否提审。',
  '请由团队在微信后台确认审核与发布。',
  '请安排维护人，定期备份并验证回退方案。',
]
function brand() {
  return html`<button class="brand" data-action="home" title="返回首页"><img src="${site.images.sprout}" alt="">VolunKit<span class="suffix">${site.online ? '团队协作' : '志愿协作工具包'}</span></button>`
}
function header(right) {
  return html`<header class="bar-head"><div class="frame head-inner">${brand()}<div class="flex wrap top-links">${right}</div></div></header>`
}
function scenes() {
  return html`<div class="section-title flex between wrap"><div><h2>选择一个场景</h2><p>进入样例后点「体验多人协作」，可以轮流扮演不同角色。</p></div>${line('package', '体验原生小程序流程', 'demo')}</div>
    <div class="scenes">${site.scenes.map(
      (s) => html`<button class="scene panel" data-action="try" data-value="${s.id}">
      <img src="${site.images[s.art]}" alt=""><span class="scene-copy"><strong>${s.name}${icon('arrow', 17)}</strong><small>${s.intro}</small></span></button>`,
    )}</div>
    <div class="hint-strip flex wrap between"><div class="flex">${icon('book', 20)}<div><b>已有表格或交接文件？</b><small>直接开始正式项目，样例记录不会混入。</small></div></div>${button('mode', '使用离线工具', 'soft', 'arrow', 'local')}</div>`
}
function localTools() {
  return html`<div class="section-title flex wrap between"><div><h2>从手上的工作开始</h2><p>先用其中一项，之后可以在同一项目里启用其他功能。</p></div>
  <div class="flex wrap">${button('open', '打开项目', 'light', 'upload')}${button('new', '新建项目', 'primary', 'plus')}</div></div>
  <div class="tool-grid">${tools.map(
    ([key, title, desc, ico]) => html`<button class="panel tool" data-action="new" data-value="${key}">
    <span class="tool-icon">${icon(ico, 23)}</span><span class="grow"><b>${title}</b><small>${desc}</small></span>${icon('right', 17)}</button>`,
  )}</div>
  <div class="hint-strip flex">${icon('lock', 20)} 本地数据只保留在当前页面。请在关闭前保存项目，再打开文件核对。</div>`
}
function web() {
  return html`<section class="panel install"><div class="stack"><h2>在团队自己的服务器上协作</h2>
  <p>从离线项目接续工作，支持自主登记、电话和纸单补录、分组认领及回执。无需把数据交给 VolunKit。</p>
  <ol><li>解压服务包，用 Node.js 22.15 以上版本运行 <code>node server.cjs</code>。</li>
  <li>先在本机打开 <code>http://127.0.0.1:8787</code>，按终端提示登录。</li>
  <li>原端先保存备份，再点「迁移项目 → 在线协作」。在网页迁入并核对进度。</li>
  <li>按包内说明配置 HTTPS 域名和访问限制，再按岗位分发一次性邀请或临时链接。</li></ol>
  <div class="flex wrap">${button('package', '下载独立网页服务', 'primary', 'download', 'web')}${button('mode', '先建离线项目', 'light', null, 'local')}</div>
  </div><aside class="note"><h3>迁入时保留什么？</h3><p>项目规则、批次、明细、排班、核定记录和任务进度都会保留。授权需重新设置。</p>
  <p>同一时间请选择一个写入端。切换前另存备份，避免两份记录分叉。</p></aside></section>`
}
function readiness(checks) {
  const n = questions.findIndex((_, i) => !checks[i])
  return html`<section class="panel install"><div>
    <h2>小程序部署自查</h2><p>逐项核对团队条件。此页不连接微信或云环境。</p>
    ${questions.map(([title, detail], i) => check('step-' + i, html`<b>${title}</b><small>${detail}</small>`, checks[i]))}
  </div><aside class="note"><strong>自查 ${checks.filter(Boolean).length} / 6 项</strong><p aria-live="polite">${nextSteps[n < 0 ? 6 : n]}</p>
    <div class="stack">${button('package', '品牌与活动配置器', 'light', 'sliders', 'editor')}${button('wechat', '准备微信工程', 'primary', 'download')}</div>
    <small>部署包在本机生成。账号、云资源、真机验收和提审发布由团队完成。</small>
  </aside></section>`
}
function home({ mode, project, checks }) {
  return html`${header(html`${button('help', '使用指南', 'link', 'help')}${project ? button('resume', '返回工作台', 'primary', 'arrow') : button('open', '打开项目', 'light', 'upload')}`)}
  <main class="frame welcome">
    <div class="greeting flex between wrap"><div><div class="eyebrow">${icon('sprout', 17)} 团队自主管理 · 无需注册</div>
    <h1>今天，从哪里开始？</h1><p>面向公益组织、社区与临时团队的协作工具包</p></div>
    ${/^https?:$/.test(location.protocol) && html`<a class="button light" download="VolunKit.html" href="${location.origin + location.pathname}">${icon('download', 17)}下载离线工具包</a>`}</div>
    <nav class="modes" aria-label="使用方式">${modes.map(
      ([
        id,
        name,
        detail,
        ico,
      ]) => html`<button data-action="mode" data-value="${id}" aria-pressed="${String(mode === id)}">
      <span class="mode-icon">${icon(ico, 22)}</span><span><b>${name}</b><small>${detail}</small></span></button>`,
    )}</nav>
    ${mode === 'try' ? scenes() : mode === 'local' ? localTools() : mode === 'web' ? web() : readiness(checks)}
  </main><footer class="frame flex between wrap"><small>VolunKit · ${site.version}</small><small>${icon('lock', 14)} 当前为离线版，数据仅在本机处理</small></footer>`
}
function savePackage(key) {
  const bytes = decode(site.packages[key])
  if (key === 'web') download('VolunKit-web.zip', bytes, 'application/zip')
  else
    download(
      key === 'demo' ? 'VolunKit-活动演示.html' : 'VolunKit-配置器.html',
      gunzipSync(bytes),
      'text/html',
    )
  toast(key === 'web' ? '解压后请先阅读 README.txt' : '下载后用浏览器打开 HTML 文件')
}
function starterForm(project, batch) {
  const seed = starter(project, batch)
  form(
    '本队复用 · 导出空白离线工具',
    html`<div class="stack">
    <p>仅限本团队使用，打开新 HTML 可建立空白项目。含原工具包、团队品牌、项目与批次名称、岗位及名额。不会保存当前工作进度。</p>
    <div class="note"><b>${seed.team} · ${seed.title}</b><br>${seed.name} · ${seed.plan.role}<br>
      ${seed.plan.areaLabel}清单 · ${seed.plan.areas.map((a) => a.name).join('、') || '不限'}<br>
      资源 · ${forms[seed.plan.form].fields.resource ? seed.plan.resources.map((r) => r.name).join('、') || '不限' : seed.plan.resource}</div>
    <small>不含本项目的人员、名册、明细、排班和历史。通知、问答与时间窗清空。沿用${strategies[seed.strategy]}。${seed.strategy === 'queue' ? (seed.restricted ? '首次打开须重新填写本队名册。' : '请在开放前重新核对时间与名册限制。') : '首次打开须重新填写截止时间和所需名册。'}</small>
    ${check('safe', '已确认名称、清单及原工具包适合分发给接收人')}
  </div>`,
    '下载空白工具',
    (f) => {
      ensure(f.safe, 'SHARE', '请先核对将要分发的内容')
      const shell = strFromU8(gunzipSync(decode(site.packages.shell)))
      download('VolunKit-空白工具.html', fillShell(shell, { ...site, starter: seed }), 'text/html')
      dialog.close()
      toast('空白工具已生成，当前项目仍需单独保存')
    },
  )
}

async function parseFile(file) {
  ensure(file?.size <= 1600000, 'SIZE', '配置文件过大')
  try {
    return JSON.parse(await file.text())
  } catch {
    throw new RuleError('CONFIG', '配置文件不是有效 JSON')
  }
}
function deployForm(project) {
  const config = configure({ team: site.team, templates: site.templates }, project)
  form(
    '准备独立微信工程',
    html`<div class="stack">
    <div class="note">${config.team.brand.team} · ${config.team.key}<br>只导出程序、团队配置和检查脚本，不含业务记录。原项目请另存交接文件。</div>
    ${field('appId', '微信 AppID', '', { placeholder: 'wx 开头的 18 位标识', required: true })}
    ${field('envId', 'CloudBase 环境 ID', '', { placeholder: '使用环境 ID，勿填密钥', required: true, limit: 63 })}
    <details><summary>替换品牌与活动模板（可选）</summary><p>可使用配置器导出的两份文件。当前项目会同步团队名、标识和主题色。</p>
    <label class="field">team.json<input type="file" name="team" accept=".json"></label>
    <label class="field">templates.json<input type="file" name="templates" accept=".json"></label></details>
    <small>本机生成 ZIP。解压运行 node check.cjs 后，按 README.txt 在团队账号下继续。</small></div>`,
    '生成部署包',
    async (f, target) => {
      const custom = f.team.size || f.templates.size
      ensure(!custom || (f.team.size && f.templates.size), 'CONFIG', '请同时选择团队和模板文件')
      const data = custom
        ? configure({ team: await parseFile(f.team), templates: await parseFile(f.templates) }, project)
        : config
      const bytes = await wechat(site.packages.mini, data, f.appId.trim(), f.envId.trim())
      if (!dialog.open || !target.isConnected) return
      download('VolunKit-wechat.zip', bytes, 'application/zip')
      dialog.close()
      toast('工程已生成，请先核对配置并在测试环境验收')
    },
    true,
  )
}
function help() {
  modal(
    '怎样开始协作',
    html`<div class="stack guide">
    <div><h3>1 · 先选场景</h3><p>样例可以直接操作。正式使用时新建空白项目，填写团队名称，选择个人、家庭、通用资源或实物登记方式。</p></div>
    <div><h3>2 · 核对名单和分工</h3><p>导入表格或代录需求。待核对项不占资源，修改后会重新计算。可以按可用时间和资质排班，签到与核时分开办理。</p></div>
    <div><h3>3 · 记录交付</h3><p>按分组查看与打印任务，遇到异常先标记再跟进，确认完成后统一交接。通知文案由值班员核对并自行发送。</p></div>
    <div><h3>4 · 邀请同伴</h3><p>样例可点「体验多人协作」切换角色。真实协作请在团队网页选择批次，按分工创建个人成员或临时链接。微信项目由管理员向在册成员授权。</p></div>
    <div><h3>5 · 保存与迁移</h3><p>离线版不自动保存。保存一份备份，再点「迁移项目」暂停写入。明文文件只交给接手人。接收前核对编号、批次、进度和工时，使用前可撤回。需要接回时，从最新端迁回原端。</p></div>
    ${button('dismiss', '知道了', 'primary')}</div>`,
  )
}
module.exports = { header, home, savePackage, deployForm, starterForm, help }
