const {
  html,
  icon,
  button,
  app,
  site,
  dialog,
  modal,
  toast,
  error,
  download,
  confirm,
  clipboard,
} = require('./base')
const { brandEditor, templateEditor, imageSrc } = require('./editor-fields')
const { validateConfig } = require('../core/config')
const { copy, identifier, text, ensure } = require('../core/validate')
const { palette } = require('../client/present')
const { trial } = require('./trial')
const ops = require('../client/organization')
const { postEditor, overview } = require('./operations-editor')
let position = 0

let draft = copy(site.config),
  tab = 'brand',
  active = 0,
  sim = null,
  invalid = ''
let reservation = { adults: 1, children: 1 }

function phone() {
  const { team, templates } = draft
  const { brand: b } = team
  return html`<div class="preview-frame">
    <article class="phone" style="${palette(team.theme)}">
      <div class="flex phone-head"><img src="${imageSrc(b.logo)}" alt=""><div><h2>${b.name}</h2><small>${b.team}</small></div></div>
      ${
        team.theme.layout === 'cover' &&
        html`<div class="phone-cover">
        <img src="${imageSrc(b.cover)}" alt=""><div><h3>${b.headline}</h3><span>${b.tagline}</span></div>
      </div>`
      }
      <h3 class="preview-heading">团队活动</h3>
      ${templates.slice(0, 2).map(
        (t) => html`<div class="mini-card flex">
        <img src="${imageSrc(t.art)}" alt="">
        <div class="grow"><strong>${t.name}</strong><small>${t.staff.role} · 至少 ${t.staff.minimum} 人</small></div>
        <span class="badge">招募中</span>
      </div>`,
      )}
      <div class="button primary preview-button">报名${templates[0].staff.role}</div>
      <div class="preview-nav">${['events', 'inbox', 'profile'].map((key) => html`<span>${team.navigation[key]}</span>`)}</div>
    </article>
  </div>`
}

function simulator(message = '') {
  const { team, templates } = draft
  const t = templates[active]
  const { staff: s, audience: a, opening, recruiting } = sim.read()
  const family = t.audience && t.audience.unit === 'household'
  const step = { event_owner: team.terms.owner, publisher: team.terms.publisher }[opening]
  const caption =
    {
      none: '仅内部',
      open: '预约中',
      scheduled: '等待统一开放',
      staffing: '待人员达标',
      full: '名额已满',
      paused: '暂停新增',
    }[opening] || '待' + step + '确认'
  return html`<article class="panel simulation">
    <img alt="" src="${imageSrc(t.art)}">
    <div class="simulation-body stack">
      <div class="flex between"><h3>${t.name}</h3><span class="badge ${s.missing ? 'warm' : ''}">${caption}</span></div>
      <div class="flex between">
        <div><small>已确认${t.staff.role}</small><strong class="quantity">${s.confirmed}</strong> / ${s.minimum} 人</div>
        <div class="flex">
          <button data-action="trial-remove" class="adjust" aria-label="一人退出" ${!s.confirmed && html`disabled`}>${icon('minus')}</button>
          <button data-action="trial-add" class="adjust" aria-label="补充一人" ${s.full && html`disabled`}>${icon('plus')}</button>
        </div>
      </div>
      <div class="flex between wrap">
        ${s.confirmed ? button('trial-revoke', '暂停一人成员资格', 'light mini') : ''}
        ${button('trial-reset', '重新试算', 'link', 'reset')}
      </div>
      ${s.missing && s.missing > 0 ? html`<div class="warning">尚缺 ${s.missing} 人。${recruiting === 'urgent' ? '已保留原预约，请先补招。' : '请先补齐岗位。'}</div>` : ''}
      ${step && button('trial-approve', step + '确认', 'primary', 'check')}
      ${
        a &&
        html`<div class="trial-data">
        <small>已有 ${a.count} ${family ? '户' : '笔'}预约，合计 ${a.people} 人</small>
        <div>${family ? '还可预约 ' + a.remaining + ' 位儿童' : '剩余 ' + a.remaining + ' 个名额'}</div>
      </div>
      ${
        family &&
        html`<div class="fields">
        <label class="field">成人数<input type="number" min="1" value="${reservation.adults}" data-count="adults"></label>
        <label class="field">儿童数<input type="number" min="1" value="${reservation.children}" data-count="children"></label>
      </div>`
      }
      <div class="flex wrap">
        <button class="button primary grow" data-action="trial-book" ${opening !== 'open' && html`disabled`}>模拟预约</button>
        ${a.count > 0 ? button('trial-release', '取消最近一笔', 'light mini') : ''}
      </div>`
      }
      ${message && html`<div class="warning" role="alert">${message}</div>`}
      <small>起始人员数等于最低要求。加减按钮模拟已确认成员的变化。编辑规则会重置本次试算。</small>
    </div>
  </article>`
}

function refreshPreview() {
  try {
    validateConfig(draft)
    invalid = ''
    if (tab === 'templates') sim = trial(draft, active)
  } catch (e) {
    invalid = e.message
  }
  const preview = document.getElementById('preview')
  preview.innerHTML = invalid
    ? html`<div class="warning" role="alert">${invalid}</div>`
    : tab === 'brand'
      ? phone()
      : tab === 'operations'
        ? overview(draft)
        : simulator()
  const feedback = document.getElementById('validation')
  feedback.textContent = invalid || '配置有效'
  feedback.className = invalid ? 'bad' : 'good'
}

function render() {
  app.innerHTML = html`<header class="bar-head">
    <div class="wrap-page head-inner">
      <div class="brand"><img src="${site.images.sprout}" alt="">VolunKit<span class="suffix">团队配置器</span></div>
      <div class="header-actions flex">
        ${button('import', '导入', 'light', 'upload')}
        ${button('export', '导出配置', 'primary', 'download')}
      </div>
    </div>
  </header>
  <main class="wrap-page">
    <div class="intro flex between wrap">
      <div><h1>团队配置器</h1><p>所有更改仅在当前页面生效。请在关闭前导出配置。</p></div>
      ${button('demo', '生成离线演示', 'light', 'download')}
    </div>
    <div class="chooser flex between">
      <div class="editor-tabs flex">
        <button data-action="brand" aria-pressed="${String(tab === 'brand')}">${icon('image')}团队品牌</button>
        <button data-action="templates" aria-pressed="${String(tab === 'templates')}">${icon('sliders')}活动模板</button>
        <button data-action="operations" aria-pressed="${String(tab === 'operations')}">${icon('users')}组织运营</button>
      </div>
      <div class="flex tools">${button('json', '查看 JSON', 'link', 'code')}${button('reset', '恢复示例', 'link', 'reset')}</div>
    </div>
    <div class="columns">
      <div class="stack">${tab === 'brand' ? brandEditor(draft.team) : tab === 'operations' ? postEditor(draft, position) : templateEditor(draft, active)}</div>
      <aside class="preview-area">
        <div class="flex between preview-title"><h2>${tab === 'brand' ? '首页预览' : tab === 'operations' ? '组织规则预览' : '规则试算'}</h2><span id="validation" aria-live="polite"></span></div>
        <div id="preview"></div>
      </aside>
    </div>
  </main>`
  refreshPreview()
}

function update(path, value) {
  const tpl = draft.templates[active]
  if (path === 'unit') {
    tpl.audience =
      value === 'none'
        ? null
        : value === 'household'
          ? { unit: value, capacity: { children: 8, people: 16 } }
          : { unit: value, capacity: { people: 30 } }
    tpl.opening.approvals = tpl.audience ? ['event_owner'] : []
    if (!tpl.audience) delete tpl.opening.leadMinutes
    return true
  }
  if (path === 'settlement') {
    tpl.settlement = {
      hours: value === 'grant' ? 'none' : value,
      grant: value === 'grant' ? Object.keys(draft.team.qualifications)[0] : null,
    }
    return true
  }
  if (path.endsWith('.opening.leadMinutes')) {
    if (value === null) delete tpl.opening.leadMinutes
    else tpl.opening.leadMinutes = value
    return false
  }
  if (path.startsWith('team.operations.') && !draft.team.operations)
    draft.team.operations = ops.defaults(draft.team)
  if (path.includes('.publication.')) tpl.publication = ops.publication(tpl.publication)
  const parts = path.split('.')
  const last = parts.pop()
  const target = parts.reduce((obj, key) => obj[key], draft)
  ensure(Object.hasOwn(target, last), 'INVALID', '不支持的字段')
  target[last] = last === 'approvals' ? (value ? value.split(',') : []) : value
  return ['logo', 'cover', 'art', 'mode', 'exempt', 'initiator', 'reviewer'].includes(last)
}

app.addEventListener('input', (event) => {
  const field = event.target
  const { path, cert, count } = field.dataset
  if (count) {
    reservation[count] = Number(field.value)
    return
  }
  if (field.dataset.list) {
    if (!draft.team.operations) draft.team.operations = ops.defaults(draft.team)
    const p = draft.team.operations.positions[position]
    const key = field.dataset.list
    p[key] = field.checked ? [...p[key], field.value] : p[key].filter((k) => k !== field.value)
    return render()
  }
  if (cert) {
    const staff = draft.templates[active].staff
    staff.requires = field.checked
      ? [...staff.requires, cert]
      : staff.requires.filter((key) => key !== cert)
    return refreshPreview()
  }
  if (!path || field.type === 'file') return
  let value = field.type === 'checkbox' ? field.checked : field.value
  if (field.type === 'number' || field.type === 'range') {
    const optional =
      path.endsWith('.maximum') ||
      path.endsWith('.leadMinutes') ||
      (path.endsWith('.people') && draft.templates[active].audience.unit === 'household')
    value = optional && field.value === '' ? null : Number(field.value)
  }
  try {
    if (update(path, value)) render()
    else refreshPreview()
  } catch (e) {
    error(e.message)
  }
})

async function readFile(input) {
  const file = input.files[0]
  if (!file) return
  const { upload, load } = input.dataset
  if (upload) {
    ensure(
      ['image/png', 'image/jpeg'].includes(file.type) && file.size <= 200 * 1024,
      'IMAGE',
      '请选用 200 KB 以内的 PNG 或 JPEG',
    )
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result)
      reader.onerror = () => reject(new Error('图片读取失败'))
      reader.readAsDataURL(file)
    })
    const image = new Image()
    image.src = data
    await image.decode()
    update(upload, data)
  } else if (load === 'policy') {
    ensure(file.size <= 65536, 'SIZE', '组织方案不能超过 64 KiB')
    dialog.querySelector('[name="source"]').value = await file.text()
    return
  } else if (load) {
    ensure(file.size <= 6 * 1024 * 1024, 'SIZE', '导入文件超过 6 MB')
    const parsed = JSON.parse(await file.text())
    const candidate = { ...draft, [load]: parsed }
    // Check cross-file dependencies only after both files can be supplied.
    if (load === 'team') require('../core/config').validateTeam(parsed)
    else validateConfig(candidate)
    position = 0
    draft = candidate
    active = 0
    tab = load === 'team' ? 'brand' : 'templates'
    dialog.close()
  }
  render()
  toast('导入完成')
}

const samples = {
  community: require('../examples/operations/community.json'),
  campus: require('../examples/operations/campus.json'),
}
function loadPolicy() {
  modal(
    '载入组织方案',
    html`<form class="stack">
    <p>选择或粘贴模板建议、完整方案。仅更新当前配置草案，保留品牌和业务数据。模板标识、版本和资质须与本地一致，不能降低本组织最低要求。</p>
    <div class="flex wrap">
      ${button('sample-policy', '社区互助样例', 'soft mini', '', 'community')}
      ${button('sample-policy', '校园服务样例', 'soft mini', '', 'campus')}
    </div>
    <label class="button light">选择 JSON 文件<input type="file" class="file" data-load="policy" accept=".json,application/json" aria-label="导入组织方案"></label>
    <label class="field">建议或完整方案<textarea name="source" maxlength="65536" rows="6" required></textarea></label>
    <button class="button primary" type="submit">核对并载入草案</button>
  </form>`,
  )
  dialog.querySelector('form').onsubmit = (event) => {
    event.preventDefault()
    try {
      const data = JSON.parse(new FormData(event.currentTarget).get('source'))
      const local = ops.policyFromConfig(draft)
      const next = ops.importDraft(draft, local, data)
      const proposed = validateConfig(ops.applyToConfig(draft, next))
      const impact = ops.policyImpact(draft, local, next)
      const { risks } = ops.comparison(draft, local, next, impact)
      function loadDraft() {
        draft = proposed
        position = 0
        dialog.close()
        render()
        toast('已载入草案，请核对岗位与模板')
      }
      if (risks.length)
        return confirm(
          '核对审批和任职变更',
          risks.join('。') + '。只修改本地草案。',
          '确认载入',
          loadDraft,
          true,
        )
      loadDraft()
    } catch (e) {
      error(e.code ? e.message : '请提供有效的 JSON 文件')
    }
  }
}
function editPositions(next, index) {
  draft.team.operations = {
    positions: next.positions,
    minimum: next.minimum,
    defaultMode: next.defaultMode,
  }
  position = index
  render()
}
function act(action, value) {
  if (action.startsWith('trial-')) {
    const name = action.slice(6)
    if (name === 'reset') {
      reservation = { adults: 1, children: 1 }
      return refreshPreview()
    }
    const family = draft.templates[active].audience?.unit === 'household'
    let message = ''
    try {
      sim.change(name, family ? reservation : { adults: 1, children: 0 })
    } catch (e) {
      message = e.message
    }
    document.getElementById('preview').innerHTML = simulator(message)
    return
  }
  if (action === 'post') {
    position = Number(value)
    return render()
  }
  if (action === 'new-post') {
    const next = ops.addPosition(ops.policyFromConfig(draft))
    return editPositions(next, next.positions.length - 1)
  }
  if (action === 'remove-post') {
    const next = ops.removePosition(ops.policyFromConfig(draft), position)
    return confirm(
      '删除此岗位',
      '只影响当前配置草案。',
      '删除岗位',
      () => {
        dialog.close()
        editPositions(next, 0)
      },
      true,
    )
  }
  if (action === 'load-policy') return loadPolicy()
  if (action === 'sample-policy') {
    dialog.querySelector('[name="source"]').value = JSON.stringify(samples[value], null, 2)
    return
  }
  if (action === 'export-hints' || action === 'export-policy') {
    const policy = ops.validatePolicy(draft, ops.policyFromConfig(draft))
    const hints = action === 'export-hints'
    return download(
      hints ? 'publication-hints.json' : 'operations.json',
      JSON.stringify(hints ? ops.hints(draft, policy) : policy, null, 2) + '\n',
    )
  }
  if (['brand', 'templates', 'operations'].includes(action)) {
    tab = action
    render()
    return window.scrollTo(0, 0)
  }
  if (action === 'template') {
    active = Number(value)
    return render()
  }
  if (action === 'reset')
    return confirm('恢复内置示例', '将替换当前未导出的品牌和模板。', '恢复示例', () => {
      position = 0
      draft = copy(site.defaults)
      active = 0
      dialog.close()
      render()
      toast('已恢复示例')
    })
  if (action === 'import')
    return modal(
      '导入配置',
      html`<div class="stack"><p>先导入团队文件，再导入引用该团队资质的模板。导入会替换对应的配置。</p>
    ${['team', 'templates'].map((key) => html`<label class="button light">${icon('upload')}选择 ${key}.json<input type="file" class="file" data-load="${key}" accept=".json,application/json" aria-label="导入 ${key}.json"></label>`)}
  </div>`,
    )
  if (action === 'remove') {
    return confirm(
      '删除此模板',
      '已创建的活动会保留原有规则。',
      '删除模板',
      () => {
        draft.templates.splice(active, 1)
        active = 0
        dialog.close()
        render()
      },
      true,
    )
  }
  if (action === 'remove-cert') {
    ensure(
      !draft.templates.some((t) => t.staff.requires.includes(value) || t.settlement.grant === value) &&
        !draft.team.operations?.positions.some((p) => p.requires.includes(value)),
      'LINKED',
      '该资质已被模板或岗位引用，请先解除引用',
    )
    delete draft.team.qualifications[value]
    return render()
  }
  if (action === 'add-cert') {
    modal(
      '新增资质',
      html`<form class="stack">
      <label class="field">英文标识<input name="key" placeholder="如 guide" required autofocus maxlength="40"></label>
      <label class="field">资质名称<input name="label" placeholder="如 讲解培训" required maxlength="18"></label>
      <button class="button primary" type="submit">添加</button></form>`,
    )
    dialog.querySelector('form').onsubmit = (event) => {
      event.preventDefault()
      const { key, label } = Object.fromEntries(new FormData(event.currentTarget))
      try {
        identifier(key, '资质标识')
        ensure(!Object.hasOwn(draft.team.qualifications, key), 'DUPLICATE', '资质标识已存在')
        draft.team.qualifications[key] = text(label, '资质名称', 18)
        dialog.close()
        render()
      } catch (e) {
        error(e.message)
      }
    }
    return
  }
  if (action === 'json') {
    const data =
      tab === 'brand' ? draft.team : tab === 'operations' ? ops.policyFromConfig(draft) : draft.templates
    const code = JSON.stringify(data, null, 2)
    modal(
      tab === 'brand' ? 'team.json' : tab === 'operations' ? 'operations.json' : 'templates.json',
      html`<pre>${code}</pre><div class="actions">${button('copy', '复制 JSON', 'soft', 'copy')}</div>`,
      true,
    )
    dialog.querySelector('[data-action="copy"]').onclick = () => clipboard(code)
    return
  }
  if (['dismiss', 'confirm-action', 'copy'].includes(action)) return
  validateConfig(draft)
  if (action === 'duplicate') {
    ensure(draft.templates.length < 16, 'LIMIT', '已达到 16 个模板')
    const tpl = copy(draft.templates[active])
    let suffix = 1
    while (draft.templates.some((t) => t.id === 'activity_' + suffix)) suffix++
    tpl.id = 'activity_' + suffix
    tpl.name = tpl.name.slice(0, 14) + '副本'
    tpl.version = 1
    active = draft.templates.push(tpl) - 1
    return render()
  }
  if (action === 'export') {
    return modal(
      '导出配置',
      html`<div class="stack"><p>分别下载两个文件，放入工程的 <code>private/</code> 目录，再运行 <code>npm run build</code>。文件中已包含自定义图片。</p>
      ${button('team-json', '下载 team.json', 'primary', 'download')}
      ${button('templates-json', '下载 templates.json', 'primary', 'download')}
    </div>`,
    )
  }
  if (action.endsWith('-json')) {
    const name = action.split('-')[0]
    return download(name + '.json', JSON.stringify(draft[name], null, 2) + '\n')
  }
  if (action === 'demo') {
    const config = copy(draft)
    const images = { ...site.images }
    let id = 0
    function pack(value) {
      if (site.images[value]) return value
      const key = 'image_' + String(++id).padStart(16, '0')
      images[key] = value
      return key
    }
    for (const key of ['cover', 'logo']) config.team.brand[key] = pack(config.team.brand[key])
    for (const tpl of config.templates) tpl.art = pack(tpl.art)
    const payload = JSON.stringify({ config, images, demo: true }).replace(/</g, '\\u003c')
    const file = site.demoShell.replace(
      'id="site">null</script>',
      () => 'id="site">' + payload + '</script>',
    )
    download(config.team.key + '-demo.html', file, 'text/html')
  }
}
document.addEventListener('click', (event) => {
  const btn = event.target.closest('button[data-action]')
  if (btn)
    try {
      act(btn.dataset.action, btn.dataset.value)
    } catch (e) {
      error(e.message)
    }
})
document.addEventListener('change', (event) => {
  if (event.target.type === 'file')
    readFile(event.target).catch((e) => {
      event.target.value = ''
      error(e.message)
    })
})
render()
