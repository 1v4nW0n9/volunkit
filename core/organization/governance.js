const { keys, ensure, text, copy } = require('../validate')
const { transferable } = require('../rules')
const { notify } = require('../event-helpers')
const { finishOffer } = require('./succession')
const { canonical } = require('../history')
const { policyFromConfig, post, validatePolicy, capable, effective } = require('./policy')
const { policyImpact } = require('./policy-impact')
const { DAY, memberOf, personFor, problem, excludedReviewers, canRecover } = require('./authority')
const { install, journal, checkQualifications, activeTerm } = require('./appointments')

function requireSteward(actor) {
  ensure(actor.superAdmin, 'FORBIDDEN', '仅超级管理员可办理')
}
function initialize(state, ctx, cmd) {
  ensure(
    !state.organization && ctx.actorId === ctx.bootstrap,
    'FORBIDDEN',
    '须由部署方明确指定首任超级管理员',
  )
  const policy = validatePolicy(ctx.config, policyFromConfig(ctx.config))
  const admins = new Set(ctx.legacyAdmins || [])
  // Pending applications by visitors must not close the one-time founding
  // route for an explicitly nominated, otherwise empty team.
  const fresh =
    state.members.every((m) => m.status === 'applying') &&
    !state.events.length &&
    !admins.size &&
    !state.workspace &&
    !state.archives?.length
  state.schema = 2
  state.organization = {
    id: 'operations',
    name: '组织运营',
    type: 'ongoing',
    startedAt: ctx.now,
    steward: ctx.actorId,
    policy,
    version: 1,
    policyVersion: 1,
    sequence: 0,
    founderPending: fresh,
    appointments: [],
    applications: [],
    offer: null,
    tasks: [],
  }
  const admin = post(policy, 'admin')
  for (const id of admins) if (id !== ctx.actorId) install(state, ctx, id, admin, 'legacy')
  install(state, ctx, ctx.actorId, admin, 'steward')
  for (const member of state.members) {
    if (member.status === 'active')
      for (const id of member.roles) install(state, ctx, member.id, post(policy, id), 'legacy')
    member.roles = []
  }
  journal(
    state,
    ctx,
    cmd,
    ctx.actorId,
    { legacyAdmins: [...admins] },
    { steward: ctx.actorId, policy, appointments: state.organization.appointments.length, fresh },
  )
}
// Import only a verified founding roster. No roles, credentials for the
// operator, implicit admin grants or updates to existing members.
function importRoster(state, ctx, cmd, actor) {
  requireSteward(actor)
  ensure(
    Array.isArray(cmd.rows) && cmd.rows.length && cmd.rows.length <= 20,
    'INVALID',
    '每次导入 1 至 20 条已核实名册',
  )
  const imported = []
  for (const row of cmd.rows) {
    keys(row, ['userId', 'name', 'qualifications', 'basis'], '已核验的成员')
    const id = row.userId
    ensure(
      typeof id === 'string' && (ctx.demo ? /^[a-zA-Z0-9_-]{1,64}$/ : /^u[a-f0-9]{32}$/).test(id),
      'INVALID',
      '请核对完整内部账号标识',
    )
    ensure(id !== actor.id, 'FORBIDDEN', '本人资质必须由他人核验')
    const prior = memberOf(state, id)
    ensure(
      prior.status === 'visitor' || prior.status === 'applying',
      'DUPLICATE',
      '名单重复或成员已有档案',
    )
    const basis = text(row.basis, '核验依据编号', 80)
    checkQualifications(ctx.config.team, row.qualifications)
    const person = {
      id,
      name: text(row.name, '称呼', 20),
      status: 'active',
      roles: [],
      at: ctx.now,
      qualifications: copy(row.qualifications),
    }
    if (prior.status === 'visitor') state.members.push(person)
    else Object.assign(prior, person)
    imported.push({
      userId: id,
      basis,
      qualifications: person.qualifications,
      prior: prior.status === 'visitor' ? 'visitor' : 'applying',
    })
  }
  state.organization.founderPending = false
  journal(state, ctx, cmd, 'roster', null, imported)
}
function offer(state, ctx, cmd, actor) {
  requireSteward(actor)
  const org = state.organization
  const before = org.offer
  ensure(!before || before.expires <= ctx.now, 'STAGE', '已有待接收的移交，请先取消')
  ensure(
    cmd.userId !== actor.id && memberOf(state, cmd.userId).status === 'active',
    'INELIGIBLE',
    '请选择另一名在册成员',
  )
  const succession = finishOffer(state, ctx, null)
  org.offer = { id: org.version, from: actor.id, to: cmd.userId, at: ctx.now, expires: ctx.now + DAY }
  journal(state, ctx, cmd, cmd.userId, before, org.offer, 'pending', succession ? { succession } : {})
  notify(state, ctx, cmd.userId, null, '有待接收的超级管理员移交。请在 24 小时内进入「组织运营」核对。')
}
function transfer(state, ctx, cmd, actor) {
  const org = state.organization
  const old = org.steward
  const pending = org.offer
  const recovery = cmd.type === 'opsRecover'
  if (recovery) {
    // Only a short-lived deployment-side nomination can unlock this branch.
    const r = ctx.recovery
    ensure(
      r &&
        r.to === actor.id &&
        r.from === old &&
        r.to !== old &&
        r.version === cmd.opsVersion &&
        r.appId === ctx.appId &&
        r.teamKey === state.teamKey &&
        Number.isSafeInteger(r.expires) &&
        r.expires > ctx.now &&
        r.expires <= ctx.now + 3600000,
      'FORBIDDEN',
      '部署方恢复授权无效或已失效',
    )
    text(r.basis, '恢复依据', 80)
    ensure(canRecover(actor, ctx), 'INELIGIBLE', '暂停或已退回的账号不能接管，请先核对成员资格')
  } else {
    ensure(pending && pending.from === old && pending.id === cmd.offerId, 'STALE', '移交状态已变更')
    if (cmd.type === 'opsCancel') {
      requireSteward(actor)
      ensure(pending.expires > ctx.now, 'STALE', '移交已到期，请刷新')
      const succession = finishOffer(state, ctx, 'cancelled')
      journal(state, ctx, cmd, pending.to, pending, null, 'cancelled', { succession })
      return
    }
    ensure(pending.to === actor.id, 'FORBIDDEN', '仅指定接任人可接收')
    ensure(pending.expires > ctx.now && actor.status === 'active', 'STALE', '移交已到期或接任人已不在册')
  }
  const before = {
    steward: old,
    offer: pending,
    administrators: org.appointments.filter(
      (a) => a.position === 'admin' && [old, actor.id].includes(a.userId),
    ),
  }
  org.appointments = org.appointments.filter(
    (a) => !(a.position === 'admin' && [old, actor.id].includes(a.userId)),
  )
  const succession = finishOffer(state, ctx, recovery ? 'recovery' : 'accepted')
  org.steward = actor.id
  org.founderPending = false
  const replacement = install(state, ctx, actor.id, post(org.policy, 'admin'), 'steward')
  // Taking custody does not break an existing uninterrupted business term.
  const currentAdmin = before.administrators.find((a) => a.userId === actor.id)
  if (activeTerm(currentAdmin, ctx.now)) replacement.appointmentId = currentAdmin.appointmentId ?? 0
  const authorized = personFor(state, actor.id, ctx.now).admin
  journal(
    state,
    ctx,
    cmd,
    actor.id,
    before,
    {
      steward: actor.id,
      appointment: replacement,
      authorized,
      previousAdmin: false,
      ...(recovery ? { basis: ctx.recovery.basis } : {}),
    },
    'ok',
    succession ? { succession } : {},
  )
  notify(state, ctx, old, null, '超级管理员已交接。你已退出管理，原有业务岗位和在册状态保留。')
  notify(
    state,
    ctx,
    actor.id,
    null,
    '已接任超级管理员。' +
      (authorized ? '可办理日常审核。' : '日常管理仍需满足岗位资质。') +
      '领队及资质按原有记录判断。',
  )
}
function previewPolicy(state, ctx, cmd, actor) {
  requireSteward(actor)
  const org = state.organization
  const before = org.policy
  const policy = validatePolicy(ctx.config, cmd.policy)
  // A post referenced by a live appointment cannot gain new powers just by
  // editing its name or replacing its definition.
  for (const p of before.positions) {
    const next = post(policy, p.id)
    const used =
      org.appointments.some((a) => a.position === p.id) ||
      org.tasks.some((t) => t.position === p.id) ||
      org.applications.some((a) => a.position === p.id)
    if (used)
      ensure(
        next &&
          next.permissions.length === p.permissions.length &&
          next.permissions.every((k) => p.permissions.includes(k)),
        'IN_USE',
        p.name + ' 已有任职、申请或任务，请先办理交接再删除或更换权限',
      )
    // Do not change the deal after someone has applied. Names may be
    // corrected and unrelated posts may still be maintained.
    if (
      next &&
      (next.route !== p.route ||
        next.approver !== p.approver ||
        next.termDays !== p.termDays ||
        next.maximum !== p.maximum ||
        next.requires.length !== p.requires.length ||
        p.requires.some((k) => !next.requires.includes(k)))
    )
      ensure(
        !org.applications.some((a) => a.position === p.id),
        'IN_USE',
        '请先处理 ' + p.name + ' 的待审申请',
      )
    if (next && next.maximum !== null)
      ensure(
        org.appointments.filter((a) => a.position === p.id && (a.until === null || a.until > ctx.now))
          .length <= next.maximum,
        'FULL',
        p.name + ' 现有任职超过新上限',
      )
  }
  for (const event of state.events) {
    if (!event.approval || event.stage === 'cancelled') continue
    if (event.stage !== 'closed' || event.shift.participants.some((p) => p.checkedAt && !p.outcome))
      ensure(
        capable(post(policy, event.approval.initiator), 'owner'),
        'IN_USE',
        '仍有场次需要原发起岗位',
      )
    if (['pending', 'returned'].includes(event.stage))
      ensure(
        capable(post(policy, event.approval.reviewer), 'review'),
        'IN_USE',
        '仍有场次需要原复核岗位',
      )
  }
  let paused = 0,
    restored = 0,
    admins = 0
  for (const a of org.appointments) {
    const m = memberOf(state, a.userId)
    const prev = problem(m, post(before, a.position), a, ctx.now)
    const next = problem(m, post(policy, a.position), a, ctx.now)
    if (prev && !next) restored++
    if (!prev && next) paused++
    if (a.position === 'admin' && !next) admins++
  }
  const warnings = []
  const active = new Map()
  function holders(position) {
    if (!active.has(position)) {
      const p = post(policy, position)
      active.set(
        position,
        org.appointments
          .filter((a) => a.position === position && !problem(memberOf(state, a.userId), p, a, ctx.now))
          .map((a) => a.userId),
      )
    }
    return active.get(position)
  }
  for (const template of ctx.config.templates) {
    const rule = effective(policy, template)
    if (rule.mode === 'none') continue
    const reviewers = holders(rule.reviewer)
    const missing = holders(rule.initiator).some(
      (id) =>
        !(rule.mode === 'admin_exempt' && holders(rule.exempt).includes(id)) &&
        !reviewers.some((other) => other !== id),
    )
    if (!reviewers.length || missing) warnings.push(template.name + ' · 部分申请可能没有其他合格复核人')
  }
  const stuck = state.events.filter(
    (e) =>
      e.stage === 'pending' &&
      !holders(e.approval?.reviewer || 'admin').some((id) => !excludedReviewers(e).includes(id)),
  )
  const missingLeads = state.events.filter(
    (e) => transferable(e) && !holders(e.approval?.initiator || 'owner').includes(e.ownerId),
  )
  if (missingLeads.length)
    warnings.push(
      '现有 ' + missingLeads.length + ' 场活动的负责人将无法履职，请安排任职、资质核验或交接',
    )
  if (stuck.length) warnings.push('现有 ' + stuck.length + ' 场待审活动将缺少独立复核人')
  for (const p of policy.positions) {
    if (p.route === 'claim' && post(before, p.id)?.route !== 'claim') {
      if (p.permissions.includes('owner'))
        warnings.push(p.name + ' · 认领后可发起获授权的活动，查看本人负责场次的名单并核定他人服务')
      if (p.permissions.includes('publisher'))
        warnings.push(p.name + ' · 认领后可参与对外开放并分享邀请')
    }
  }
  return { paused, restored, admins, warnings, ...policyImpact(ctx.config, before, policy) }
}
function amendPolicy(state, ctx, cmd, actor) {
  const { confirmChanges } = previewPolicy(state, ctx, cmd, actor)
  ensure(
    canonical(confirmChanges) === canonical(cmd.confirmChanges === undefined ? [] : cmd.confirmChanges),
    'CONFIRM',
    '请重新预览，单独确认放宽的要求或变更的办理岗位',
  )
  const org = state.organization
  const before = org.policy
  org.policy = copy(cmd.policy)
  org.policyVersion++
  journal(
    state,
    ctx,
    cmd,
    'operations',
    before,
    org.policy,
    'ok',
    confirmChanges.length ? { confirmChanges } : {},
  )
}
module.exports = {
  initialize,
  importRoster,
  offer,
  transfer,
  previewPolicy,
  amendPolicy,
  requireSteward,
}
