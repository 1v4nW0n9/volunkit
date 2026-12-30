const { replay, record } = require('./history')
const {
  ensure,
  copy,
  text,
  integer,
  oneOf,
  bool,
  object,
  parseTime,
  noteText,
  legacyLine,
} = require('./validate')
const rules = require('./rules')
const { snapshot } = require('./config')
const service = require('./service')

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
  return { ...rules.memberOf(state, ctx.actorId), admin: ctx.admin === true }
}

function checkContext(state, ctx) {
  ensure(
    ctx && typeof ctx.actorId === 'string' && ctx.actorId && Number.isSafeInteger(ctx.now),
    'AUTH',
    '请重新登录',
  )
  ensure(
    state && state.schema === 1 && ctx.config.team.key === state.teamKey,
    'DEPLOYMENT',
    '部署标识或数据版本不匹配',
  )
}

function nextId(state, prefix) {
  state.serial++
  return prefix + state.serial.toString(36)
}

function notify(state, ctx, to, event, message) {
  if (!to) return
  state.messages.unshift({
    id: nextId(state, 'm'),
    to,
    at: ctx.now,
    eventId: event ? event.id : null,
    title: event ? event.title : ctx.config.team.brand.team,
    body: message,
    read: false,
  })
}

function interested(event) {
  const { participants, bookings } = event.shift
  return new Set([
    event.ownerId,
    ...participants.filter((p) => ['pending', 'confirmed'].includes(p.status)).map((p) => p.userId),
    ...bookings.filter((b) => b.status === 'confirmed').map((b) => b.userId),
  ])
}

// Re-evaluate current qualifications on every change. The policy snapshot and the
// old participation are retained even if a member is no longer eligible.
function reconcile(state, ctx, event) {
  if (event.stage !== 'published') return
  const shift = event.shift
  for (const p of shift.participants) {
    if (!['pending', 'confirmed'].includes(p.status)) continue
    const person = rules.memberOf(state, p.userId)
    if (!rules.eligibility(event, person, ctx.now)) continue
    p.status = 'disqualified'
    p.endedAt = ctx.now
    notify(state, ctx, p.userId, event, '在册状态或资质发生变化，岗位报名已失效。')
    notify(state, ctx, event.ownerId, event, person.name + ' 的岗位报名已失效，请检查人员配备。')
  }
  const need = rules.staffing(state, event, ctx.now).missing
  if (!event.rules.audience) return
  if (need > 0) {
    if (shift.confirmations.length || (shift.invite && !shift.paused)) {
      shift.confirmations = []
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
  if (shift.confirmations.length === event.rules.opening.approvals.length) {
    shift.paused = false
    if (!shift.invite) shift.invite = ctx.token()
  }
}

function requireAdmin(person) {
  ensure(person.admin, 'FORBIDDEN', '需要管理权限')
}

function requireOwner(event, person) {
  ensure(
    event.ownerId === person.id && rules.hasRole(person, 'owner'),
    'FORBIDDEN',
    '仅本场负责人可以操作',
  )
}

function manageMember(state, ctx, cmd, user) {
  requireAdmin(user)
  const target = state.members.find((m) => m.id === cmd.userId)
  ensure(target && target.id !== user.id, 'FORBIDDEN', '成员不存在或正在尝试修改自己的授权')
  oneOf(cmd.status, ['active', 'suspended', 'declined'], '成员状态')
  ensure(
    Array.isArray(cmd.roles) && new Set(cmd.roles).size === cmd.roles.length,
    'INVALID',
    '角色列表无效',
  )
  for (const role of cmd.roles) oneOf(role, ['owner', 'publisher'], '成员角色')
  object(cmd.qualifications, '资质列表')
  for (const [key, until] of Object.entries(cmd.qualifications)) {
    oneOf(key, Object.keys(ctx.config.team.qualifications), '资质类型')
    if (until !== null) integer(until, '资质有效期', 1, 8640000000000000)
  }
  if (cmd.status !== 'active' || !cmd.roles.includes('owner')) {
    ensure(
      !state.events.some((e) => e.ownerId === target.id && !['closed', 'cancelled'].includes(e.stage)),
      'OWNER_BUSY',
      '该成员仍有负责中的活动，请先在活动详情移交、结清或取消活动',
    )
  }
  if (cmd.status === 'declined') ensure(target.status === 'applying', 'STAGE', '只能退回待审核的申请')
  target.status = cmd.status
  if (target.status !== 'active') {
    const grant = state.workspace?.grants.find((g) => g.userId === target.id)
    if (grant?.enabled) {
      grant.enabled = false
      state.workspace.accessVersion = state.revision + 1
    }
  }
  target.roles = cmd.status === 'active' ? [...cmd.roles] : []
  target.qualifications = cmd.status === 'active' ? copy(cmd.qualifications) : {}
  notify(
    state,
    ctx,
    target.id,
    null,
    cmd.status === 'active'
      ? '成员权限或资质已更新。'
      : cmd.status === 'declined'
        ? '入队申请已退回，请与团队核实后重试。'
        : '成员资格已暂停。',
  )
  return { userId: target.id }
}

function eventFields(cmd, now) {
  const startsAt = parseTime(cmd.start)
  ensure(startsAt > now, 'DATE', '开始时间应晚于当前时间')
  return {
    title: text(cmd.title, '活动名称', 48),
    location: text(cmd.location, '集合地点', 64),
    note: noteText(cmd.note === undefined ? '' : cmd.note, '活动说明', 500),
    startsAt,
  }
}

function create(state, ctx, cmd, user) {
  ensure(rules.hasRole(user, 'owner'), 'FORBIDDEN', '需要发起活动的权限')
  const policy = snapshot(ctx.config, cmd.templateId, cmd.overrides, cmd.templateVersion)
  const event = {
    id: nextId(state, 'e'),
    ownerId: user.id,
    ...eventFields(cmd, ctx.now),
    createdAt: ctx.now,
    stage: policy.publication.review ? 'pending' : 'published',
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

function takeover(state, ctx, cmd, user, event) {
  requireAdmin(user)
  ensure(
    ['pending', 'returned', 'published', 'running'].includes(event.stage),
    'STAGE',
    '已结束或取消的活动不能移交',
  )
  ensure(
    cmd.previous === event.ownerId && cmd.ownerVersion === (event.lastTakeover?.revision || 0),
    'STALE',
    '负责人已变化，请刷新后核对',
  )
  const target = rules.memberOf(state, cmd.userId)
  ensure(
    rules.successor(event, user, target),
    'OWNER',
    '请指定其他有负责人权限且未报名或预约本场的在册成员',
  )
  const reason = text(cmd.reason, '移交原因', 120)
  const from = event.ownerId
  event.creatorId ??= from
  event.ownerId = target.id
  event.lastTakeover = {
    from,
    to: target.id,
    by: user.id,
    at: ctx.now,
    revision: state.revision + 1,
    reason,
  }
  const shift = event.shift
  if (event.stage === 'published') {
    shift.confirmations = []
    shift.invite = null
    shift.paused = false
  }
  if (event.stage === 'running') shift.checkin = { code: '', expiresAt: ctx.now, attempts: {} }
  notify(state, ctx, from, event, '管理员已将本场移交给 ' + target.name + '，原负责人权限已结束。')
  notify(
    state,
    ctx,
    target.id,
    event,
    '管理员已指定你接任本场负责人，请核对名单和开放状态。' +
      (event.stage === 'running' ? '请重新生成现场签到码。' : ''),
  )
}
function updateEvent(state, ctx, cmd, user, event) {
  if (cmd.type === 'resubmit') {
    requireOwner(event, user)
    ensure(event.stage === 'returned', 'STAGE', '只能修改退回的活动')
    Object.assign(event, eventFields(cmd, ctx.now), { stage: 'pending', feedback: '' })
    return
  }
  if (cmd.type === 'review') {
    requireAdmin(user)
    ensure(
      event.ownerId !== user.id && event.creatorId !== user.id,
      'FORBIDDEN',
      '不能审批自己发起的活动',
    )
    ensure(event.stage === 'pending', 'STAGE', '该申请已处理')
    bool(cmd.accept, '审批结果')
    if (cmd.accept) ensure(event.startsAt > ctx.now, 'DATE', '活动已过期，请退回修改')
    event.stage = cmd.accept ? 'published' : 'returned'
    event.feedback = cmd.accept ? '' : text(cmd.reason, '退回原因', 160)
    notify(
      state,
      ctx,
      event.ownerId,
      event,
      cmd.accept ? '审批通过，已开放内部招募。' : '申请被退回，' + event.feedback,
    )
    return
  }
  if (cmd.type === 'cancel') {
    requireOwner(event, user)
    ensure(['published', 'pending', 'returned'].includes(event.stage), 'STAGE', '活动已开始或结束')
    event.feedback = text(cmd.reason, '取消原因', 160)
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
    event.stage = 'closed'
    event.shift.checkin = null
  }
}

function recruit(state, ctx, cmd, user, event) {
  const shift = event.shift
  if (cmd.type === 'withdraw') {
    ensure(event.stage === 'published', 'STAGE', '签到开始后不能自行取消')
    const p = rules.participant(event, user.id)
    ensure(p, 'NOT_FOUND', '没有可撤销的岗位报名')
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
    bool(cmd.accept, '审核结果')
    if (cmd.accept) {
      ensure(!rules.staffing(state, event, ctx.now).full, 'FULL', '岗位人数已满')
      const why = rules.eligibility(event, rules.memberOf(state, p.userId), ctx.now)
      ensure(!why, 'INELIGIBLE', why)
    }
    p.status = cmd.accept ? 'confirmed' : 'rejected'
    p.decidedAt = ctx.now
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
    event.shift.confirmations.push({ step, by: user.id, at: ctx.now })
    if (step === 'publisher') notify(state, ctx, event.ownerId, event, '邀请已启用，可以在群内转发。')
    return
  }
  if (cmd.type === 'release') {
    ensure(event.stage === 'published', 'STAGE', '本场已开始或已结束')
    const b = rules.booking(event, user.id)
    ensure(b, 'NOT_FOUND', '没有可取消的预约')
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
  if (cmd.type === 'start' || cmd.type === 'renewCode') {
    requireOwner(event, user)
    if (cmd.type === 'start') {
      rules.mayStart(state, event, ctx)
      event.stage = 'running'
      for (const row of shift.participants.filter((p) => p.status === 'pending')) {
        row.status = 'rejected'
        notify(state, ctx, row.userId, event, '本场已开始，未确认的岗位申请已关闭。')
      }
    } else ensure(event.stage === 'running', 'STAGE', '本场未在签到')
    const end = rules.endTime(event)
    ensure(ctx.now < end, 'LATE', '已超过本场计划结束时间')
    shift.checkin = { code: ctx.code(), expiresAt: Math.min(ctx.now + 15 * 60000, end), attempts: {} }
    return
  }
  const p = rules.participant(event, user.id)
  ensure(
    event.stage === 'running' && p && p.status === 'confirmed',
    'FORBIDDEN',
    '仅本场已确认的成员可签到',
  )
  ensure(p.checkedAt === null, 'DUPLICATE', '你已经签到')
  const why = rules.eligibility(event, user, ctx.now)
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
  ensure(['running', 'closed'].includes(event.stage), 'STAGE', '尚未开始签到')
  ensure(cmd.userId !== user.id, 'FORBIDDEN', '不能自行核定')
  const p = rules.participant(event, cmd.userId)
  ensure(p && p.checkedAt !== null && p.status === 'confirmed', 'ATTENDANCE', '必须先完成现场签到')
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
  takeover,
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
  const result = handlers[cmd.type](state, ctx, cmd, user, event)
  return { eventId: event.id, ...result }
}

// Identity, time, randomness and configuration are supplied by the adapter, never
// by the request. A rejected operation cannot leak partial mutations to the caller.
function execute(original, ctx, cmd) {
  checkContext(original, ctx)
  object(cmd, '请求')
  ensure(typeof cmd.type === 'string', 'INVALID', '请选择操作')
  const { before: prior, digest } = replay(original, ctx, cmd)
  if (prior) {
    return { state: original, result: copy(prior.result), replayed: true }
  }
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
  if (cmd.type === 'member' && original.workspace)
    state.workspace = { ...original.workspace, grants: original.workspace.grants.map((g) => ({ ...g })) }
  for (const event of state.events) reconcile(state, ctx, event)
  const result = { ok: true, ...dispatch(state, ctx, cmd) }
  const membershipChanged = cmd.type === 'member' || cmd.type === 'grant'
  for (const event of state.events)
    if (membershipChanged || event.id === result.eventId) reconcile(state, ctx, event)
  const details =
    cmd.type === 'takeover'
      ? { handover: copy(state.events.find((e) => e.id === cmd.eventId).lastTakeover) }
      : {}
  record(state, ctx, cmd, digest, copy(result), details)
  return { state, result, replayed: false }
}

module.exports = { emptyState, execute, checkContext, userFor }
