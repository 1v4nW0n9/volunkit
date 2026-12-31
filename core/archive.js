const { ensure, keys, copy, integer, localTime, text, bool } = require('./validate')
const { handoffRow, operatorLabel } = require('./event-helpers')
const { checkContext } = require('./engine')
const { replay, record, signature } = require('./history')
const { memberOf, pendingResults } = require('./rules')
const { fromActivity } = require('./work/activity')

const operations = ['archiveList', 'archiveView', 'archiveExport', 'archiveEvent', 'restoreEvent']
const terminal = (e) => e.stage === 'closed' || e.stage === 'cancelled'
const PAGE = 20
function pageOf(rows, page) {
  const pages = Math.max(1, Math.ceil(rows.length / PAGE))
  const index = Math.min(pages - 1, integer(page ?? 0, '档案页码', 0, 100000))
  return { page: index, pages, total: rows.length, rows: rows.slice(index * PAGE, (index + 1) * PAGE) }
}
function unsettled(event) {
  return event.rules.settlement.hours === 'approved_minutes' && pendingResults(event)
}
function describe(event) {
  const staff = event.shift.participants
  const bookings = event.shift.bookings.filter((b) => b.status === 'confirmed')
  return {
    id: event.id,
    title: event.title,
    start: localTime(event.startsAt),
    stage: event.stage,
    checked: staff.filter((p) => p.checkedAt).length,
    minutes: staff.reduce((n, p) => n + (p.outcome?.minutes || 0), 0),
    bookings: bookings.length,
    confirmed: bookings.filter((b) => b.task?.stage === 'done').length,
  }
}
function catalog(state, archived, page) {
  const rows = archived
    ? (state.archives || []).map(({ summary, revision, at }) => ({
        ...summary,
        revision,
        archivedAt: localTime(at),
      }))
    : state.events
        .filter(terminal)
        .map((event) => ({ ...describe(event), revision: state.revision, blocked: unsettled(event) }))
  return { ...pageOf(rows, page), archived, archivedCount: state.archives?.length || 0 }
}
function archiveDigest(teamKey, entry, ctx) {
  const { summary, revision, at, by, event } = entry
  return signature(ctx, { teamKey, summary, revision, at, by, event })
}
function verifiedEvent(state, entry, ctx) {
  const event = entry?.event
  ensure(
    event &&
      event.id === entry.summary.id &&
      terminal(event) &&
      entry.digest === archiveDigest(state.teamKey, entry, ctx),
    'STORAGE',
    '活动档案不完整或校验失败，请核对同一份备份',
  )
  return event
}
// The service ledger stays authoritative. An archive cannot create or
// overwrite minutes, even if a different snapshot was restored by mistake.
function verifyCredits(event, records) {
  const matching = records.filter((r) => r.eventId === event.id)
  const credits = new Map(matching.map((r) => [r.id, r]))
  ensure(credits.size === matching.length, 'STORAGE', '核定记录编号重复')
  for (const p of event.shift.participants) {
    if (!p.outcome?.minutes) continue
    const r = credits.get(p.outcome.recordId)
    ensure(
      r &&
        r.userId === p.userId &&
        r.shiftId === event.shift.id &&
        r.participationId === p.id &&
        r.minutes === p.outcome.minutes &&
        r.checkedAt === p.checkedAt &&
        r.approvedAt === p.outcome.at &&
        r.approvedBy === p.outcome.by,
      'STORAGE',
      '档案与服务记录不一致，已保留原状态',
    )
    credits.delete(r.id)
  }
  ensure(!credits.size, 'STORAGE', '服务记录缺少对应活动人次，请核对备份')
}
function details(state, entry, event, page) {
  const handoffs = event.handoffs || (event.lastTakeover ? [event.lastTakeover] : [])
  const notes = [
    ['核对纸质名单', event.paperRoster],
    ['补录开场', event.paperStart, event.beganAt],
    ['延迟开场', event.delay, event.delay?.until],
    ['上次恢复', event.restoration],
  ].flatMap(([kind, item, actual]) =>
    item
      ? [
          {
            kind,
            name: operatorLabel(state, item.by),
            detail: [actual && '开场 ' + localTime(actual), '登记于 ' + localTime(item.at), item.reason]
              .filter(Boolean)
              .join(' · '),
          },
        ]
      : [],
  )
  const rows = [
    ...handoffs.map((item) => handoffRow(state, item)),
    ...(event.endedHandoffs || []).map((item) => handoffRow(state, item)),
    ...notes,
    ...event.shift.participants.map((p) => ({
      name: memberOf(state, p.userId).name,
      kind: event.rules.staff.role,
      detail: [
        p.status === 'replaced' ? '已替补' : p.status === 'cancelled' ? '已取消' : '',
        p.checkedAt ? '签到 ' + localTime(p.checkedAt) : '无签到',
        p.outcome?.minutes ? p.outcome.minutes + ' 分钟' : '',
        p.outcome?.grant ? '已授予资质' : '',
        p.replacedBy &&
          '替补人 ' +
            operatorLabel(state, p.replacedBy) +
            ' · ' +
            localTime(p.endedAt) +
            ' · 经办人 ' +
            operatorLabel(state, p.by) +
            ' · ' +
            p.reason,
        p.amendment &&
          '补录于 ' +
            localTime(p.amendment.recordedAt) +
            ' · 经办人 ' +
            operatorLabel(state, p.amendment.by) +
            ' · ' +
            p.amendment.reason,
      ]
        .filter(Boolean)
        .join(' · '),
    })),
    ...event.shift.bookings.map((b) => ({
      name: b.name,
      kind: '预约',
      detail:
        b.status !== 'confirmed'
          ? '已取消'
          : b.adults +
            b.children +
            ' 人 · ' +
            (b.task?.stage === 'done' ? '确认参与' : b.task?.stage === 'issue' ? '待跟进' : '未确认'),
    })),
  ]
  return {
    ...pageOf(rows, page),
    ...entry.summary,
    revision: entry.revision,
    archivedAt: localTime(entry.at),
  }
}
function archiveRequest(state, ctx, input) {
  checkContext(state, ctx)
  ensure(ctx.admin === true, 'FORBIDDEN', '仅管理员可以查阅或整理活动档案')
  const { type, eventId, revision, page } = input
  if (type === 'archiveList') {
    keys(input, ['type', 'archived', 'page'], '活动档案')
    bool(input.archived, '查看范围')
    return { state, reply: { ok: true, catalog: catalog(state, input.archived, page) } }
  }
  ensure(typeof eventId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(eventId), 'INVALID', '请选择原活动')
  integer(revision, '档案版本', 1, Number.MAX_SAFE_INTEGER)
  const entry = state.archives?.find((item) => item.summary.id === eventId)
  if (type === 'archiveView' || type === 'archiveExport') {
    keys(input, ['type', 'eventId', 'revision', ...(type === 'archiveView' ? ['page'] : [])], '查阅档案')
    ensure(entry?.revision === revision, 'STALE', '档案已变化，请刷新后核对')
    const event = verifiedEvent(state, entry, ctx)
    const result =
      type === 'archiveView'
        ? { archive: details(state, entry, event, page) }
        : { project: fromActivity({ ...state, events: [event] }, ctx, eventId) }
    return { state, reply: { ok: true, ...result } }
  }
  const restoring = type === 'restoreEvent'
  keys(
    input,
    ['type', 'eventId', 'revision', 'requestId', 'page', ...(restoring ? ['reason'] : [])],
    '办理归档',
  )
  const { before, digest } = replay(state, ctx, input)
  const reply = (updated) => ({
    ok: true,
    replayed: !!before,
    catalog: catalog(updated, !restoring, page),
  })
  if (before) return { state, reply: reply(state) }
  let next
  if (restoring) {
    ensure(
      entry?.revision === revision && !state.events.some((e) => e.id === eventId),
      'STALE',
      '档案版本变化或已恢复',
    )
    const event = verifiedEvent(state, entry, ctx)
    verifyCredits(event, state.records)
    const restoration = {
      at: ctx.now,
      by: ctx.actorId,
      reason: text(input.reason, '恢复原因', 100),
      archiveRevision: revision,
    }
    next = {
      ...state,
      archives: state.archives.filter((a) => a !== entry),
      events: [{ ...event, restoration }, ...state.events],
    }
  } else {
    ensure(revision === state.revision, 'STALE', '活动或服务记录有更新，请重新核对后再归档')
    const event = state.events.find((e) => e.id === eventId)
    ensure(event && terminal(event) && !entry, 'STAGE', '只能归档已结束或取消的活动')
    ensure(!unsettled(event), 'ATTENDANCE', '请先核对并结算签到人员的工时')
    verifyCredits(event, state.records)
    const saved = {
      summary: describe(event),
      event,
      at: ctx.now,
      by: ctx.actorId,
      revision: state.revision + 1,
    }
    const archive = { ...saved, digest: archiveDigest(state.teamKey, saved, ctx) }
    next = {
      ...state,
      events: state.events.filter((e) => e !== event),
      archives: [archive, ...(state.archives || [])],
    }
  }
  record(next, ctx, input, digest, { ok: true })
  return { state: next, reply: copy(reply(next)) }
}
module.exports = { operations, archiveRequest, verifiedEvent, verifyCredits }
