const { replay, record } = require('../history')
const { ensure, keys, copy, oneOf, integer } = require('../validate')
const { label } = require('../service')
const { checkContext, userFor } = require('../engine')
const { readOnly } = require('../operations')
const { memberOf } = require('../rules')
const { batchOf, change } = require('./project')
const { inspect, reports } = require('./inspect')
const { loads, authorizeHandover } = require('./dispatch')
const { involved } = require('./fulfillment')
const { normalize, sameArea } = require('./plan')
const { restore } = require('./portable')
const { summary, scopedView, scopedChange, grantScope, reviewRows } = require('./access')
const { effect, checkRevision, WINDOW } = require('./concurrency')
const transfer = require('./transfer')

const PAGE_SIZE = 60
const tasks = {
  worker: '分组执行人',
  planner: '现场签到员',
  reviewer: '工时核定人',
  observer: '进度观察员',
  leader: '登记领队',
  publisher: '转发人',
}
function outgoing(w, ctx) {
  const { trail, pending } = w.travel
  return transfer.seal(transfer.outgoing(w.project, trail, pending), ctx.sha256)
}
function grantFor(state, user, now) {
  return (
    user.status === 'active' &&
    state.workspace?.grants.find((g) => g.userId === user.id && (!g.expires || now < g.expires))
  )
}
function permission(state, user, now) {
  const grant = grantFor(state, user, now)
  ensure(grant?.enabled && !user.admin, 'FORBIDDEN', '请联系项目管理员分配任务范围')
  return grant
}
function describe(state, ctx, user, page = 0) {
  const w = state.workspace
  if (user.admin) {
    return {
      role: 'admin',
      accessVersion: w?.accessVersion || 0,
      teamKey: state.teamKey,
      installed: !!w,
      batches: w
        ? w.project.batches.map((b) => ({
            ...summary(w.project, b, ctx.reportFor),
            dual: b.plan.opening === 'dual',
          }))
        : [],
      members: state.members
        .filter((m) => m.status === 'active')
        .map((m) => ({ id: m.id, name: m.name })),
      grants: w
        ? w.grants.map((g) => ({
            ...g,
            label: tasks[g.role],
            enabled: g.enabled && (!g.expires || ctx.now < g.expires),
          }))
        : [],
      pending: w?.travel?.pending || null,
      checksum: w?.travel?.pending && ctx.sha256 ? outgoing(w, ctx).sha256 : '',
      previous: w?.travel?.trail?.slice(-1)[0] || null,
      undo: w?.undo?.key || '',
      permissions: Object.entries(tasks).map(([id, name]) => ({ id, name })),
      events: state.audit
        .filter((a) => a.workspaceEvent)
        .slice(-20)
        .reverse()
        .map((a) => ({
          at: a.at,
          actor: a.actorId,
          action: a.workspaceEvent,
          subject: a.subject,
        })),
    }
  }
  const grant = permission(state, user, ctx.now)
  const batch = batchOf(w.project, grant.batchId)
  let view
  if (grant.role === 'planner') {
    ensure(batch.plan.shifts, 'ACCESS', '本批已关闭排班')
    view = {
      role: grant.role,
      name: batch.name,
      revision: w.project.revision,
      batchId: batch.id,
      actor: grant.actor,
      rows: reviewRows(batch, true),
    }
  } else view = scopedView(w.project, grant, ctx.now, ctx.reportFor)
  if ('rows' in view) {
    const pages = Math.max(1, Math.ceil(view.rows.length / PAGE_SIZE))
    const offset = Math.min(pages - 1, integer(page, '任务页', 0, 10000))
    Object.assign(view, {
      page: offset,
      pages,
      total: view.rows.length,
      rows: view.rows.slice(offset * PAGE_SIZE, (offset + 1) * PAGE_SIZE),
    })
  }
  return { ...view, epoch: grant.epoch || 0, expires: grant.expires || null }
}
const actions = {
  workspaceView: ['page'],
  workspaceDispatch: ['batchId', 'page'],
  workspaceHandover: ['batchId', 'area', 'from', 'owner', 'revision', 'accessVersion'],
  workspaceExport: [],
  workspacePreview: ['project'],
  workspaceInstall: ['project', 'ticket'],
  workspacePause: ['revision', 'to', 'accessVersion'],
  workspaceTransfer: [],
  workspaceResume: ['id'],
  workspaceUndo: ['key'],
  workspaceRevoke: ['userId', 'accessVersion'],
  workspaceGrant: [
    'revision',
    'userId',
    'batchId',
    'area',
    'actor',
    'role',
    'hours',
    'bind',
    'accessVersion',
  ],
  workspaceAct: ['revision', 'operation', 'epoch', 'page'],
}
function incoming(state, ctx, file) {
  const w = state.workspace
  ensure(!w || w.travel?.pending, 'EXISTS', '当前部署已有协作项目，不能直接覆盖')
  if (file?.format === transfer.FORMAT) {
    ensure(ctx.sha256 && !ctx.demo, 'TRANSFER', '请在独立云环境接收正式迁移文件')
    return transfer.receive(
      transfer.read(file, ctx.sha256),
      'wechat',
      w?.project,
      w?.travel,
      state.teamKey,
    )
  }
  ensure(!w, 'BRANCH', '接回项目需要本次迁出的后续迁移文件')
  const project = restore(file)
  ensure(project.teamKey === state.teamKey, 'DEPLOYMENT', '请使用同一团队的项目文件')
  ensure(!project.sample || ctx.demo, 'SAMPLE', '请用正式项目，演示数据不能迁入云环境')
  return { project, travel: { pending: null, trail: [] } }
}
function grantMember(state, ctx, input) {
  const w = state.workspace
  const member = memberOf(state, input.userId)
  let grant = w.grants.find((g) => g.userId === member.id)
  if (input.type === 'workspaceRevoke') {
    ensure(grant?.enabled, 'NOT_FOUND', '没有可撤销的权限')
    grant.enabled = false
    return '撤销 ' + grant.actor + ' 的权限'
  }
  ensure(member.status === 'active', 'FORBIDDEN', '仅可分配给在册成员')
  const role = oneOf(input.role, Object.keys(tasks), '任务权限')
  const scope = grantScope(w.project, role, input.batchId, input.area)
  const actor = label(input.actor || grant?.actor || '微信岗-' + (w.grants.length + 1), '经手人代号')
  const others = w.grants.filter(
    (g) => g.userId !== member.id && normalize(g.actor) === normalize(actor),
  )
  ensure(
    !others.some((g) => g.enabled && (!g.expires || ctx.now < g.expires)),
    'DUPLICATE',
    '该代号正在使用，请先核对',
  )
  const unchanged =
    grant?.enabled &&
    (!grant.expires || grant.expires > ctx.now) &&
    grant.actor === actor &&
    grant.role === role &&
    grant.batchId === scope.batchId &&
    sameArea(grant.area, scope.area)
  if (
    !unchanged &&
    (others.length || w.project.batches.some((b) => b.demands.some((row) => involved(row, actor))))
  ) {
    const count =
      role === 'worker'
        ? inspect(batchOf(w.project, scope.batchId)).ready.filter(
            (row) => sameArea(row.area, scope.area) && involved(row, actor),
          ).length
        : 0
    ensure(
      input.bind === true,
      'BIND',
      `代号「${actor}」曾被使用。接续后可查看本组 ${count} 条已有任务的明细，包括服务对象和确认人。请核实本人和授权范围。`,
    )
    ensure(input.revision === w.project.revision, 'STALE', '任务已更新，请刷新后重新核对代号')
  }
  if (!grant) {
    grant = { userId: member.id }
    w.grants.push(grant)
  }
  const hours = integer(input.hours ?? 168, '有效小时', 1, 8760)
  Object.assign(grant, scope, {
    enabled: true,
    actor,
    epoch: state.revision + 1,
    expires: ctx.now + hours * 3600000,
  })
  return (
    '授权 ' +
    actor +
    ' · ' +
    tasks[role] +
    ' · 批次 ' +
    scope.batchId +
    ' ' +
    scope.area +
    ' · ' +
    hours +
    ' 小时'
  )
}
function perform(state, ctx, user, input) {
  const w = state.workspace,
    grant = permission(state, user, ctx.now)
  const cmd = input.operation
  if (grant.role === 'planner' || grant.role === 'reviewer') {
    const approve = grant.role === 'reviewer'
    ensure(
      approve ? cmd?.type === 'approve' : ['checkin', 'backfill'].includes(cmd?.type),
      'ACCESS',
      '仅可处理授权的出勤操作',
    )
    keys(
      cmd,
      [
        'type',
        'shiftId',
        'person',
        ...(approve ? ['minutes'] : cmd.type === 'backfill' ? ['actual', 'reason'] : []),
      ],
      '出勤操作',
    )
  }
  const operation = grant.role === 'worker' ? cmd : { ...cmd, batchId: grant.batchId }
  checkRevision(w.project, grant, input.revision, operation, w.recent)
  if (grant.role === 'publisher')
    ensure(w.openingLeads?.[grant.batchId] !== user.id, 'FORBIDDEN', '不能由同一微信账号确认并启用')
  w.project = scopedChange(w.project, grant, operation, ctx).project
  // Local account binding stays at this deployment, never in the portable file.
  if (grant.role === 'leader') w.openingLeads = { ...w.openingLeads, [grant.batchId]: user.id }
  w.recent = [...(w.recent || []), effect(grant, operation, w.project.revision)].slice(-WINDOW)
}
function readWorkspace(state, ctx, input) {
  const current = state.workspace
  const { type } = input
  if (type === 'workspaceDispatch') {
    ensure(current && !current.travel?.pending, 'FROZEN', '请核对项目状态')
    const b = batchOf(current.project, input.batchId)
    const items = loads(inspect(b), current.grants, b.id, ctx.now)
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
    const page = Math.min(pages - 1, integer(input.page ?? 0, '交班页', 0, 10000))
    return {
      state,
      reply: {
        ok: true,
        dispatch: {
          revision: current.project.revision,
          page,
          pages,
          batchId: b.id,
          jobs: items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE),
        },
      },
    }
  }
  if (type === 'workspaceExport' || type === 'workspaceTransfer') {
    ensure(current, 'NOT_FOUND', '请先导入项目')
    if (type === 'workspaceExport') return { state, reply: { ok: true, project: copy(current.project) } }
    ensure(current.travel?.pending && ctx.sha256, 'TRANSFER', '请先暂停写入')
    return { state, reply: { ok: true, project: outgoing(current, ctx) } }
  }
  if (type === 'workspacePreview') {
    const { project, travel } = incoming(state, ctx, input.project)
    return {
      state,
      reply: {
        ok: true,
        manifest: transfer.manifest(project),
        previous: current ? transfer.manifest(current.project) : null,
        last: travel.trail.slice(-1)[0] || null,
      },
    }
  }
}
function updateWorkspace(state, next, ctx, user, input) {
  const { type } = input
  let workspaceEvent
  const w = next.workspace
  if (type === 'workspaceInstall') {
    ensure(
      input.ticket === undefined ||
        (ctx.staged && ctx.staged.expires > ctx.now && input.project === undefined),
      'FILE',
      '预览已过期或已更换，请重新选择原文件',
    )
    const received = incoming(state, ctx, input.ticket === undefined ? input.project : ctx.staged.file)
    const previous = w ? { project: w.project, travel: w.travel } : null
    next.workspace = { ...received, grants: [], undo: { key: ctx.token(), previous } }
    workspaceEvent = w ? '接回项目' : '启用项目'
  } else {
    ensure(w, 'NOT_FOUND', '请先导入项目')
    if (type === 'workspaceUndo') {
      ensure(w.undo && input.key === w.undo.key, 'STALE', '项目已开始使用，无法撤回迁入')
      if (w.undo.previous) next.workspace = { ...w.undo.previous, grants: [] }
      else delete next.workspace
      workspaceEvent = '撤回迁入'
    } else if (type === 'workspaceResume') {
      ensure(w.travel?.pending && input.id === w.travel.pending.id, 'STALE', '交接编号已变更')
      w.travel.pending = null
      workspaceEvent = '取消迁出'
    } else {
      ensure(!w.travel?.pending, 'FROZEN', '项目已暂停写入')
      if (type !== 'workspaceAct')
        ensure(
          input.accessVersion === (w.accessVersion || 0),
          'STALE',
          '项目或成员权限已更新，请下拉刷新核对',
        )
      delete w.undo
      if (type === 'workspacePause') {
        ensure(ctx.sha256 && !ctx.demo, 'TRANSFER', '请在独立云环境办理正式迁移')
        ensure(w.project.revision === input.revision, 'STALE', '请刷新并核对最新项目')
        w.travel ??= { trail: [], pending: null }
        w.travel.pending = transfer.checkpoint(w.project, w.travel.trail, {
          id: ctx.token(),
          at: ctx.now,
          from: 'wechat',
          to: input.to,
        })
        for (const g of w.grants) g.enabled = false
        workspaceEvent = '暂停写入并撤销协作权限'
      } else if (type === 'workspaceHandover') {
        const { batchId, area, from, owner } = input
        const cmd = { type: 'handover', batchId, area, from, owner }
        authorizeHandover(cmd, w.grants, ctx.now)
        checkRevision(w.project, { role: 'admin' }, input.revision, cmd)
        w.project = change(w.project, cmd, {
          now: ctx.now,
          reportFor: ctx.reportFor,
          actor: '微信项目管理员',
        })
        workspaceEvent = w.project.audit[w.project.audit.length - 1].message
      } else if (type === 'workspaceGrant' || type === 'workspaceRevoke')
        workspaceEvent = grantMember(next, ctx, input)
      else perform(next, ctx, user, input)
    }
  }
  return workspaceEvent
}
function requestWork(state, ctx, input) {
  checkContext(state, ctx)
  ctx = { ...ctx, reportFor: reports() }
  const user = userFor(state, ctx)
  const { type } = input
  keys(input, ['type', ...(readOnly(type) ? [] : ['requestId']), ...actions[type]], '项目操作')
  if (type === 'workspaceView')
    return { state, reply: { ok: true, workspace: describe(state, ctx, user, input.page) } }
  const current = state.workspace
  if (type === 'workspaceAct') {
    const grant = permission(state, user, ctx.now)
    ensure((grant.epoch ?? 0) === (input.epoch ?? 0), 'STALE', '权限已更新，请下拉刷新核对')
    ensure(grant.role !== 'observer', 'ACCESS', '观察员只能查看进度汇总')
  } else ensure(user.admin, 'FORBIDDEN', '仅项目管理员可以管理权限和迁移')
  if (readOnly(type)) return readWorkspace(state, ctx, input)
  const { before, digest } = replay(state, ctx, input)
  if (before) {
    return {
      state,
      reply: { ok: true, replayed: true, workspace: describe(state, ctx, user, input.page) },
    }
  }
  const next = { ...state }
  if (current) {
    next.workspace = { ...current, grants: current.grants.map((g) => ({ ...g })) }
    if (current.travel) next.workspace.travel = { ...current.travel }
  }
  const workspaceEvent = updateWorkspace(state, next, ctx, user, input)
  record(next, ctx, input, digest, { ok: true }, workspaceEvent ? { workspaceEvent } : {})
  if (next.workspace && workspaceEvent && type !== 'workspaceHandover')
    next.workspace.accessVersion = next.revision
  return { state: next, reply: { ok: true, workspace: describe(next, ctx, user, input.page) } }
}
module.exports = { actions, requestWork, grantFor }
