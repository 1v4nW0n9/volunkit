const { ensure } = require('../validate')
const { post, capable, policyFromConfig, effective } = require('./policy')
const DAY = 86400000
function memberOf(state, id) {
  return (
    state.members.find((m) => m.id === id) || {
      id,
      name: '',
      status: 'visitor',
      roles: [],
      qualifications: {},
    }
  )
}
// Both the stored office and the single custodial appointment must agree.
// Invalid managed data must never fall through to the pre-migration list.
function validLeadership(org) {
  if (
    !org ||
    org.id !== 'operations' ||
    org.type !== 'ongoing' ||
    typeof org.steward !== 'string' ||
    !org.steward ||
    !Number.isSafeInteger(org.version) ||
    org.version < 1 ||
    org.sequence !== org.version ||
    !Number.isSafeInteger(org.policyVersion) ||
    org.policyVersion < 1 ||
    org.policyVersion > org.version ||
    !Array.isArray(org.policy?.positions) ||
    !Array.isArray(org.policy.templates) ||
    !Array.isArray(org.appointments) ||
    !Array.isArray(org.tasks) ||
    !Array.isArray(org.applications)
  )
    return false
  const offices = org.appointments.filter(
    (a) => a?.source === 'steward' || (a?.userId === org.steward && a?.position === 'admin'),
  )
  const [office] = offices
  return (
    offices.length === 1 &&
    office.source === 'steward' &&
    office.userId === org.steward &&
    office.position === 'admin' &&
    office.until === null
  )
}
function checkTeam(state, ctx) {
  ensure(
    state &&
      ctx.config.team.key === state.teamKey &&
      ((state.schema === 1 && !state.organization && !ctx.managed) ||
        (state.schema === 2 && validLeadership(state.organization))),
    'DEPLOYMENT',
    '团队、数据版本或组织管理记录不匹配，请核对部署和备份',
  )
}
function qualified(person, p, now) {
  return p.requires.every((key) => {
    const expiry = person.qualifications[key]
    return expiry === null || (Number.isSafeInteger(expiry) && expiry >= now)
  })
}
function problem(person, p, term, now) {
  if (!p) return '岗位已停用'
  if (term && term.until !== null && now >= term.until) return '任期已满'
  // Historic administrators were allowed to operate without a membership.
  // The custodial office alone has no qualification bypass.
  if (
    person.status !== 'active' &&
    !(
      p.id === 'admin' &&
      ['visitor', 'applying'].includes(person.status) &&
      (term?.source === 'legacy' || term?.source === 'steward') &&
      !p.requires.length
    )
  )
    return '须为在册成员'
  return qualified(person, p, now) ? '' : '缺少有效资质'
}
function personFor(state, id, now, legacyAdmin = false) {
  const person = memberOf(state, id)
  const org = state.organization
  if (!org) return { ...person, admin: legacyAdmin === true, superAdmin: false }
  const positions = [],
    roles = new Set()
  for (const term of org.appointments) {
    if (term.userId !== id) continue
    const p = post(org.policy, term.position)
    if (problem(person, p, term, now)) continue
    positions.push(p.id)
    for (const k of p.permissions) if (k === 'owner' || k === 'publisher') roles.add(k)
  }
  return {
    ...person,
    roles: [...roles],
    positions,
    admin: positions.includes('admin'),
    superAdmin: org.steward === id,
  }
}
function canRecover(person, ctx) {
  return ctx.recovery?.to === person.id && !['suspended', 'declined'].includes(person.status)
}
function actorFor(state, ctx) {
  checkTeam(state, ctx)
  return personFor(state, ctx.actorId, ctx.now, ctx.admin)
}
function holds(person, id) {
  if (id === 'steward') return person.superAdmin === true
  if (id === 'admin') return person.admin === true
  return person.status === 'active' && (person.positions || person.roles).includes(id)
}
function hasPermission(org, actor, key) {
  return actor.positions?.some((id) => capable(post(org.policy, id), key)) || false
}
function canLead(event, person) {
  return (
    person.status === 'active' &&
    person.roles.includes('owner') &&
    holds(person, event.approval?.initiator || 'owner')
  )
}
// Export only the first deadline to the current post holder, never a list
// of their professional qualifications in the public activity view.
function leadLimit(state, person, id) {
  const org = state.organization
  if (!org) return null
  const term = org.appointments.find((a) => a.userId === person.id && a.position === id)
  const role = post(org.policy, id)
  if (!term || !role) return null
  let limit = term.until === null ? null : { at: term.until, term: true }
  for (const key of role.requires) {
    const expiry = person.qualifications[key]
    if (Number.isSafeInteger(expiry) && (!limit || expiry < limit.at))
      limit = { at: expiry, term: false }
  }
  return limit
}
function excludedReviewers(event) {
  const ids = [event.ownerId, event.creatorId, event.approval?.by, event.submittedBy]
  if (!event.creatorId && !event.approval?.by)
    ids.push(event.handoffs?.[0]?.from || event.lastTakeover?.from)
  if (!event.submittedBy && event.lastReview?.accepted === false) {
    for (const move of event.handoffs || []) ids.push(move.from, move.to)
    if (event.lastTakeover) ids.push(event.lastTakeover.from, event.lastTakeover.to)
  }
  return ids.filter(Boolean)
}
function canReview(event, person) {
  return (
    event.stage === 'pending' &&
    !excludedReviewers(event).includes(person.id) &&
    holds(person, event.approval?.reviewer || 'admin')
  )
}
function decision(state, ctx, person, t) {
  const org = state.organization
  const policy = org?.policy || policyFromConfig(ctx.config)
  const rule = effective(policy, t)
  const allowed = person.status === 'active' && holds(person, rule.initiator)
  const reason =
    rule.mode === 'none'
      ? 'no_review'
      : rule.mode === 'admin_exempt' && holds(person, rule.exempt)
        ? rule.exempt === 'admin'
          ? 'admin_exempt'
          : 'position_exempt'
        : 'required'
  const pending = reason === 'required'
  return {
    ...rule,
    allowed,
    pending,
    reason,
    policyVersion: org?.policyVersion || 0,
    initiatorName: post(policy, rule.initiator).name,
    reviewerName: post(policy, rule.reviewer).name,
    exemptName: post(policy, rule.exempt).name,
  }
}
function possibleReviewer(state, ctx, position, exclude) {
  if (!state.organization)
    return !ctx.legacyAdmins || ctx.legacyAdmins.some((id) => !exclude.includes(id))
  return state.organization.appointments.some(
    (a) =>
      a.position === position &&
      !exclude.includes(a.userId) &&
      !problem(memberOf(state, a.userId), post(state.organization.policy, position), a, ctx.now),
  )
}
function preview(state, ctx, person, t) {
  const row = state.organization?.policy.templates.find((b) => b.id === t.id && b.version === t.version)
  if (state.organization && !row)
    return {
      id: t.id,
      version: t.version,
      allowed: false,
      message: '请超级管理员先核对新模板的审批规则',
    }
  const d = decision(state, ctx, person, t)
  const nobody = d.pending && !possibleReviewer(state, ctx, d.reviewer, [person.id])
  const message = !d.allowed
    ? '须担任「' + d.initiatorName + '」'
    : nobody
      ? '暂无其他「' + d.reviewerName + '」，提交后将保持待审'
      : d.pending
        ? '须由其他「' + d.reviewerName + '」复核'
        : d.reason !== 'no_review'
          ? '以「' + d.exemptName + '」身份免审，仅发布内部招募'
          : '无需审批，仅发布内部招募'
  return {
    id: t.id,
    version: t.version,
    allowed: d.allowed,
    pending: d.pending,
    mode: d.mode,
    message,
    ...(d.allowed ? { leadLimit: leadLimit(state, person, d.initiator) } : {}),
  }
}
module.exports = {
  DAY,
  memberOf,
  validLeadership,
  checkTeam,
  qualified,
  problem,
  personFor,
  actorFor,
  canRecover,
  holds,
  hasPermission,
  canLead,
  excludedReviewers,
  leadLimit,
  canReview,
  decision,
  possibleReviewer,
  preview,
}
