const {
  app,
  site,
  dialog,
  html,
  icon,
  button,
  modal,
  toast,
  error,
  download,
  clipboard,
  confirm,
} = require('./base')
const { needsOpsVersion } = require('../core/operations')
const { localSession } = require('../demo/local')
const { present, palette } = require('../client/present')
const { detail, schedule } = require('./events')
const forms = require('./forms')

const { team } = site.config
const { terms, navigation } = team
const tabs = [
  ['events', 'calendar'],
  ['inbox', 'bell'],
  ['profile', 'user'],
]
let memory,
  temporary = false
const store = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key))
    } catch {
      temporary = true
      return memory
    }
  },
  set(key, value) {
    memory = value
    try {
      localStorage.setItem(key, JSON.stringify(value))
    } catch {
      temporary = true
    }
  },
}
const session = localSession(site.config, store)
let tab = 'events',
  filter = 'all',
  selected = '',
  mobileDetail = false,
  view,
  current
document.title = team.brand.name + ' · 离线演示'
document.documentElement.style.cssText = palette(team.theme)

function header(actor) {
  return html`<header class="bar-head">
    <div class="container head-inner">
      <div class="brand"><img src="${site.images[team.brand.logo]}" alt=""><span class="brand-name">${team.brand.name}</span><span class="suffix">${team.brand.team}</span></div>
      <nav aria-label="主导航">${tabs.map(
        ([
          key,
          ico,
        ]) => html`<button data-action="tab" data-value="${key}" aria-current="${tab === key || (key === 'profile' && tab === 'members') ? 'page' : 'false'}">
        ${icon(ico, 19)}<span class="nav-label">${navigation[key]}</span>${key === 'inbox' && view.unread > 0 ? html`<span class="counter">${view.unread}</span>` : ''}</button>`,
      )}</nav>
      <div class="user-area flex">
        <span class="sandbox">本机演示</span>
        <button data-action="roles" class="user-menu" title="切换身份">
          <span class="sr-only">切换身份</span><span class="avatar" aria-hidden="true">${actor.name.slice(0, 1)}</span><span class="actor-text"><b>${actor.name}</b><small>${actor.role}</small></span>${icon('down', 16)}
        </button>
      </div>
    </div>
  </header>`
}

function inbox() {
  return html`<section class="single"><div class="flex between section-head"><h1>${navigation.inbox}</h1>
    ${view.unread > 0 && button('read', '全部已读', 'soft', 'check')}</div>
    <div class="panel rows">
      ${view.messages.map(
        (m) => html`<article class="message list-row"><div class="flex between wrap">
        <h3>${!m.read && html`<i class="unread"></i>`}${m.title}</h3>
        <small>${m.time}</small></div>
        <p>${m.body}</p>
        ${m.eventId && view.events.some((e) => e.id === m.eventId) && button('select', '查看活动', 'link', 'arrow', m.eventId)}
      </article>`,
      )}
      ${!view.messages.length && html`<div class="blank"><div>${icon('bell', 36)}<h2>暂时没有消息</h2><p>报名变更与服务时长核定结果会显示在这里。</p></div></div>`}
    </div>
  </section>`
}

function profile(actor) {
  const me = view.me
  return html`<section class="single">
    <div class="section-head flex between"><h1>${navigation.profile}</h1>${button('reset', '重置演示', 'light mini', 'reset')}</div>
    <div class="panel personal">
      <div class="flex wrap">
        <div class="avatar">${actor.name.slice(0, 1)}</div><div class="grow">
        <h2>${me.name || actor.name} <span class="badge">${me.roleLabel}</span></h2>
        <p class="small">${me.statusLabel} · ${me.qualificationLabel}</p></div>
        ${view.canApply && button('apply', '申请加入团队', 'primary', 'plus')}
        ${me.admin && html`${button('members', '成员与资质管理' + (view.applications ? ' · ' + view.applications : ''), 'primary', 'users')}${button('archive-list', '活动归档与恢复', 'light')}${button('report', '导出记录', 'light', 'download')}`}
      </div>
      <div class="personal-stats">
        <div><b>${view.hours}</b>服务小时</div><div><b>${view.records.length}</b>已核定记录</div><div><b>${view.enrolled}</b>参与场次</div>
      </div>
    </div>
    <h2 class="section-head">服务记录</h2>
    ${!view.records.length && html`<div class="panel blank"><div>${icon('heart', 34)}<h3>暂无服务记录</h3><p>完成现场签到并经核定后，服务时长会显示在这里。</p></div></div>`}
    <div class="records">${view.records.map(
      (r) => html`<article class="panel record">
      <img alt="" src="${site.images[team.brand.cover]}">
      <div>
        <div class="flex between"><strong class="tone">${r.cardName}</strong><small>${r.number}</small></div>
        <h3>${r.title}</h3>
        <p>${r.name} · ${r.start}</p><p><b>${r.hours}</b> 小时 · ${r.minutes} 分钟</p>
        <small>核定于 ${r.approved} · 团队内部纪念</small>
      </div>
    </article>`,
    )}</div>
    <p class="small more">仅供团队内部协作。演示数据保存在本机，不会发送给其他人。请勿输入真实个人信息。</p>
  </section>`
}
function members() {
  return html`<section class="single">
    ${button('tab', '返回个人页', 'link', 'back', 'profile')}
    <div class="section-head flex between"><h1>成员与资质管理</h1><span class="badge">${view.applications} 待审批</span></div>
    <div class="panel rows">
      ${view.members.map(
        (m) => html`<div class="list-row flex wrap">
        <div class="avatar">${m.name.slice(0, 1)}</div>
        <div class="grow"><b>${m.name} · ${m.roleLabel}</b>
          <small>${m.statusLabel} · ${m.qualificationLabel}</small></div>
        ${m.id !== view.me.id && button('manage', m.status === 'applying' ? '审核' : '管理', 'soft mini', 'edit', m.id)}
      </div>`,
      )}
    </div>
  </section>`
}

function render(scroll = false) {
  view = present(session.call({ type: 'view' }).view, site)
  const actor = session.identities.find((a) => a.id === session.actor())
  const rows = view.events.filter((e) =>
    filter === 'all'
      ? !e.archived
      : filter === 'archive'
        ? e.archived
        : filter === 'mine'
          ? e.enrolled || e.own
          : e.task,
  )
  current = rows.find((e) => e.id === selected) || rows[0]
  if (!current) mobileDetail = false
  selected = current ? current.id : ''
  if (tab === 'members' && !view.me.admin) tab = 'profile'
  const content =
    tab === 'events'
      ? html`<div class="split ${mobileDetail ? 'show-detail' : ''}">${schedule(view, filter, selected)}${detail(current)}</div>`
      : tab === 'profile'
        ? profile(actor)
        : tab === 'members'
          ? members()
          : inbox()
  app.innerHTML = html`${header(actor)}
    <main class="container">${temporary && html`<p class="warning">当前浏览器不支持本地保存，关闭页面会丢失演示进度。</p>`}
      ${content}
    </main>`
  if (scroll) window.scrollTo(0, 0)
}

function run(type, fields = {}, message = '已完成') {
  try {
    const cmd = { type, ...fields }
    if (view.opsVersion && needsOpsVersion(type)) cmd.opsVersion = view.opsVersion
    if (!['apply', 'member', 'read', 'create', 'report'].includes(type)) cmd.eventId = selected
    if (cmd.eventId && current?.own && type !== 'projectExport') cmd.ownerVersion = current.ownerVersion
    const reply = session.call(cmd)
    if (!reply.ok) return error(reply.message)
    if (type === 'projectExport') {
      download('VolunKit-活动交接.json', JSON.stringify(reply.project))
      dialog.close()
      return
    }
    if (type === 'report') {
      download('volunkit-records.csv', reply.csv, 'text/csv')
      dialog.close()
      return
    }
    if (reply.eventId) selected = reply.eventId
    if (type === 'create' || type === 'resubmit') {
      filter = 'all'
      tab = 'events'
      mobileDetail = true
    }
    if (['release', 'withdraw'].includes(type)) filter = 'all'
    if (['close', 'cancel', 'abort'].includes(type)) filter = 'archive'
    dialog.close()
    render(type === 'create')
    toast(message)
  } catch (e) {
    error(e.message)
  }
}

function choose(id, token = '') {
  session.select(id, token)
  tab = 'events'
  filter = 'all'
  dialog.close()
  render(true)
  toast('当前身份 · ' + session.identities.find((a) => a.id === id).role)
}
function roles() {
  modal(
    '切换演示身份',
    html`<p class="small">不同身份共用本机的演示数据。切换后可继续同一场活动。</p>
    <div class="role-options">
      ${session.identities.map(
        (
          actor,
        ) => html`<button class="role-choice ${actor.id === session.actor() ? 'active' : ''}" data-action="choose" data-value="${actor.id}">
        <span class="avatar">${actor.name.slice(0, 1)}</span>
        <span class="grow"><strong>${actor.name} · ${actor.role}</strong>
        <small>${{ member: '报名岗位、签到、查看服务记录', owner: '发起活动、确认人员、核定时长', publisher: '启用邀请并模拟访客预约', guest: '查看已有预约或申请加入团队', admin: '审批活动、管理成员与资质、导出记录', newcomer: '体验资质限制与培训申请' }[actor.id]}</small></span>
        ${icon(actor.id === session.actor() ? 'check' : 'right')}
      </button>`,
      )}
    </div>`,
  )
}

function help() {
  const { name, staff, audience, opening, settlement, minutes } = site.config.templates[0]
  const required = staff.minimum
  const last = opening.approvals.includes('publisher') ? terms.publisher : terms.owner
  const approvals = opening.approvals.map((step) =>
    step === 'event_owner' ? terms.owner + '确认人员' : terms.publisher + '启用邀请',
  )
  const amount = Math.min(90, minutes)
  modal(
    '演示步骤',
    html`
    <p class="small">以重置演示后的第一场「${name}」为例。点右上角身份按钮切换角色。演示中可提前开启签到。</p>
    <ol class="guide">
      <li><b>补齐${staff.role}</b><p>起始 ${required - 1} 人，最低要求 ${required} 人。${staff.signup === 'assigned' ? '切换为' + terms.owner + '，在名单中指派林溪。' : '用林溪的身份报名。'}${staff.signup === 'review' ? '切到' + terms.owner + '，通过林溪的岗位申请。' : ''}</p></li>
      ${
        audience &&
        html`<li><b>开放预约</b><p>${approvals.length ? '依次切换身份，完成' + approvals.join('、') + '。' : '岗位人数达标后自动开放。'}由${last}打开邀请卡，模拟访客进入并预约。</p></li>
      <li><b>演示补招</b><p>切回林溪取消报名，查看${terms.owner}的消息及原预约。再次补齐人员${approvals.length ? '并按原流程确认' : ''}。</p></li>`
      }
      <li><b>现场签到</b><p>${terms.owner}开启签到，${terms.member}输入页面上显示的 6 位签到码。负责人可按演练签到表补录江雨和向南，合格人数达标后点「正式开场」。</p></li>
      ${settlement.hours === 'approved_minutes' && html`<li><b>核定时长</b><p>${terms.owner}在名单中为林溪核定 ${amount} 分钟。切回林溪，在「${navigation.profile}」查看服务记录。</p></li>`}
      ${settlement.grant && html`<li><b>确认培训结果</b><p>${terms.owner}在名单中授予「${team.qualifications[settlement.grant]}」资质。此场不记工时。</p></li>`}
      <li><b>结束活动</b><p>${terms.owner}结束活动后，不再接受现场签到。</p></li>
    </ol>
    <div class="actions">${button('dismiss', '知道了')}</div>`,
  )
}

const archives = require('./archives').archiveActions(session, render)
function perform(action, id) {
  if (action.startsWith('archive-')) return archives(action, id)
  const e = current
  const shown = view
  const send = (type, fields = {}, message) => {
    if (shown !== view || e !== current) return error('页面已变化，请重新核对')
    return run(
      type,
      { ...require('../client/submission').references(e, type, fields), ...fields },
      message,
    )
  }
  const participant = () => e.roster.find((p) => p.userId === id)
  switch (action) {
    case 'tab':
      tab = id
      mobileDetail = false
      filter = 'all'
      return render(true)
    case 'filter':
      filter = id
      mobileDetail = false
      return render()
    case 'select':
      selected = id
      if (tab !== 'events') filter = view.events.find((e) => e.id === id)?.archived ? 'archive' : 'all'
      tab = 'events'
      mobileDetail = true
      return render(true)
    case 'back':
      mobileDetail = false
      return render(true)
    case 'roles':
      return roles()
    case 'choose':
      return choose(id)
    case 'help':
      return help()
    case 'reset':
      return confirm(
        '重置本机演示',
        '将清除全部演示操作，恢复示例活动与初始身份。',
        '确认重置',
        () => {
          session.reset()
          tab = 'events'
          filter = 'all'
          mobileDetail = false
          selected = ''
          dialog.close()
          render(true)
          toast('已恢复初始演示')
        },
        true,
      )
    case 'read':
      return send('read', {}, '已全部标记为已读')
    case 'members':
      tab = 'members'
      return render(true)
    case 'manage':
      return forms.member(
        view.members.find((m) => m.id === id),
        send,
      )
    case 'attend': {
      const b = e.reservations.find((b) => b.id === id)
      return confirm(
        '确认活动参与',
        b.name + ' · 请先核对参与情况，预约人员不计志愿工时。',
        '确认参与',
        () =>
          send(
            'deliver',
            { bookingId: id, stage: 'done', confirmedBy: b.parties.confirmer },
            '已确认参与',
          ),
      )
    }
    case 'projectExport':
      return confirm(
        '导出活动交接',
        '导出有效预约、岗位和核定分钟，可在协作工具包打开。演示数据仅供试用。',
        '下载项目',
        () => send('projectExport'),
      )
    case 'report':
      return confirm('导出内部记录', '包含成员称呼与服务时长。请仅与获授权人员共享。', '下载 CSV', () =>
        send('report'),
      )
    case 'enroll':
      return send('enroll', {}, e.signup === 'review' ? '已提交申请，等待审核' : '报名成功')
    case 'confirm':
      return send('confirm', {}, '已确认')
    case 'acceptEvent':
      return send('review', { accept: true }, '已发布内部招募')
    case 'invite':
      return modal(
        '活动邀请卡',
        html`<div class="invitation"><img src="${e.cover}" alt=""><h3>${e.shareTitle}</h3><p>${e.when}<br>${e.location}</p>
      <small>演示中不向微信群发送消息，仅在本机模拟打开。</small></div>
      <div class="actions">${button('tryInvitation', '模拟访客打开邀请', 'primary', 'ticket')}</div>`,
      )
    case 'tryInvitation':
      mobileDetail = true
      return choose('guest', e.shareToken)
    case 'copyInvite':
      return clipboard(e.shareText)
    case 'urgent':
      return clipboard(e.urgentText)
    case 'accept':
    case 'reject':
      return send('decide', { userId: id, accept: action === 'accept' }, '已处理岗位申请')
    case 'grant':
      return confirm(
        '确认培训结果',
        '授予 ' + participant().name + '「' + e.grantName + '」资质？',
        '确认授予',
        () => send('grant', { userId: id }, '资质已授予'),
      )
    case 'withdraw':
      return confirm(
        '取消岗位报名',
        '将释放你的岗位并通知' + terms.owner + '。',
        '确认取消',
        () => send('withdraw', {}, '已取消报名'),
        true,
      )
    case 'release':
      return confirm(
        '取消整笔预约',
        '全部名额将被释放，并通知' + terms.owner + '。',
        '确认取消',
        () => send('release', {}, '已取消预约'),
        true,
      )
    case 'start':
      return confirm(
        '开启现场签到',
        '所有报名和自行取消入口将关闭，未通过审核的申请将关闭。',
        '开启签到',
        () => send('start', {}, '已开启签到'),
      )
    case 'begin':
      return confirm('正式开场', '请确认合格成员已到场，现场具备安全服务条件。', '确认开场', () =>
        send('begin'),
      )
    case 'approveHandoff':
    case 'rejectHandoff':
      return confirm(
        '审核交接',
        e.handoff.name + ' · ' + e.handoff.reason + '。批准后重置邀请或签到码，保留预约和出勤。',
        action === 'approveHandoff' ? '批准' : '退回',
        () =>
          send('reviewHandoff', { proposal: e.handoff.version, accept: action === 'approveHandoff' }),
      )
    case 'renewCode':
      return send('renewCode', {}, '已重置演示签到码的有效期')
    case 'close':
      return confirm('结束活动', '关闭现场签到。已签到的成员仍可核定时长或培训结果。', '确认结束', () =>
        send('close', {}, '活动已结束'),
      )
    default:
      return forms.enter(action, e, id, send, view.publication)
  }
}

document.addEventListener('click', (event) => {
  const target = event.target.closest('button[data-action]')
  if (!target) return
  const { action, value } = target.dataset
  if (['dismiss', 'confirm-action'].includes(action)) return
  try {
    perform(action, value)
  } catch (err) {
    error(err.message)
  }
})
render()
