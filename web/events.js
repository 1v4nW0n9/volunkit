const { html, icon, button, site } = require('./base')
const { team } = site.config
const { terms } = team

function schedule(view, filter, selected) {
  const events = view.events.filter((e) =>
    filter === 'all'
      ? !e.archived
      : filter === 'archive'
        ? e.archived
        : filter === 'mine'
          ? e.enrolled || e.own
          : e.task,
  )
  const visitor = view.me.status !== 'active' && !view.me.admin
  return html`<aside class="schedule" aria-label="活动列表">
      ${team.theme.layout === 'cover' && html`<div class="mobile-cover"><img alt="" src="${site.images[team.brand.cover]}"><div><h2>${team.brand.headline}</h2><p>${team.brand.tagline}</p></div></div>`}
      <div class="schedule-title flex between">
        <h2>${visitor ? '我的预约' : '活动日程'} <span>${events.length}</span></h2>
        ${view.canCreate ? button('create', '发起活动', 'primary mini', 'plus') : html`<span class="today small">${new Date().toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'short', timeZone: 'Asia/Shanghai' })}</span>`}
      </div>
      ${
        (!visitor || view.historyCount > 0) &&
        html`<div class="filters" aria-label="筛选活动">${[
          ['all', '当前活动'],
          ['mine', '我参与的'],
          ['task', '待处理'],
          ...(view.historyCount ? [['archive', '历史']] : []),
        ].map(
          ([key, label]) =>
            html`<button type="button" aria-pressed="${String(filter === key)}" data-action="filter" data-value="${key}">${label}${key === 'task' && view.tasks > 0 ? html`<b>${view.tasks}</b>` : ''}</button>`,
        )}</div>`
      }
      <div class="schedule-items">
        ${events.map(
          (
            e,
          ) => html`<button type="button" data-action="select" data-value="${e.id}" class="event-card ${e.id === selected ? 'current' : ''}" aria-pressed="${String(e.id === selected)}">
          <img alt="" src="${e.cover}">
          <span class="event-copy grow">
            <span class="stamp">${e.month}${Number(e.day)}日　${e.week} · ${e.start.slice(11)}</span>
            <strong>${e.title}</strong>
            <span class="card-foot"><span class="event-dot ${e.urgent ? 'urgent' : ''}"></span>${e.badge}<i></i>${e.template}</span>
          </span>
          ${icon('right', 17)}
        </button>`,
        )}
        ${!events.length && html`<p class="empty-text">${visitor ? '还没有预约记录。请从邀请卡进入。' : '本分类还没有活动。'}</p>`}
      </div>
      <div class="demo-info">
        <div class="flex between"><strong class="flex">${icon('book', 17)}演示指南</strong>${button('reset', '重置', 'link', 'reset')}</div>
        <p>${visitor ? '体验访客预约时，请先由有权限的成员启用并打开邀请卡。' : '切换身份，体验从活动招募到服务时长核定的全过程。'}</p>
        <button type="button" class="button link" data-action="help">查看演示步骤 ${icon('arrow', 16)}</button>
      </div>
    </aside>`
}

function primaryAction(e) {
  const { can } = e
  if (can.confirm) return button('confirm', e.confirmLabel, 'primary main-action', 'check')
  if (can.checkin) return button('checkin', '现场签到', 'primary main-action', 'check')
  if (can.book) return button('book', '立即预约', 'primary main-action', 'ticket')
  if (can.share) return button('invite', '打开邀请卡', 'primary', 'ticket')
  if (can.enroll) return button('enroll', e.enrollLabel, 'primary main-action', 'plus')
  if (can.resubmit) return button('resubmit', '修改申请', 'primary main-action', 'edit')
  if (can.review)
    return html`<div class="flex wrap">${button('rejectEvent', '退回', 'light')}${can.approve && button('acceptEvent', '通过并发布', 'primary', 'check')}</div>`
  if (can.withdraw) return button('withdraw', '取消岗位报名', 'light')
  if (can.release) return button('release', '取消预约', 'light')
  return ''
}

function staffing(e) {
  const s = e.status.staff
  return html`<section class="staff-block">
    <div class="flex between"><h3 class="flex">${icon('users', 20)}${e.role}招募</h3><span class="small">${e.signupLabel}</span></div>
    <div class="staff-metric flex between">
      <div><strong>${s.confirmed}</strong><span> / ${s.minimum} 人</span></div>
      <span class="badge ${s.missing ? 'warm' : ''}">${s.missing ? e.staffMessage : html`${icon('check', 14)} 已达标`}</span>
    </div>
    <div class="rail" role="progressbar" aria-label="最低人员要求" aria-valuenow="${e.progress}" aria-valuemin="0" aria-valuemax="100">
      <div style="width:${e.progress}%"></div>
    </div>
    <div class="small">最低 ${s.minimum} 人 · ${s.maximum === null ? '报名无上限' : '最多 ' + s.maximum + ' 人'}</div>
    ${e.onsiteLabel && html`<p class="small">${e.onsiteLabel}</p>`}
    ${(e.can.share || e.can.confirm) && e.can.enroll && button('enroll', e.enrollLabel, 'link', 'plus')}
    ${(e.can.share || e.can.confirm) && e.can.withdraw && button('withdraw', '取消岗位报名', 'link')}
    ${e.signup === 'assigned' && e.can.assign && html`<div class="more">${e.candidates.length ? button('assign', '指派成员', 'soft mini', 'plus') : '暂无可指派成员'}</div>`}
  </section>`
}

function audience(e) {
  const { audience: a, opening } = e.status
  const allowed = ['full', 'open'].includes(opening)
  return html`<section class="booking-block">
    <div class="flex between"><h3 class="flex">${icon('ticket', 20)}${e.unit}预约</h3>
      <span class="booking-status ${allowed ? 'open' : ''}">${icon(allowed ? 'check' : 'lock', 14)} ${e.audienceState}</span>
    </div>
    <div class="staff-metric">
      <strong>${e.isFamily ? a.remaining : a.peopleLeft}</strong><span> ${e.isFamily ? '个儿童名额' : '个剩余名额'}</span>
    </div>
    <div class="small">${e.isFamily ? '按儿童人数占位 · ' + (e.audience.capacity.people ? '总人数上限 ' + e.audience.capacity.people + ' 人' : '不限总人数') : '每人限约 1 个名额'}</div>
    ${e.staffVisible && e.steps.length > 0 && html`<div class="steps">${e.steps.map((step, i) => html`${i > 0 ? icon('right', 14) : ''}<span class="${step.current || step.done ? 'tone' : ''}">${step.done ? icon('check', 13) : ''}${step.name}</span>`)}</div>`}
    ${!e.staffVisible && e.isFamily && html`<div class="small">每户至少一位成人和一位儿童。</div>`}
    ${e.myBooking && html`<div class="note more">已预约 · ${e.myBookingText}</div>`}
  </section>`
}

function operations(e) {
  if (!e.own || !['published', 'checkin', 'running'].includes(e.stage)) return ''
  return html`<section class="block ops">
    <div class="flex between wrap">
      <h3>现场签到</h3>
      ${
        e.checkin
          ? html`<div class="flex wrap">${e.can.renewCode && button('renewCode', '刷新签到码', 'soft mini', 'reset')}${e.can.begin && button('begin', '正式开场', 'primary mini')}${e.can.delay && button('delay', '延迟开场', 'soft mini')}${e.can.close && button('close', '结束活动', 'primary mini')}${e.can.close && button('abort', '中止活动', 'warn mini')}</div>`
          : e.can.openPaper
            ? button('openPaper', '事后核对纸质签到表', 'soft mini')
            : e.can.start
              ? button('start', '开启现场签到', 'primary mini', 'check')
              : html`<span class="small">${e.startReason}</span>`
      }
    </div>
    ${e.kickoffNote && html`<p class="small more">${e.kickoffNote}</p>`}
    ${e.can.beginPaper && button('beginPaper', '补录实际开场', 'primary mini')}
    ${e.checkin && e.can.renewCode && html`<div class="note more"><b class="code">${e.checkin.code}</b><small>${e.checkin.expired ? '签到码已过期，请刷新。' : '请仅在现场展示 · 有效至 ' + e.checkin.expires}</small></div>`}
  </section>`
}

function roster(e) {
  if (!e.showRoster) return ''
  return html`<section class="block"><div class="flex between"><h3>岗位名单</h3><small>${e.roster.length} 人</small></div>
    ${e.roster.map(
      (row) => html`<div class="list-row flex wrap">
      <div class="avatar">${row.name.slice(0, 1)}</div><strong class="grow">${row.name}</strong><small>${row.detail}</small>
      ${row.decide && html`${button('reject', '拒绝', 'light mini', '', row.userId)}${button('accept', '通过', 'primary mini', '', row.userId)}`}
      ${row.backfill && button('backfill', '纸质补录', 'soft mini', 'edit', row.userId)}
      ${row.replace && e.substitutes.length > 0 && button('substitute', '安排替补', 'light mini', '', row.userId)}
      ${row.settle && button('settle', '核定时长', 'primary mini', '', row.userId)}
      ${row.grant && button('grant', '授予资质', 'primary mini', '', row.userId)}
    </div>`,
    )}
    ${!e.roster.length && html`<p class="small more">暂无报名</p>`}
  </section>
  ${
    e.audience &&
    html`<section class="block"><div class="flex between wrap"><h3>预约名单</h3><span class="small">${e.audienceCount}</span></div>
    ${e.reservations.map(
      (b) => html`<div class="list-row flex wrap">
      <div class="grow">${b.name}<small>${e.isFamily ? b.adults + ' 位成人 · ' + b.children + ' 位儿童' : '1 人'}</small>
      ${e.isFamily && html`<small>参与 ${b.parties.beneficiary} · 通知 ${b.parties.notify} · 确认 ${b.parties.confirmer}</small>`}
      ${b.task.delivery && html`<small>${b.task.stage === 'done' ? '已确认参与' : '待跟进'} ${b.task.delivery.note}</small>`}</div>
      ${
        e.own &&
        e.stage === 'running' &&
        html`${button('deliveryIssue', '待跟进', 'mini light', '', b.id)}
        ${b.task.stage !== 'done' && button('attend', '确认参与', 'mini soft', 'check', b.id)}`
      }
    </div>`,
    )}
  </section>`
  }
  ${button('projectExport', '交接至 VolunKit 项目', 'light mini', 'download')}`
}

function detail(e) {
  if (!e)
    return html`<section class="panel blank"><div>${icon('calendar', 38)}<h2>暂无可见活动</h2><p>切换分类，或从指定的邀请卡进入。</p></div></section>`
  return html`<article class="panel detail">
    <button class="back button link" data-action="back">${icon('back')}活动日程</button>
    <div class="hero"><img src="${e.cover}" alt=""><span>${icon('sprout', 16)}${e.template}</span></div>
    <div class="detail-body">
      <div class="title-row flex between">
        <div class="flex wrap grow"><h1>${e.title}</h1><span class="badge ${e.urgent ? 'warm' : ''}">${e.badge}</span></div>
        ${primaryAction(e)}
      </div>
      <div class="metadata flex wrap">
        <span>${icon('calendar', 16)}${e.when}</span>
        <span>${icon('location', 16)}${e.location}</span>
        ${e.staffVisible && html`<span>${icon('user', 16)}${terms.owner} · ${e.ownerName}</span>`}
      </div>
      ${e.approvalReason && html`<p class="small">内部发布 · ${e.approvalReason}</p>`}
      ${
        e.submission &&
        html`<p class="small">${e.submission.round ? '第 ' + e.submission.round + ' 轮 · ' : ''}${e.submission.by} ${e.submission.time ? e.submission.time + ' 提交' : ''} ${e.submission.decision}</p>
        ${e.submission.earlier.map((row) => html`<p class="small">曾退回 · ${row.start} ${row.title} · ${row.location} · ${row.feedback}</p>`)}`
      }
      ${(e.approvalBlocked || e.leadWarning || e.status.paused) && html`<div class="warning more">${e.approvalBlocked || e.leadWarning || '暂缓新增报名与预约，原有记录保留。'}</div>`}
      ${e.feedback && html`<div class="warning more">${e.feedback}</div>`}
      ${e.urgent && html`<div class="warning more">人员不足，暂停新增预约。原有预约已保留。 ${e.own && button('urgent', '复制补招文案', 'link', 'copy')}</div>`}
      ${e.can.share && html`<div class="sharing note between flex wrap more">邀请已启用，持卡人可以继续转发。${button('copyInvite', '复制邀请文案', 'link', 'copy')}</div>`}
      ${e.myParticipation && e.myParticipation.checkedAt !== null && html`<div class="note more">已完成现场签到 · ${e.hourText}</div>`}
      ${e.staffVisible && !e.own && !e.myParticipation && !e.myBooking && !e.can.enroll && e.status.live && e.enrollReason && html`<div class="warning more">${e.enrollReason}</div>`}
      <div class="stats ${e.staffVisible && e.audience ? 'two' : ''}">
        ${e.staffVisible && staffing(e)}
        ${e.audience && audience(e)}
      </div>
      ${operations(e)}
      <section class="block intro"><h3>活动说明</h3>
        <p>${e.note || '暂无补充说明'}</p>
        ${e.staffVisible && html`<div class="chips flex wrap"><span class="chip">${icon('users', 15)}${e.requirement}</span><span class="chip">${icon('clock', 15)}${e.hourText}</span></div>`}
      </section>
      ${roster(e)}
      ${e.paperRoster && html`<p class="small">纸质接续 · ${e.paperRoster.at} · ${e.paperRoster.reason}</p>`}
      ${e.paperStart && html`<p class="small">实际开场 ${e.began} · 补录于 ${e.paperStart.at} · ${e.paperStart.reason}</p>`}
      ${e.lastEndedHandoff && html`<p class="small">最近中止的申请 · ${e.lastEndedHandoff}</p>`}
      ${e.lastTakeover && html`<p class="small">最近移交 · ${e.lastTakeover.summary}</p>`}
      ${e.delayedTo && html`<p class="warning">延至 ${e.delayedTo} 开场，结束时间不变</p>`}
      ${e.handoff && html`<div class="note">交接待审 · ${e.handoff.name} · ${e.handoff.reason}${e.can.reviewHandoff && html`<div class="flex wrap">${button('rejectHandoff', '退回交接', 'light mini')}${button('approveHandoff', '批准交接', 'primary mini')}</div>`}</div>`}
      ${e.can.offerHandoff && e.successors.length > 0 && button('offerHandoff', '申请交接', 'soft mini', 'users')}
      ${e.can.takeover && (e.successors.length ? html`<div class="block">${button('takeover', '应急接管', 'soft mini', 'users')}</div>` : html`<p class="small">需要移交时，请先为另一位未报名或预约本场的在册成员授予负责人权限。</p>`)}
      ${e.can.cancel && html`<div class="block">${button('cancel', '取消整场活动', 'warn mini')}</div>`}
    </div>
  </article>`
}

module.exports = { schedule, detail }
