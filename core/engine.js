const {
  resetOpening,
  nextId,
  notify,
  interested,
  requireOwner,
  requireAdmin,
} = require('./event-helpers')
const { ownership, onsite, finish, endHandoff } = require('./onsite')
const { needsOpsVersion } = require('./operations')
const { replay, record } = require('./history')
const { ensure, copy, text, oneOf, bool, object, legacyLine } = require('./validate')
const rules = require('./rules')
const { snapshot } = require('./config')
const service = require('./service')
const { actorFor, checkTeam, decision, holds } = require('./organization/authority')
const review = require('./review')
const {
  syncMember,
  checkVersion,
  checkRoles,
  checkQualifications,
  journal,
} = require('./organization/appointments')

function emptyState(teamKey) {
  return {
    schema: 1,
    teamKey,
    revision: 0,
    serial: 0,
    members: [],
    events: [],
    messages: [],
    records: [],
    audit: [],
  }
}

function userFor(state, ctx) {
  return actorFor(state, ctx)
}

function checkContext(state, ctx) {
  ensure(
    ctx && typeof ctx.actorId === 'string' && ctx.actorId && Number.isSafeInteger(ctx.now),
    'AUTH',
    '请重新登录',
  )
  checkTeam(state, ctx)
}

// Re-evaluate current qualifications on every change. The policy snapshot and the
// old participation are retained even if a member is no longer eligible.
function reconcile(state, ctx, event) {
  if (event.stage !== 'published') return
  const shift = event.shift
  for (const p of shift.participants) {
    if (!['pending', 'confirmed'].includes(p.status)) continue
    const person = rules.memberOf(state, p.userId)
    if (!rules.eligibility(event, person)) continue
    p.status = 'disqualified'
    p.endedAt = ctx.now
    notify(state, ctx, p.userId, event, '在册状态或资质发生变化，岗位报名已失效。')
    notify(state, ctx, event.ownerId, event, person.name + ' 的岗位报名已失效，请检查人员配备。')
  }
  const need = rules.staffing(state, event).missing
  if (!event.rules.audience) return
  if (need > 0) {
    // Even before the first confirmation a reviewer may have opened a
    // ready roster. Replacing a missing volunteer starts a new round.
    if (shift.wasReady && !shift.confirmations.length && !shift.invite)
      resetOpening(state, ctx, event, 'shortage')
    shift.wasReady = false
    if (shift.confirmations.length || (shift.invite && !shift.paused)) {
      resetOpening(state, ctx, event, 'shortage')
      shift.paused = true
      notify(
        state,
        ctx,
        event.ownerId,
        event,
        '已暂停新增预约，尚缺 ' + need + ' 名' + event.rules.staff.role + '。原预约保留。',
      )
    }
    return
  }
  shift.wasReady = true
  if (shift.confirmations.length === event.rules.opening.approvals.length) {
    shift.paused = false
    if (!shift.invite) shift.invite = ctx.token()
  }
}

function manageMember(state, ctx, cmd, user) {
  requireAdmin(user)
  const target = state.members.find((m) => m.id === cmd.userId)
  ensure(target && target.id !== user.id, 'FORBIDDEN', '成员不存在或正在尝试修改自己的授权')
  oneOf(cmd.status, ['active', 'suspended', 'declined'], '成员状态')
  const previous = { ...target }
  checkRoles(cmd.roles)
  checkQualifications(ctx.config.team, cmd.qualifications)
  if (cmd.status !== 'active' || (!state.organization && !cmd.roles.includes('owner'))) {
    ensure(
      !state.events.some((e) => e.ownerId === target.id && !['closed', 'cancelled'].includes(e.stage)),
      'OWNER_BUSY',
      '该成员仍有负责中的活动，请先在活动详情移交、结清或取消活动',
    )
  }
  if (cmd.status === 'declined') ensure(target.status === 'applying', 'STAGE', '只能退回待审核的申请')
  target.status = cmd.status
  let disabledGrant
  if (target.status !== 'active') {
    const grant = state.workspace?.grants.find((g) => g.userId === target.id)
    if (grant?.enabled) {
      disabledGrant = {
        role: grant.role,
        batchId: grant.batchId,
        accessVersion: state.workspace.accessVersion,
      }
      grant.enabled = false
      state.workspace.accessVersion = state.revision + 1
    }
  }
  target.roles = cmd.status === 'active' ? [...cmd.roles] : []
  target.qualifications = cmd.status === 'active' ? copy(cmd.qualifications) : {}
  const interrupted = state.organization && syncMember(state, ctx, cmd, user, previous, disabledGrant)
  notify(
    state,
    ctx,
    target.id,
    null,
    cmd.status === 'active'
      ? '成员权限或资质已更新。'
      : cmd.status === 'declined'
        ? '入队申请已退回，请与团队核实后重试。'
        : '成员资格已暂停。' +
          (interrupted ? '待接收的超级管理员移交已中止。' : '') +
          (disabledGrant ? '协作项目授权已停用。' : ''),
  )
  return { userId: target.id }
}

function create(state, ctx, cmd, user) {
  ensure(rules.hasRole(user, 'owner'), 'FORBIDDEN', '需要发起活动的权限')
  const policy = snapshot(ctx.config, cmd.templateId, cmd.overrides, cmd.templateVersion)
  const { allowed, pending, ...basis } = decision(state, ctx, user, policy)
  ensure(allowed, 'FORBIDDEN', '没有该模板的发起岗位或有效资质')
  if (state.organization) ensure(cmd.templateVersion === policy.version, 'TEMPLATE', '请核对模板版本')
  const event = {
    id: nextId(state, 'e'),
    ownerId: user.id,
    creatorId: user.id,
    submittedBy: user.id,
    submittedAt: ctx.now,
    reviewVersion: 0,
    ...review.eventFields(cmd, ctx.now),
    createdAt: ctx.now,
    stage: pending ? 'pending' : 'published',
    approval: {
      ...basis,
      at: ctx.now,
      organizationVersion: state.organization?.version || 0,
      by: user.id,
    },
    rules: policy,
    qualificationNames: copy(ctx.config.team.qualifications),
    feedback: '',
    shift: {
      id: nextId(state, 's'),
      participants: [],
      bookings: [],
      confirmations: [],
      paused: false,
      invite: null,
      checkin: null,
    },
  }
  state.events.unshift(event)
  return { eventId: event.id }
}

function updateEvent(state, ctx, cmd, user, event) {
  if (cmd.type === 'resubmit') return review.resubmit(state, ctx, cmd, user, event)
  if (cmd.type === 'review') return review.review(state, ctx, cmd, user, event)
  if (cmd.type === 'cancel') {
    requireOwner(event, user)
    ensure(
      ['published', 'pending', 'returned', 'checkin'].includes(event.stage),
      'STAGE',
      '已开场请使用中止活动',
    )
    if (event.stage === 'returned') event.returnedFeedback = event.feedback
    event.cancelledBy = user.id
    event.feedback = text(cmd.reason, '取消原因', 160)
    event.shift.finalStaff = rules.staffing(state, event)
    event.shift.checkin = null
    event.closedAt = ctx.now
    event.stage = 'cancelled'
    event.shift.invite = null
    for (const id of interested(event)) notify(state, ctx, id, event, '活动已取消，' + event.feedback)
    for (const row of [...event.shift.participants, ...event.shift.bookings]) {
      if (['pending', 'confirmed'].includes(row.status)) {
        row.status = 'cancelled'
        row.endedAt = ctx.now
      }
    }
    return
  }
  if (cmd.type === 'close') {
    requireOwner(event, user)
    ensure(event.stage === 'running', 'STAGE', '本场尚未开始或已结束')
    finish(state, event, ctx)
  }
}

// Previous clients addressed a signup by account. That is unambiguous
// only until the first withdrawal, rejection or replacement.
function checkRow(rows, row, id) {
  ensure(
    (id === row.id && typeof id === 'string') ||
      (id === undefined && rows.filter((r) => r.userId === row.userId).length === 1),
    'STALE',
    '报名或预约已更新，请刷新后核对当前记录',
  )
}

function recruit(state, ctx, cmd, user, event) {
  const shift = event.shift
  if (cmd.type === 'withdraw') {
    ensure(event.stage === 'published', 'STAGE', '签到开始后不能自行取消')
    const p = rules.participant(event, user.id)
    ensure(p, 'NOT_FOUND', '没有可撤销的岗位报名')
    checkRow(shift.participants, p, cmd.participationId)
    p.status = 'cancelled'
    p.endedAt = ctx.now
    notify(state, ctx, event.ownerId, event, user.name + ' 已取消' + event.rules.staff.role + '报名。')
    return
  }
  if (cmd.type === 'decide') {
    requireOwner(event, user)
    ensure(rules.accepting(event, ctx.now), 'CLOSED', '报名已截止')
    const p = rules.participant(event, cmd.userId)
    ensure(p && p.status === 'pending', 'STAGE', '该申请不可审核')
    checkRow(shift.participants, p, cmd.participationId)
    bool(cmd.accept, '审核结果')
    if (cmd.accept) {
      ensure(!rules.staffing(state, event).full, 'FULL', '岗位人数已满')
      const why = rules.eligibility(event, rules.memberOf(state, p.userId))
      ensure(!why, 'INELIGIBLE', why)
    }
    p.status = cmd.accept ? 'confirmed' : 'rejected'
    p.decidedAt = ctx.now
    p.decidedBy = user.id
    notify(state, ctx, p.userId, event, cmd.accept ? '岗位报名已通过。' : '岗位报名未通过。')
    return
  }
  const manual = cmd.type === 'assign'
  if (manual) requireOwner(event, user)
  const person = manual ? rules.memberOf(state, cmd.userId) : user
  rules.checkStaff(state, event, person, ctx.now, manual)
  const pending = event.rules.staff.signup === 'review'
  shift.participants.push({
    id: nextId(state, 'p'),
    userId: person.id,
    at: ctx.now,
    status: pending ? 'pending' : 'confirmed',
    checkedAt: null,
    outcome: null,
  })
  if (manual)
    notify(
      state,
      ctx,
      person.id,
      event,
      '你已被安排担任' + event.rules.staff.role + '，如不能到场请及时取消。',
    )
  else
    notify(
      state,
      ctx,
      event.ownerId,
      event,
      person.name +
        (pending ? ' 提交了岗位申请，等待审核。' : ' 已报名' + event.rules.staff.role + '。'),
    )
}

function reserve(state, ctx, cmd, user, event) {
  if (cmd.type === 'deliver') {
    requireOwner(event, user)
    ensure(event.stage === 'running', 'STAGE', '请在活动进行中核对参与情况')
    const row = event.shift.bookings.find((b) => b.id === cmd.bookingId && b.status === 'confirmed')
    ensure(row, 'NOT_FOUND', '没有这笔有效预约')
    oneOf(cmd.stage, ['issue', 'done'], '参与结果')
    ensure(
      (cmd.receiptVersion === undefined ? 0 : cmd.receiptVersion) === (row.receiptVersion || 0),
      'STALE',
      '参与结果已变化，请刷新后核对',
    )
    if (row.task?.delivery) {
      row.previousReceipts ??= []
      row.previousReceipts.push({
        stage: row.task.stage,
        delivery: row.task.delivery,
        actor: row.receivedBy || null,
      })
    }
    row.receiptVersion = state.revision + 1
    row.receivedBy = user.id
    row.task = service.progress(row.task || service.newTask(), cmd, {
      actor: legacyLine(user.name, '活动负责人'),
      now: ctx.now,
    })
    notify(
      state,
      ctx,
      row.userId,
      event,
      cmd.stage === 'done' ? '本次参与已确认。' : '参与情况待核对，请联系负责人。',
    )
    return
  }
  if (cmd.type === 'confirm') {
    const step = rules.status(state, event, ctx.now).opening
    ensure(rules.canConfirm(event, user, step), 'FORBIDDEN', '当前人员配备或确认顺序不允许此操作')
    ensure(
      (cmd.openingVersion === undefined ? 0 : cmd.openingVersion) === (event.shift.openingVersion || 0),
      'STALE',
      '开放条件已变化，请刷新后重新核对',
    )
    event.shift.confirmations.push({ step, by: user.id, at: ctx.now })
    if (step === 'publisher') notify(state, ctx, event.ownerId, event, '邀请已启用，可以在群内转发。')
    return
  }
  if (cmd.type === 'release') {
    ensure(event.stage === 'published', 'STAGE', '本场已开始或已结束')
    const b = rules.booking(event, user.id)
    ensure(b, 'NOT_FOUND', '没有可取消的预约')
    checkRow(event.shift.bookings, b, cmd.bookingId)
    b.status = 'cancelled'
    b.endedAt = ctx.now
    notify(
      state,
      ctx,
      event.ownerId,
      event,
      b.name + ' 已取消预约，释放 ' + (b.adults + b.children) + ' 人的名额。',
    )
    return
  }
  rules.checkBooking(state, event, user, cmd.token, ctx.now)
  const counts = rules.allocate(event, cmd.adults, cmd.children)
  const name = text(cmd.name, '预约称呼', 20)
  event.shift.bookings.push({
    id: nextId(state, 'b'),
    userId: user.id,
    name,
    parties: service.parties(cmd.parties, name),
    task: service.newTask(),
    ...counts,
    status: 'confirmed',
    at: ctx.now,
  })
  notify(
    state,
    ctx,
    event.ownerId,
    event,
    name + ' 已预约，共 ' + (counts.adults + counts.children) + ' 人。',
  )
}

function attendance(state, ctx, cmd, user, event) {
  const shift = event.shift
  const offline = cmd.type === 'openPaper'
  if (cmd.type === 'start' || cmd.type === 'renewCode' || offline) {
    requireOwner(event, user)
    if (cmd.type === 'start' || offline) {
      if (offline) {
        ensure(
          event.stage === 'published' && rules.paperWindow(event, ctx.now),
          'STAGE',
          '仅可为已过计划结束时间的已发布活动核对纸质记录',
        )
        event.paperRoster = { at: ctx.now, by: user.id, reason: text(cmd.reason, '补录依据', 100) }
      } else rules.mayStart(state, event, ctx)
      event.stage = 'checkin'
      shift.invite = null
      shift.openedAt = ctx.now
      for (const row of shift.participants.filter((p) => p.status === 'pending')) {
        row.status = 'rejected'
        notify(state, ctx, row.userId, event, '本场名单已锁定，未确认的岗位申请已关闭。')
      }
      if (offline) {
        shift.checkin = { code: '', expiresAt: ctx.now, attempts: {} }
        return
      }
    } else ensure(['checkin', 'running'].includes(event.stage), 'STAGE', '本场未在签到')
    const end = rules.endTime(event)
    ensure(ctx.now < end, 'LATE', '已超过本场计划结束时间')
    shift.checkin = { code: ctx.code(), expiresAt: Math.min(ctx.now + 15 * 60000, end), attempts: {} }
    return
  }
  const p = rules.participant(event, user.id)
  ensure(
    ['checkin', 'running'].includes(event.stage) && p && p.status === 'confirmed',
    'FORBIDDEN',
    '仅本场已确认的成员可签到',
  )
  ensure(p.checkedAt === null, 'DUPLICATE', '你已经签到')
  const why = rules.eligibility(event, user)
  ensure(!why, 'INELIGIBLE', why)
  const check = shift.checkin
  ensure(ctx.now < rules.endTime(event), 'LATE', '已超过本场计划结束时间')
  ensure(check && check.expiresAt > ctx.now, 'EXPIRED', '签到码已过期，请联系现场负责人刷新')
  const attempts = check.attempts[p.id] || 0
  ensure(attempts < 5, 'LOCKED', '尝试次数已达上限，请联系现场负责人刷新')
  if (typeof cmd.code !== 'string' || cmd.code !== check.code) {
    // Unlike other rejected commands, a failed code attempt MUST commit its counter.
    check.attempts[p.id] = attempts + 1
    return { ok: false, code: 'WRONG_CODE', message: '签到码不正确，还可尝试 ' + (4 - attempts) + ' 次' }
  }
  p.checkedAt = ctx.now
  notify(state, ctx, event.ownerId, event, user.name + ' 已签到。')
}

function settle(state, ctx, cmd, user, event) {
  requireOwner(event, user)
  ensure(cmd.userId !== user.id, 'FORBIDDEN', '不能自行核定')
  const p = event.shift.participants.find(
    (row) =>
      row.userId === cmd.userId &&
      ['confirmed', 'replaced'].includes(row.status) &&
      row.checkedAt !== null,
  )
  ensure(p, 'ATTENDANCE', '必须先完成现场签到')
  ensure(['running', 'closed'].includes(event.stage), 'STAGE', '请先确认正式开场')
  ensure(!p.outcome, 'DUPLICATE', '该参与记录已结算')
  const policy = event.rules.settlement
  const member = rules.memberOf(state, p.userId)
  const base = { by: user.id, at: ctx.now }
  if (cmd.type === 'grant') {
    const key = policy.grant
    ensure(key && policy.hours === 'none', 'POLICY', '本场没有资质授予规则')
    ensure(
      member.status === 'active' && Object.keys(ctx.config.team.qualifications).includes(key),
      'INELIGIBLE',
      '成员或资质已失效',
    )
    member.qualifications[key] = null
    p.outcome = { ...base, grant: key }
    notify(
      state,
      ctx,
      p.userId,
      event,
      '培训已确认，获得「' + event.qualificationNames[key] + '」资质。',
    )
    return
  }
  ensure(policy.hours === 'approved_minutes', 'POLICY', '本场不计服务工时')
  const minutes = service.approvedMinutes({
    checkedAt: p.checkedAt,
    member: p.userId,
    approvedBy: user.id,
    minutes: cmd.minutes,
    maximum: event.rules.minutes,
  })
  const id = nextId(state, 'r')
  p.outcome = { ...base, minutes, recordId: id }
  const { prefix, name } = ctx.config.team.card
  state.records.unshift({
    id,
    userId: p.userId,
    name: member.name,
    eventId: event.id,
    title: event.title,
    template: event.rules.name,
    startsAt: event.startsAt,
    shiftId: event.shift.id,
    participationId: p.id,
    checkedAt: p.checkedAt,
    minutes,
    approvedAt: ctx.now,
    approvedBy: user.id,
    cardName: name,
    number: prefix + '-' + id.slice(1).toUpperCase().padStart(6, '0'),
  })
  notify(state, ctx, p.userId, event, '已核定 ' + minutes + ' 分钟服务时长，可在个人记录中查看。')
}

const handlers = {
  openPaper: attendance,
  beginPaper: onsite,
  takeover: ownership,
  offerHandoff: ownership,
  reviewHandoff: ownership,
  substitute: onsite,
  delay: onsite,
  begin: onsite,
  abort: onsite,
  backfill: onsite,
  resubmit: updateEvent,
  review: updateEvent,
  cancel: updateEvent,
  close: updateEvent,
  enroll: recruit,
  assign: recruit,
  decide: recruit,
  withdraw: recruit,
  confirm: reserve,
  book: reserve,
  deliver: reserve,
  release: reserve,
  start: attendance,
  renewCode: attendance,
  checkin: attendance,
  settle,
  grant: settle,
}

function dispatch(state, ctx, cmd) {
  const user = userFor(state, ctx)
  if (cmd.type === 'maintain') {
    requireAdmin(user)
    return {}
  }
  if (cmd.type === 'apply') {
    ensure(
      !(user.superAdmin && state.organization?.founderPending),
      'STAGE',
      '请在「组织运营」办理首次建队登记',
    )
    ensure(['visitor', 'declined'].includes(user.status), 'STAGE', '请勿重复申请')
    ensure(
      state.members.filter((m) => m.status === 'applying').length < 100,
      'PENDING_LIMIT',
      '待审申请已达 100 人，请先联系管理员审核',
    )
    const member = {
      id: user.id,
      name: text(cmd.name, '成员称呼', 20),
      status: 'applying',
      roles: [],
      qualifications: {},
      at: ctx.now,
    }
    if (user.status === 'declined') Object.assign(rules.memberOf(state, user.id), member)
    else state.members.push(member)
    return {}
  }
  if (cmd.type === 'member') return manageMember(state, ctx, cmd, user)
  if (cmd.type === 'read') {
    for (const msg of state.messages) if (msg.to === user.id) msg.read = true
    return {}
  }
  if (cmd.type === 'create') return create(state, ctx, cmd, user)
  ensure(Object.prototype.hasOwnProperty.call(handlers, cmd.type), 'UNKNOWN', '不支持此操作')
  const event = state.events.find((e) => e.id === cmd.eventId)
  ensure(event && rules.canSee(event, user, cmd.token), 'NOT_FOUND', '活动不存在或无权查看')
  // A form opened before A → B → A may still name the current owner.
  if (
    event.ownerId === user.id &&
    [
      'resubmit',
      'offerHandoff',
      'cancel',
      'close',
      'decide',
      'assign',
      'deliver',
      'confirm',
      'start',
      'openPaper',
      'beginPaper',
      'renewCode',
      'settle',
      'grant',
      'backfill',
      'substitute',
      'delay',
      'begin',
      'abort',
    ].includes(cmd.type)
  ) {
    ensure(
      (cmd.ownerVersion ?? 0) === (event.lastTakeover?.revision || 0),
      'STALE',
      '负责人已变更，请刷新后重新操作',
    )
  }
  const previousStage = event.stage
  const result = handlers[cmd.type](state, ctx, cmd, user, event)
  if (event.handoff && (event.stage !== previousStage || !rules.transferable(event)))
    endHandoff(state, ctx, event, 'stage_changed')
  return { eventId: event.id, ...result }
}

// Identity, time, randomness and configuration are supplied by the adapter, never
// by the request. A rejected operation cannot leak partial mutations to the caller.
function execute(original, ctx, cmd) {
  checkContext(original, ctx)
  object(cmd, '请求')
  ensure(typeof cmd.type === 'string', 'INVALID', '请选择操作')
  const actor = actorFor(original, ctx)
  // Revocation also applies to cached replies and open forms.
  if (['member', 'maintain', 'takeover', 'reviewHandoff'].includes(cmd.type)) requireAdmin(actor)
  if (cmd.type === 'review') {
    const event = original.events.find((e) => e.id === cmd.eventId)
    ensure(holds(actor, event?.approval?.reviewer || 'admin'), 'FORBIDDEN', '需要当前有效的复核岗位')
  }
  const { before: prior, digest } = replay(original, ctx, cmd)
  if (prior) {
    return { state: original, result: copy(prior.result), replayed: true }
  }
  if (original.organization && needsOpsVersion(cmd.type))
    checkVersion(original.organization, cmd.opsVersion)
  if (cmd.type === 'read' && !original.messages.some((m) => m.to === ctx.actorId && !m.read)) {
    return { state: original, result: { ok: true }, replayed: false }
  }
  // The activity reducer never touches the project or undo payload. Only
  // member suspension can change the workspace's authorization metadata.
  const state = {
    ...original,
    members: ['member', 'apply', 'grant'].includes(cmd.type) ? copy(original.members) : original.members,
    events: original.events.map((event) =>
      event.stage === 'published' || event.id === cmd.eventId ? copy(event) : event,
    ),
    records: original.records.slice(),
    messages: cmd.type === 'read' ? original.messages.map((m) => ({ ...m })) : original.messages.slice(),
  }
  if (original.organization && ['member', 'grant'].includes(cmd.type))
    state.organization = copy(original.organization)
  if (cmd.type === 'member' && original.workspace)
    state.workspace = { ...original.workspace, grants: original.workspace.grants.map((g) => ({ ...g })) }
  for (const event of state.events) reconcile(state, ctx, event)
  const result = { ok: true, ...dispatch(state, ctx, cmd) }
  if (cmd.type === 'grant' && state.organization) {
    state.organization.version++
    journal(state, ctx, cmd, cmd.userId, rules.memberOf(original, cmd.userId).qualifications, {
      qualifications: rules.memberOf(state, cmd.userId).qualifications,
      eventId: cmd.eventId,
    })
  }
  const membershipChanged = cmd.type === 'member' || cmd.type === 'grant'
  for (const event of state.events)
    if (membershipChanged || event.id === result.eventId) reconcile(state, ctx, event)
  const details =
    cmd.type === 'takeover' || (cmd.type === 'reviewHandoff' && cmd.accept)
      ? { handover: copy(state.events.find((e) => e.id === cmd.eventId).lastTakeover) }
      : {}
  record(state, ctx, cmd, digest, copy(result), details)
  return { state, result, replayed: false }
}

module.exports = { emptyState, execute, checkContext, userFor }
