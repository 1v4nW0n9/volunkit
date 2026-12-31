const { ensure, integer, localTime } = require('../validate')
const { DAY, problem, memberOf, actorFor, hasPermission, personFor, canRecover } = require('./authority')
const { activeTerm, renewable, canStaff, occupancy, current } = require('./appointments')
const { editingPolicy, post } = require('./policy')
const { requireSteward } = require('./governance')
const { assigned } = require('./duties')
const PAGE = 12
const LOG_PAGE = 3

function pager(length, value, limit = PAGE) {
  const pages = Math.max(1, Math.ceil(length / limit))
  return { page: Math.min(pages - 1, integer(value ?? 0, '页码', 0, 1000000)), pages, total: length }
}
function section(rows, page, format) {
  const info = pager(rows.length, page)
  const start = info.page * PAGE
  return { ...info, rows: rows.slice(start, start + PAGE).map(format) }
}
function logView(state, ctx, cmd) {
  requireSteward(actorFor(state, ctx))
  const count = state.organization.sequence
  const info = pager(count, cmd.page, LOG_PAGE)
  const first = count - info.page * LOG_PAGE
  const entries = []
  for (let i = first; i > Math.max(0, first - LOG_PAGE); i--) {
    const row = state.operationsLog?.find((e) => e.index === i)
    ensure(row, 'STORAGE', '变更记录不完整，请联系维护人检查备份')
    entries.push({ ...row, time: localTime(row.at) })
  }
  return { ok: true, log: { ...info, entries } }
}
function project(state, ctx, cmd) {
  const me = actorFor(state, ctx)
  const org = state.organization
  const base = { ready: !!org, me, version: org?.version || 0 }
  if (!org)
    return {
      ...base,
      initialize: ctx.bootstrap === me.id,
      legacyCount: ctx.bootstrap === me.id ? (ctx.legacyAdmins || []).length : 0,
    }
  const display = (id) => memberOf(state, id).name || '未登记成员'
  const manager = me.superAdmin
  const coordinate = hasPermission(org, me, 'coordinate')
  const isMember = me.status === 'active'
  const recovery = canRecover(me, ctx)
  ensure(manager || isMember || me.admin || recovery, 'FORBIDDEN', '仅在册成员和管理人员可查看组织运营')
  const offer = org.offer
  const visible = offer && offer.expires > ctx.now && [offer.from, offer.to].includes(me.id)
  const positions = org.policy.positions.map((p) => {
    const held = current(org, me.id, p.id)
    const reason = problem(me, p, held, ctx.now)
    const terms = org.appointments.filter((a) => a.position === p.id)
    const live = terms.filter((a) => !problem(memberOf(state, a.userId), p, a, ctx.now))
    const reserved = occupancy(org, p, ctx.now)
    const approval = p.approver === 'steward' ? '超级管理员' : post(org.policy, p.approver).name
    const self = p.route === 'claim' && !me.admin && !me.superAdmin
    const pending = org.applications.find((a) => a.position === p.id && a.userId === me.id)
    const renew = !!renewable(held, ctx.now)
    const canApply =
      p.route !== 'assign' &&
      !pending &&
      !problem(me, p, null, ctx.now) &&
      (renew || (!activeTerm(held, ctx.now) && (p.maximum === null || reserved < p.maximum)))
    const hasReviewer =
      p.approver === 'steward'
        ? org.steward !== me.id
        : org.appointments.some(
            (a) =>
              a.userId !== me.id &&
              a.position === p.approver &&
              !problem(memberOf(state, a.userId), post(org.policy, p.approver), a, ctx.now),
          )
    return {
      id: p.id,
      name: p.name,
      minimum: p.minimum,
      maximum: p.maximum,
      route: p.route,
      termDays: p.termDays,
      requires: p.requires.map((k) => ctx.config.team.qualifications[k] || k),
      approval,
      canManage: canStaff(me, p),
      canAppoint: canStaff(me, p) && p.route !== 'review',
      valid: live.length,
      missing: Math.max(0, p.minimum - live.length),
      reserved,
      due: live.filter((a) => a.until !== null && a.until <= ctx.now + 30 * DAY).length,
      canApply,
      renew,
      self,
      pending: !!pending,
      ...(pending ? { applicationId: pending.id ?? 0 } : {}),
      unavailable: !self && !hasReviewer && canApply,
      mine: held ? reason || '在任' : pending ? '申请中' : problem(me, p, null, ctx.now),
      expires: held?.until ? localTime(held.until) : '',
    }
  })
  const applications = org.applications.filter(
    (a) => canStaff(me, post(org.policy, a.position)) && a.userId !== me.id,
  )
  const terms = org.appointments.filter(
    (a) => manager || a.userId === me.id || canStaff(me, post(org.policy, a.position)) || coordinate,
  )
  const tasks = org.tasks.filter((t) => coordinate || t.userId === me.id)
  const policy = manager ? editingPolicy(ctx.config, org.policy) : undefined
  return {
    ...base,
    id: org.id,
    name: org.name,
    startedAt: localTime(org.startedAt),
    policyVersion: org.policyVersion,
    founder: manager && org.founderPending,
    recovery,
    positions,
    coordinate,
    ...(manager
      ? {
          policy,
          previousPolicy: org.policy,
          rebind:
            policy.templates.some(
              (b) => !org.policy.templates.some((x) => x.id === b.id && x.version === b.version),
            ) || policy.templates.length !== org.policy.templates.length,
        }
      : {}),
    ...(offer && !visible && [offer.from, offer.to].includes(me.id) ? { expiredOffer: offer.id } : {}),
    offer: visible
      ? {
          ...offer,
          toName: display(offer.to),
          fromName: display(offer.from),
          until: localTime(offer.expires),
        }
      : null,
    applications: section(applications, cmd.applications, (a) => {
      const p = post(org.policy, a.position)
      return {
        ...a,
        name: display(a.userId),
        positionName: p.name,
        at: localTime(a.at),
        problem:
          a.renew && !renewable(current(org, a.userId, p.id), ctx.now)
            ? '原任期已满，请退回后重新申请'
            : problem(memberOf(state, a.userId), p, null, ctx.now) ||
              (!a.renew && p.maximum !== null && occupancy(org, p, ctx.now) >= p.maximum
                ? '在任名额已满'
                : ''),
      }
    }),
    terms: section(terms, cmd.terms, (a) => {
      const p = post(org.policy, a.position)
      const m = memberOf(state, a.userId)
      const reason = problem(m, p, a, ctx.now)
      return {
        userId: a.userId,
        position: a.position,
        name: display(a.userId),
        positionName: p.name,
        assignable: m.status === 'active' && !reason,
        steward: a.userId === org.steward,
        renewable:
          !!renewable(a, ctx.now) && p.route !== 'review' && canStaff(me, p) && a.userId !== me.id,
        revocable:
          canStaff(me, p) && a.userId !== me.id && !(a.userId === org.steward && a.position === 'admin'),
        since: localTime(a.since),
        until: a.until ? localTime(a.until) : '长期',
        reason,
      }
    }),
    tasks: section(tasks, cmd.tasks, (t) => ({
      ...t,
      positionName: t.positionName || post(org.policy, t.position).name,
      name: display(t.userId),
      mine: t.userId === me.id,
      unavailable: !assigned(state, t, personFor(state, t.userId, ctx.now)),
    })),
  }
}
module.exports = { project, logView, pager, LOG_PAGE }
