const { ensure, copy, oneOf, text, bool, integer, object } = require('../validate')
const { DAY, memberOf, personFor, holds, problem } = require('./authority')
const { post } = require('./policy')
const { notify } = require('../event-helpers')
const { finishOffer } = require('./succession')

function checkVersion(org, version) {
  ensure(version === (org?.version || 0), 'STALE', '任职或规则已变化，请刷新后重新核对')
}
// Keep the durable business history separate from the activity replay window.
// The cloud adapter moves new rows into immutable, numbered documents at commit.
function journal(state, ctx, cmd, target, before, after, result = 'ok', details = {}) {
  const org = state.organization
  const succession = details.succession || finishOffer(state, ctx, null)
  const entry = {
    journalVersion: 1,
    index: ++org.sequence,
    actor: ctx.actorId,
    target,
    at: ctx.now,
    type: cmd.type,
    requestId: cmd.requestId,
    before,
    after,
    result,
    version: org.version,
    policyVersion: org.policyVersion,
    ...details,
    ...(succession ? { succession } : {}),
  }
  state.operationsLog = [...(state.operationsLog || []), copy(entry)]
}
function current(org, userId, position) {
  return org.appointments.find((x) => x.userId === userId && x.position === position)
}
function activeTerm(a, now) {
  return a && (a.until === null || now < a.until)
}
// Only the last third of a fixed term (up to 30 days) is renewable.
// A renewal preserves the unexpired part and still needs a valid qualification.
function renewable(a, now) {
  return (
    activeTerm(a, now) &&
    a.until !== null &&
    now >= a.until - Math.min(30 * DAY, (a.until - (a.extendedFrom ?? a.since)) / 3)
  )
}
function occupancy(org, p, now) {
  return org.appointments.filter((a) => a.position === p.id && activeTerm(a, now)).length
}
function canStaff(actor, p) {
  return holds(actor, p.approver)
}
function checkRoles(roles) {
  ensure(Array.isArray(roles) && new Set(roles).size === roles.length, 'INVALID', '角色不可重复')
  for (const key of roles) oneOf(key, ['owner', 'publisher'], '普通角色')
}
function checkQualifications(team, values) {
  object(values, '资质列表')
  for (const [k, v] of Object.entries(values)) {
    oneOf(k, Object.keys(team.qualifications), '资质')
    if (v !== null) integer(v, '资质有效期', 1, 8640000000000000)
  }
}
function eligible(state, p, id, now, renew = false) {
  const reason = problem(memberOf(state, id), p, null, now)
  ensure(!reason, 'INELIGIBLE', p.name + ' · ' + reason)
  const org = state.organization
  const term = current(org, id, p.id)
  if (renew) {
    ensure(renewable(term, now), 'STAGE', '当前不在续任期。任期已满请撤回或退回后重新申请')
    return
  }
  ensure(!activeTerm(term, now), 'DUPLICATE', '该成员已经任职')
  ensure(p.maximum === null || occupancy(org, p, now) < p.maximum, 'FULL', '在任名额已满')
}
function install(state, ctx, userId, p, source) {
  const org = state.organization
  const replacement = {
    appointmentId: org.version,
    userId,
    position: p.id,
    since: ctx.now,
    by: ctx.actorId,
    source,
    until: p.termDays && !['legacy', 'steward'].includes(source) ? ctx.now + p.termDays * DAY : null,
  }
  org.appointments = org.appointments.filter((a) => a.userId !== userId || a.position !== p.id)
  org.appointments.push(replacement)
  return replacement
}
function grant(state, ctx, userId, p, source, renew = false) {
  eligible(state, p, userId, ctx.now, renew)
  const before = current(state.organization, userId, p.id)
  const next = install(state, ctx, userId, p, source)
  if (renew) {
    // An uninterrupted renewal keeps the mandate (including its open tasks).
    next.appointmentId = before.appointmentId ?? 0
    if (next.until) {
      next.extendedFrom = before.until
      next.until += before.until - ctx.now
    }
  }
  return next
}
function endTerm(state, a) {
  const org = state.organization
  const p = post(org.policy, a.position)
  if (p.permissions.includes('owner')) {
    ensure(
      !state.events.some(
        (e) =>
          e.ownerId === a.userId &&
          (e.approval?.initiator || 'owner') === p.id &&
          !['closed', 'cancelled'].includes(e.stage),
      ),
      'OWNER_BUSY',
      '请先移交或办结该岗位负责的活动',
    )
  }
  org.appointments = org.appointments.filter((x) => x !== a)
}
function checkApplication(pending, cmd) {
  // Legacy applications have no id. Once replaced, a legacy command can
  // never select the new row, even with an otherwise current team version.
  ensure(
    (cmd.applicationId === undefined ? 0 : cmd.applicationId) === (pending.id ?? 0),
    'STALE',
    '任职申请已更新，请核对本次申请',
  )
}
function applyForPosition(state, ctx, cmd, actor, { p, term, pending }) {
  const org = state.organization
  const id = cmd.userId
  ensure(id === actor.id && p.route !== 'assign', 'FORBIDDEN', '该岗位不开放本人申请')
  const renew = cmd.renew === undefined ? false : cmd.renew
  bool(renew, '是否续任')
  if (renew) ensure(renewable(term, ctx.now), 'STAGE', '当前无法申请续任')
  eligible(state, p, id, ctx.now, renew)
  ensure(!pending, 'DUPLICATE', '已申请该岗位')
  if (p.route === 'claim' && !actor.admin && !actor.superAdmin) {
    const added = grant(state, ctx, id, p, 'claim', renew)
    return journal(state, ctx, cmd, id, term || null, added)
  }
  ensure(org.applications.length < 200, 'LIMIT', '待审任职申请已满，请先处理')
  const row = {
    id: org.version,
    policyVersion: org.policyVersion,
    position: p.id,
    userId: id,
    at: ctx.now,
    renew,
    approver: p.approver,
    termDays: p.termDays,
    ...(renew ? { appointmentId: term.appointmentId ?? 0 } : {}),
  }
  org.applications.push(row)
  return journal(state, ctx, cmd, id, null, row, 'pending')
}
function revokePosition(state, ctx, cmd, { p, term, pending }) {
  const org = state.organization
  const id = cmd.userId
  ensure(
    term && !(id === org.steward && p.id === 'admin'),
    'FORBIDDEN',
    '超级管理员必须先办理移交，不能直接撤销',
  )
  endTerm(state, term)
  // A new application submitted after the previous term ended is independent.
  const renewal =
    pending?.renew && (pending.appointmentId ?? 0) === (term.appointmentId ?? 0) ? pending : null
  if (renewal) org.applications = org.applications.filter((a) => a !== renewal)
  const succession =
    p.id === 'admin' && org.offer?.to === id ? finishOffer(state, ctx, 'admin_revoked') : null
  notify(
    state,
    ctx,
    id,
    null,
    '「' +
      p.name +
      '」任职已解除，岗位权限不再生效。' +
      (renewal ? '待审续任申请已中止。' : '') +
      '其他任职和成员状态不变。' +
      (succession?.endedOffer.reason === 'admin_revoked' ? '待接收的超级管理员移交已中止。' : ''),
  )
  const disrupted = renewal || succession
  const before = disrupted
    ? {
        term,
        ...(renewal ? { application: renewal } : {}),
        ...(succession ? { offer: succession.offer } : {}),
      }
    : term
  const after = disrupted
    ? {
        ...(renewal ? { endedApplication: { id: renewal.id ?? null, reason: 'revoked' } } : {}),
        ...(succession ? { offer: null, endedOffer: succession.endedOffer } : {}),
      }
    : null
  return journal(state, ctx, cmd, id, before, after, 'ok', succession ? { succession } : {})
}
function changePosition(state, ctx, cmd, actor) {
  const org = state.organization
  const p = post(org.policy, cmd.position)
  ensure(p, 'INVALID', '岗位不存在')
  const id = cmd.userId
  const term = current(org, id, p.id)
  const pending = org.applications.find((a) => a.userId === id && a.position === p.id)
  if (cmd.type === 'opsApply') return applyForPosition(state, ctx, cmd, actor, { p, term, pending })
  if (cmd.type === 'opsWithdraw') {
    ensure(pending && id === actor.id, 'FORBIDDEN', '只能撤回本人的待审任职申请')
    checkApplication(pending, cmd)
    org.applications = org.applications.filter((a) => a !== pending)
    return journal(state, ctx, cmd, id, pending, null, 'withdrawn')
  }
  ensure(id !== actor.id && canStaff(actor, p), 'FORBIDDEN', '请由该岗位指定的其他审批人办理')
  if (cmd.type === 'opsRevoke') return revokePosition(state, ctx, cmd, { p, term, pending })
  if (cmd.type === 'opsDecide') {
    bool(cmd.accept, '审核结果')
    ensure(pending, 'STAGE', '岗位申请已处理')
    checkApplication(pending, cmd)
    if (!cmd.accept) {
      org.applications = org.applications.filter((a) => a !== pending)
      notify(state, ctx, id, null, '「' + p.name + '」申请未通过，请与任职审批人核对。')
      return journal(state, ctx, cmd, id, pending, null, 'declined')
    }
    if (pending.renew && pending.appointmentId !== undefined)
      ensure(
        term && (term.appointmentId ?? 0) === pending.appointmentId,
        'STALE',
        '原任职已变化，请退回后重新申请',
      )
  } else {
    ensure(p.route !== 'review', 'FORBIDDEN', '请先由本人申请岗位，再由指定人员审核')
    ensure(!pending, 'IN_USE', '请先处理已有的任职申请')
  }
  if (cmd.type === 'opsRenew') ensure(renewable(term, ctx.now), 'STAGE', '请选择临近到期的任职')
  const added = grant(
    state,
    ctx,
    id,
    p,
    pending ? 'review' : 'assign',
    cmd.type === 'opsRenew' || pending?.renew === true,
  )
  if (pending) org.applications = org.applications.filter((a) => a !== pending)
  notify(state, ctx, id, null, '「' + p.name + '」任职已生效，任期与资质条件可在「组织运营」核对。')
  journal(state, ctx, cmd, id, pending || term || null, added)
}
// Legacy member forms still convey two ordinary post selections. In a managed
// team they are requests to change appointments, never an independent ACL.
function syncMember(state, ctx, cmd, actor, previous, disabledGrant) {
  const org = state.organization
  const id = cmd.userId
  org.version++
  const before = org.appointments.filter((a) => a.userId === id)
  const applications = org.applications.filter((a) => a.userId === id)
  let succession
  const member = memberOf(state, id)
  if (member.status !== 'active') {
    ensure(
      org.steward !== id && !current(org, id, 'admin'),
      'ADMIN_ACTIVE',
      '仍有管理权，请先移交或撤销管理权，再暂停在册资格',
    )
    org.applications = org.applications.filter((a) => a.userId !== id)
    org.appointments = org.appointments.filter((a) => a.userId !== id)
    if (org.offer?.to === id) succession = finishOffer(state, ctx, 'member_suspended')
  } else {
    org.founderPending = false
    for (const role of ['owner', 'publisher']) {
      const term = current(org, id, role)
      if (cmd.roles.includes(role) === !!activeTerm(term, ctx.now)) continue
      const p = post(org.policy, role)
      ensure(canStaff(actor, p), 'FORBIDDEN', '请由该岗位指定的审批人办理')
      ensure(!applications.some((a) => a.position === role), 'IN_USE', '请先处理已有的任职申请')
      if (cmd.roles.includes(role)) {
        ensure(!term, 'STAGE', '任期已满，请到「组织运营」重新办理任职')
        ensure(p.route !== 'review', 'FORBIDDEN', '该岗位须由本人申请后复核')
        grant(state, ctx, id, p, 'assign')
      } else endTerm(state, term)
    }
  }
  member.roles = []
  const details = (m, appointments) => ({
    status: m.status,
    qualifications: m.qualifications,
    appointments,
  })
  journal(
    state,
    ctx,
    cmd,
    id,
    {
      ...details(previous, before),
      ...(succession ? { offer: succession.offer } : {}),
      ...(member.status !== 'active' && applications.length ? { applications } : {}),
      ...(disabledGrant ? { workspaceGrant: disabledGrant } : {}),
    },
    {
      ...details(
        member,
        org.appointments.filter((a) => a.userId === id),
      ),
      ...(succession ? { offer: null, endedOffer: succession.endedOffer } : {}),
      ...(member.status !== 'active' && applications.length
        ? {
            endedApplications: applications.map((a) => ({
              position: a.position,
              id: a.id ?? null,
              reason: 'member_suspended',
            })),
          }
        : {}),
      ...(disabledGrant ? { workspaceGrant: null, accessVersion: state.workspace.accessVersion } : {}),
    },
    'ok',
    succession ? { succession } : {},
  )
  return succession?.endedOffer.reason === 'member_suspended'
}
function register(state, ctx, cmd, actor) {
  const org = state.organization
  ensure(actor.superAdmin, 'FORBIDDEN', '仅首任超级管理员可登记')
  ensure(
    org.founderPending && ['visitor', 'applying'].includes(actor.status),
    'STAGE',
    '首次建队登记已结束',
  )
  checkRoles(cmd.roles)
  const member = {
    id: actor.id,
    name: text(cmd.name, '称呼', 20),
    status: 'active',
    roles: [],
    qualifications: {},
    at: ctx.now,
  }
  if (actor.status === 'applying') Object.assign(memberOf(state, actor.id), member)
  else state.members.push(member)
  for (const id of cmd.roles) {
    const p = post(org.policy, id)
    ensure(p.route !== 'review', 'FORBIDDEN', '该岗位需要他人复核，请先登记在册再申请')
    grant(state, ctx, actor.id, p, 'founder')
  }
  org.founderPending = false
  journal(
    state,
    ctx,
    cmd,
    actor.id,
    { status: actor.status },
    { name: member.name, status: 'active', roles: cmd.roles },
  )
}
function summaryFor(state, person, now) {
  const info = personFor(state, person.id, now)
  const posts = state.organization.appointments
    .filter((a) => a.userId === person.id && activeTerm(a, now))
    .map((a) => a.position)
  return { ...info, appointed: posts, manager: !!current(state.organization, person.id, 'admin') }
}
module.exports = {
  checkVersion,
  journal,
  activeTerm,
  renewable,
  current,
  occupancy,
  canStaff,
  checkRoles,
  checkQualifications,
  install,
  grant,
  changePosition,
  syncMember,
  register,
  summaryFor,
}
