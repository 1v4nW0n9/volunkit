const { scenario, act } = require('./trial')
const { inspect, propose } = require('./positions')
const sources = require('./sources.json')

const $ = (selector) => document.querySelector(selector)
const all = (selector) => [...document.querySelectorAll(selector)]
const esc = (value) =>
  String(value).replace(
    /[&<>"']/g,
    (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char],
  )
const nameOf = (id) => state.members.find((person) => person.id === id).name
const names = (ids) => ids.map(nameOf).join('、')
let state, options, advance

function buttons(selector, active) {
  for (const button of all(selector)) button.setAttribute('aria-pressed', String(button === active))
}

function restart(defaults = false) {
  if (defaults) {
    for (const input of all('.checks input')) input.checked = true
    buttons('[data-min]', $('[data-min="3"]'))
  }
  options = Object.fromEntries(all('.checks input').map((check) => [check.name, check.checked]))
  options.minimum = Number($('[data-min][aria-pressed="true"]').dataset.min)
  state = scenario(options)
  showTrial()
}

function present(rows) {
  const count = rows.reduce((n, r) => n + r.confirmed.length, 0)
  $('#headcount').textContent = `已确认 ${count} 人 · ${rows.length} 个岗位`
  const modes = { owner: '固定', instant: '直接报名', review: '领队审核', assigned: '指派' }
  $('#rows').innerHTML = rows
    .map((row, i) => {
      const certs = row.requires.map((key) => state.event.qualificationNames[key]).join('、')
      const limits =
        row.minimum === row.maximum
          ? `固定 ${row.minimum} 人`
          : row.minimum === 0
            ? `至多 ${row.maximum} 人`
            : `至少 ${row.minimum} 人`
      const status = row.missing ? `缺 ${row.missing} 人` : row.minimum === 0 ? '可选' : '已达标'
      const empty = row.missing ? '暂时空缺' : '未安排'
      return `<article class="role ${row.missing ? 'gap' : ''}">
      <div class="role-name">
        <h3><span aria-hidden="true">0${i + 1}</span>${esc(row.role)}</h3>
        <p>${esc(certs)} · ${modes[row.signup]}</p>
      </div>
      <div class="people">
        ${row.confirmed.map((id) => `<span>${esc(nameOf(id))}</span>`).join('')}
        ${row.pending.length ? `<span class="pending">${esc(names(row.pending))} · 待审</span>` : ''}
        ${!row.confirmed.length && !row.pending.length ? `<span class="empty">${empty}</span>` : ''}
      </div>
      <div class="capacity">
        <strong>${status}</strong>
        <p>${limits}</p>
      </div>
    </article>`
    })
    .join('')
}

function nextStep({ rows, opening, audience, missing }) {
  const { shift } = state.event
  const plan = propose(state)
  const pending = rows.find((row) => row.pending.length)
  const safety = rows.find((r) => r.id === 'safety')
  const change = plan.changes[0]
  if (change) {
    const who = nameOf(change.userId)
    const role = rows.find((row) => row.id === change.to).role
    const note = change.from
      ? `${who}同时具备助教和急救资质，只能占一岗。建议由本人申请转到${role}，${plan.changes.length > 1 ? '由安禾补上助教。' : '原岗仍有足够助教。'}`
      : `${who}通过了基础培训，可以补上助教。${pending ? '安全保障申请仍待领队审核。' : plan.remaining ? '仍需额外招募一名急救人员。' : ''}`
    return {
      title: pending ? '申请待审，助教空出一席' : `还缺 ${missing} 人`,
      note,
      label: change.from ? `模拟${who}同意转岗并申请` : `模拟${who}报名${role}`,
      actor: change.userId,
      command: { type: 'join', positionId: change.to, transferFrom: change.from },
    }
  }
  if (pending) {
    const who = nameOf(pending.pending[0])
    return {
      title: `${pending.role}待审核`,
      note: `${who}已提交申请。领队核验资质并同意后，才能计入${pending.role}。`,
      label: `领队通过${who}的申请`,
      actor: 'owner',
      command: { type: 'approve', userId: pending.pending[0] },
    }
  }
  if (opening === 'paused') {
    return {
      title: '暂停新预约',
      note: '林溪退出后，安全保障空缺。原预约保留，前两次确认失效。沈青通过了急救培训，可以报名补位。',
      label: '模拟沈青同意补位并申请',
      actor: 'shen',
      command: { type: 'join', positionId: 'safety' },
    }
  }
  if (missing) {
    let reason = '缺少可补位的人选。'
    if (!options.willing) reason = '林溪没有同意调岗。即使有急救资质，也不能调到安全保障岗。'
    else if (!options.valid) reason = '林溪的急救证在活动结束前一分钟到期，无法承担本场安全保障。'
    else if (!options.standby) reason = '安禾无法补位。林溪改任安全保障后，助教又会少一人。'
    else if (options.minimum === 4) reason = '四名助教全部到岗后，仍需另找一名安全保障人员。'
    return { title: '还不能开放', note: reason + ' 请调整条件或另行招募。', label: '恢复默认条件' }
  }
  if (opening === 'event_owner')
    return {
      title: '必需岗位均已达标',
      note: `请领队乔安核对本场排班。${shift.invite ? '补招完成后仍要重新确认，原预约继续保留。' : '下一步还需另一位转发人启用邀请。'}`,
      label: '领队确认人员达标',
      actor: 'owner',
      command: { type: 'confirm' },
    }
  if (opening === 'publisher')
    return {
      title: '等待转发人确认',
      note: '领队已确认。石青以转发人身份核对名额，同一人不能连续代签。',
      label: '转发人启用邀请',
      actor: 'publisher',
      command: { type: 'confirm' },
    }
  if (!audience.count)
    return {
      title: '已开放家庭预约',
      note: '邀请已生效。模拟一位成人带两位儿童预约，同时检查总人数和儿童名额。',
      label: '预约一大两小',
      actor: 'guest',
      command: { type: 'book', invite: shift.invite, adults: 1, children: 2 },
    }
  if (safety.confirmed.includes('lin'))
    return {
      title: '预约成功，试试有人退出',
      note: '有效名单中已有一户家庭。若林溪此时退出，系统会如何处理新预约和已确认的家庭？',
      label: '模拟林溪退出安全保障岗',
      actor: 'lin',
      command: { type: 'withdraw' },
    }
  return {
    title: '原邀请恢复可用',
    note: '沈青完成补位，领队和转发人已重新确认。原家庭不需要重复报名，儿童名额还剩 6 个。',
    label: '重新体验',
  }
}

function showTrial() {
  const view = inspect(state)
  const { audience, missing } = view
  const { confirmations, invite } = state.event.shift
  present(view.rows)
  const step = nextStep(view)
  const progress = missing ? 0 : confirmations.length + 1
  const labels = ['岗位就绪', '领队确认', '启用邀请']
  $('#result').innerHTML = `<ol class="progress">${labels
    .map(
      (title, i) =>
        `<li class="${i < progress ? 'done' : ''}"><span>${i < progress ? '✓' : i + 1}</span> ${title}</li>`,
    )
    .join('')}</ol>
    <h2>${esc(step.title)}</h2><p>${esc(step.note)}</p>`
  $('#advance').textContent = step.label + '　→'
  $('#bookings').innerHTML =
    `<span>有效预约　<b>${audience.count} 户 · ${audience.people} 人</b></span><span>剩余儿童名额　<b>${audience.childrenLeft}</b></span>`
  if (invite && view.opening !== 'open')
    $('#bookings').insertAdjacentHTML('beforeend', '<b class="hold">原预约已保留 · 暂停新增</b>')
  advance = () => {
    if (!step.actor) return restart(true)
    if (step.actor === 'shen') state = act(state, 'shen', { type: 'volunteer' })
    state = act(state, step.actor, step.command)
    showTrial()
  }
}

function showCatalog(filter) {
  const items = sources.filter(
    (item) => filter === 'all' || item.group === filter || (filter === 'hold' && item.license !== 'MIT'),
  )
  $('#catalog').innerHTML = items
    .map((item) => {
      const base = 'https://github.com/' + item.repo
      const file = (path) =>
        path ? base + '/blob/' + item.rev + '/' + path : base + '/tree/' + item.rev
      const link = (label, path) =>
        `<a href="${esc(file(path))}" rel="noreferrer noopener" target="_blank">${esc(label)} ↗</a>`
      return `<article class="paper entry">
      <div class="entry-top"><span>${esc(item.decision)}</span><strong class="${item.license === 'MIT' ? '' : 'warn'}">${esc(item.license)}</strong></div>
      <h2>${esc(item.name)}</h2>
      <small>${esc(item.repo)} · ${esc(item.rev.slice(0, 8))}</small>
      <h3>${esc(item.focus)}</h3>
      <p>${esc(item.reason)}</p>
      <div class="links">${
        link('仓库') +
        (item.licenseFile ? link('许可文件', item.licenseFile) : '') +
        Object.entries(item.evidence)
          .map(([label, path]) => link(label, path))
          .join('')
      }</div>
    </article>`
    })
    .join('')
}

for (const button of all('[data-section]'))
  button.onclick = () => {
    buttons('[data-section]', button)
    for (const target of ['trial', 'review']) $('#' + target).hidden = button.dataset.section !== target
  }
for (const button of all('[data-filter]'))
  button.onclick = () => {
    buttons('[data-filter]', button)
    showCatalog(button.dataset.filter)
  }
for (const button of all('[data-min]'))
  button.onclick = () => {
    if (button.getAttribute('aria-pressed') === 'true') return
    buttons('[data-min]', button)
    restart()
  }
for (const checkbox of all('.checks input')) checkbox.onchange = () => restart()
$('[data-reset]').onclick = () => restart(true)
$('#advance').onclick = () => advance()
restart(true)
showCatalog('all')
