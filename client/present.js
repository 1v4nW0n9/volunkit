const { staffActions, needsAction } = require('../core/activity-card')
const { localTime } = require('../core/validate')

function hours(minutes) {
  return String(Math.round((minutes / 60) * 100) / 100)
}

function palette(theme) {
  const values = theme.primary
    .slice(1)
    .match(/../g)
    .map((hex) => {
      const v = parseInt(hex, 16) / 255
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
    })
  const light = values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722 > 0.179
  const ink = light ? '#153b35' : theme.primary
  const fg = light ? '#0c201c' : '#ffffff'
  return [
    '--primary:' + theme.primary,
    '--on-primary:' + fg,
    '--ink:' + ink,
    '--accent:' + theme.accent,
    '--corner:' + theme.radius + 'px',
    '--title-font:' + (theme.font === 'serif' ? '"Songti SC","Noto Serif CJK SC",serif' : 'inherit'),
  ].join(';')
}

function badge(e, terms) {
  if (e.stage !== 'published')
    return {
      pending: '待审批',
      returned: '待修改',
      checkin: '签到中',
      running: e.onPaper ? '事后核对' : '进行中',
      closed: e.interrupted ? '已中止' : '已结束',
      cancelled: '已取消',
    }[e.stage]
  if (e.myBooking) return '已预约'
  if (e.myParticipation) return e.myParticipation.status === 'pending' ? '报名待审' : '已报名'
  if (e.status.paused) return '暂停新增'
  if (e.urgent) return '紧急补招'
  if (e.can.confirm) return '待你确认'
  if (!e.status.live) return '报名截止'
  if (e.status.opening === 'open') return '预约中'
  if (e.status.opening === 'scheduled') return '即将开放'
  if (e.status.opening === 'full') return '预约已满'
  if (e.status.opening === 'paused') return '暂停预约'
  if (e.status.recruiting === 'full') return '招募已满'
  if (e.status.opening === 'event_owner') return '待' + terms.owner + '确认'
  if (e.status.opening === 'publisher') return '待' + terms.publisher + '确认'
  return e.signup === 'assigned' ? '安排中' : '招募中'
}

function dateInfo(start, end) {
  const date = start.slice(0, 10)
  const day = date.slice(8)
  const month = Number(date.slice(5, 7)) + '月'
  const week = '周' + '日一二三四五六'[new Date(date + 'T00:00:00Z').getUTCDay()]
  const time = start.slice(11) + ' – ' + (end.slice(0, 10) === date ? '' : '次日 ') + end.slice(11)
  return {
    date,
    month,
    day,
    week,
    time,
    when: date.slice(0, 4) + '年' + month + Number(day) + '日 ' + week + '  ' + time,
  }
}

function eventInfo(e, site) {
  const { team } = site.config
  const { terms } = team
  const { opening, staff, audience } = e.status
  const isFamily = !!e.audience && e.audience.unit === 'household'
  const unit = isFamily ? terms.household : terms.individual
  const audienceState = {
    staffing: '待人员达标',
    event_owner: '待' + terms.owner + '确认',
    publisher: '待' + terms.publisher + '确认',
    open: '开放预约',
    scheduled: e.opensAt + ' 开放',
    paused: '暂停新增',
    full: '名额已满',
    closed: '暂未开放',
    none: '',
  }[opening]
  const stepNames = { event_owner: terms.owner + '确认', publisher: terms.publisher + '确认' }
  const steps = e.approvals
    ? e.approvals.map((key, i) => ({
        key,
        name: stepNames[key],
        done: i < e.confirmedSteps,
        current: key === opening,
      }))
    : []
  const q = e.requirements || []
  const requirement = ['在册成员', ...q].join(' · ')
  const signupLabel = { instant: '直接报名', review: '审核报名', assigned: '负责人指派' }[e.signup] || ''
  const enrollLabel = (e.signup === 'review' ? '申请' : '报名') + e.role
  const confirmLabel =
    opening === 'publisher'
      ? '启用邀请'
      : (e.approvals || []).includes('publisher')
        ? '确认人员达标'
        : '开放' + unit + '预约'
  const dates = dateInfo(e.start, e.end)
  const shareTitle = team.inviteTitle.split('{title}').join(e.title)
  const shareText =
    shareTitle +
    '\n' +
    dates.when +
    '\n' +
    e.location +
    (e.opensAt ? '\n统一开放时间 ' + e.opensAt : '') +
    '\n请从活动邀请卡进入预约。'
  const urgentText = e.urgent
    ? '【紧急补招】' +
      e.title +
      ' 尚缺 ' +
      staff.missing +
      ' 名' +
      e.role +
      '。\n' +
      dates.when +
      '，' +
      e.location +
      '。\n请符合条件的伙伴尽快在' +
      team.brand.name +
      '内报名。'
    : ''
  const booked = e.myBooking
  const myBookingText = booked
    ? booked.name +
      (isFamily ? ' · ' + booked.adults + ' 位成人、' + booked.children + ' 位儿童' : ' · 1 人') +
      (booked.stage === 'done' ? ' · 已确认参与' : booked.stage === 'issue' ? ' · 待核对' : '')
    : ''
  const audienceCount = audience
    ? isFamily
      ? audience.count +
        ' 户 · ' +
        audience.adults +
        ' 位成人 · ' +
        audience.children +
        ' 位儿童 · 共 ' +
        audience.people +
        ' 人'
      : '已预约 ' + audience.people + ' 人 · 容量 ' + e.audience.capacity.people + ' 人'
    : ''
  const roster = (e.roster || []).map((row) => {
    const checked = row.checkedAt !== null
    const detail =
      row.status === 'replaced'
        ? '已替补 · ' + row.reason
        : row.unfit || (row.substitute ? '替补到岗' : '')
    return {
      ...row,
      detail: [
        detail,
        row.outcome
          ? row.outcome.minutes
            ? row.outcome.minutes + ' 分钟'
            : '已授予资质'
          : checked
            ? localTime(row.checkedAt).slice(11) + ' 签到'
            : row.status === 'pending'
              ? '待审核'
              : row.status === 'replaced'
                ? ''
                : '已确认',
        row.amendment
          ? '补录于 ' + localTime(row.amendment.recordedAt) + ' · ' + row.amendment.reason
          : '',
      ]
        .filter(Boolean)
        .join(' · '),
      replace: e.can.substitute && row.status === 'confirmed' && (!checked || !!row.unfit),
      backfill: e.can.backfill && !checked && row.status === 'confirmed' && !row.unfit,
      ...staffActions(e, row),
    }
  })
  const actionCount = roster.filter((p) => p.decide || p.settle || p.grant).length
  return {
    ...e,
    ...dates,
    onsiteLabel:
      staff && ['checkin', 'running', 'closed'].includes(e.stage)
        ? `原报名 ${staff.registered} 人 · 可上岗 ${staff.confirmed} 人 · 已签到 ${staff.arrived} 人，其中合格 ${staff.checked} 人`
        : '',
    roster,
    actionCount,
    unit,
    isFamily,
    cover: site.images[e.art] || site.images[team.brand.cover],
    badge: badge(e, terms),
    steps,
    requirement,
    signupLabel,
    enrollLabel,
    confirmLabel,
    audienceState,
    audienceCount,
    shareTitle,
    shareText,
    urgentText,
    myBookingText,
    progress: staff ? Math.min(100, Math.round((staff.confirmed * 100) / staff.minimum)) : 0,
    staffMessage: staff ? (staff.missing ? '还差 ' + staff.missing + ' 人' : '人数已达标') : '',
    spots: audience
      ? isFamily
        ? '可约儿童 ' + audience.remaining + ' 人'
        : '剩余 ' + audience.remaining + ' 人'
      : '',
    kickoffNote: e.can.beginPaper
      ? '已过计划结束时间。请先补齐纸质签到，再按记录核对实际开场。未举办请取消。'
      : e.stage === 'checkin'
        ? e.beginReason ||
          (e.grantName
            ? '正式开场后，才可在名单中确认培训结果。'
            : e.hourPolicy === 'approved_minutes'
              ? '正式开场后为已签到人员核定时长。'
              : '请核对人员后正式开场。')
        : '',
    hourText:
      e.hourPolicy === 'approved_minutes'
        ? '正式开场后为已签到人员核定时长'
        : e.grantName
          ? '培训后可授予「' + e.grantName + '」'
          : '仅记录出勤',
    task: needsAction(e, actionCount > 0),
    archived: ['closed', 'cancelled'].includes(e.stage),
    enrolled: !!e.myParticipation || !!e.myBooking,
  }
}

function describe(m, team) {
  const qualifications = Object.entries(m.qualifications).map(
    ([k, expiry]) =>
      (team.qualifications[k] || k) +
      (expiry === null ? '' : ' · 有效至 ' + localTime(expiry).slice(0, 10)),
  )
  const labels = {
    applying: '入队待审',
    active: '在册成员',
    declined: '申请退回',
    suspended: '已暂停',
    visitor: '访客',
  }
  const roles = m.roles.map((key) => team.terms[key])
  if (m.superAdmin) roles.push('超级管理员')
  else if (m.admin) roles.push(team.terms.admin)
  return {
    ...m,
    roleLabel: roles.join(' · ') || (m.status === 'active' ? team.terms.member : labels[m.status]),
    statusLabel: labels[m.status],
    qualificationLabel: qualifications.join('、') || '暂无资质',
  }
}

function present(view, site) {
  const { team } = site.config
  const me = describe(view.me, team)
  const events = view.events.map((e) =>
    view.paging?.events
      ? {
          ...e,
          badge: badge(e, team.terms),
          when: dateInfo(e.start, e.end).when,
          cover: site.images[e.art] || site.images[team.brand.cover],
        }
      : eventInfo(e, site),
  )
  const members = (view.members || []).map((m) => describe(m, team))
  return {
    ...view,
    me,
    events,
    members,
    hours: hours(view.totalMinutes),
    currentCount: view.currentCount ?? events.filter((e) => !e.archived).length,
    enrolled: view.enrolled ?? events.filter((e) => e.enrolled).length,
    tasks: view.tasks ?? events.filter((e) => e.task).length,
    applications: view.applications ?? members.filter((m) => m.status === 'applying').length,
    records: view.records.map((r) => ({ ...r, hours: hours(r.minutes) })),
  }
}

function createForm(template, values) {
  const { title, location, note, date, time } = values
  const fields = { title, location, note, start: date + ' ' + time }
  if (!template) return fields
  const overrides = { minutes: Number(values.minutes), minimum: Number(values.minimum) }
  if (template.audience) {
    overrides.people =
      values.people === '' && template.audience.unit === 'household' ? null : Number(values.people)
    if (template.audience.unit === 'household') overrides.children = Number(values.children)
  }
  return { ...fields, templateId: template.id, templateVersion: template.version, overrides }
}

module.exports = { present, palette, hours, createForm }
