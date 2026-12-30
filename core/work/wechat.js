const { ensure, keys, copy } = require('../validate')
const { label } = require('../service')
const { checkContext, userFor } = require('../engine')
const { memberOf } = require('../rules')
const { batchOf } = require('./project')
const { restore } = require('./portable')
const { summary, scopedView, scopedChange } = require('./access')

function grantFor(state, user) {
  return user.status === 'active' && state.workspace?.grants.find((g) => g.userId === user.id)
}
function describe(state, ctx, user) {
  const w = state.workspace
  if (user.admin) {
    return {
      role: 'admin',
      teamKey: state.teamKey,
      installed: !!w,
      batches: w ? w.project.batches.map((b) => summary(w.project, b)) : [],
      members: state.members
        .filter((m) => m.status === 'active')
        .map((m) => ({ id: m.id, name: m.name })),
      grants: w ? copy(w.grants) : [],
    }
  }
  const grant = grantFor(state, user)
  ensure(grant && grant.enabled, 'FORBIDDEN', '请联系项目管理员分配任务范围')
  return scopedView(w.project, grant, ctx.now)
}
const actions = {
  workspaceView: [],
  workspaceExport: [],
  workspaceInstall: ['project'],
  workspaceGrant: ['userId', 'batchId', 'area', 'actor'],
  workspaceAct: ['revision', 'operation'],
}
function requestWork(state, ctx, input) {
  checkContext(state, ctx)
  const user = userFor(state, ctx)
  const { type, requestId } = input
  const read = ['workspaceView', 'workspaceExport'].includes(type)
  keys(input, ['type', ...(read ? [] : ['requestId']), ...actions[type]], '项目操作')
  if (type === 'workspaceView')
    return { state, reply: { ok: true, workspace: describe(state, ctx, user) } }
  if (type === 'workspaceExport') {
    ensure(user.admin && state.workspace, 'FORBIDDEN', '需要项目管理员权限')
    return { state, reply: { ok: true, project: copy(state.workspace.project) } }
  }
  ensure(
    typeof requestId === 'string' && /^[a-zA-Z0-9_-]{8,80}$/.test(requestId),
    'INVALID',
    '无效的请求编号',
  )
  if (type !== 'workspaceAct') ensure(user.admin, 'FORBIDDEN', '仅管理员可以安装项目或设置权限')
  const before = state.audit.find((a) => a.actorId === ctx.actorId && a.requestId === requestId)
  if (before) {
    ensure(before.type === type, 'REPLAY', '请为新操作生成新编号')
    return { state, reply: { ok: true, replayed: true, workspace: describe(state, ctx, user) } }
  }
  const next = copy(state)
  if (type === 'workspaceInstall') {
    ensure(!next.workspace, 'EXISTS', '已启用项目，不能直接覆盖。请先备份并在独立环境迁移')
    const project = restore(input.project)
    ensure(project.teamKey === state.teamKey, 'DEPLOYMENT', '请使用同一团队的项目文件')
    ensure(!project.sample || ctx.demo, 'SAMPLE', '请用正式项目，演示数据不能迁入云环境')
    next.workspace = { project, grants: [] }
  } else {
    const w = next.workspace
    ensure(w, 'NOT_FOUND', '请先导入项目')
    if (type === 'workspaceGrant') {
      const member = memberOf(state, input.userId)
      let grant = w.grants.find((g) => g.userId === member.id)
      if (!input.area) {
        ensure(grant, 'NOT_FOUND', '没有可撤销的权限')
        grant.enabled = false
      } else {
        ensure(member.status === 'active', 'FORBIDDEN', '仅可分配给在册成员')
        const batch = batchOf(w.project, input.batchId)
        ensure(summary(w.project, batch).areas.includes(input.area), 'AREA', '请选择现有分组')
        const actor = label(
          input.actor || grant?.actor || '微信岗-' + (w.grants.length + 1),
          '执行人代号',
        )
        ensure(
          !w.grants.some((g) => g.userId !== member.id && g.enabled && g.actor === actor),
          'DUPLICATE',
          '该代号正在使用，请先核对或撤销旧权限',
        )
        if (!grant) {
          grant = { userId: member.id, role: 'worker', projectId: w.project.id }
          w.grants.push(grant)
        }
        Object.assign(grant, { area: input.area, batchId: batch.id, enabled: true, actor })
      }
    } else {
      const grant = grantFor(state, user)
      ensure(grant && grant.enabled && !user.admin, 'FORBIDDEN', '请使用已分配的执行账号')
      ensure(input.revision === w.project.revision, 'STALE', '项目已更新，请下拉刷新核对')
      w.project = scopedChange(w.project, grant, input.operation, ctx).project
    }
  }
  next.revision++
  next.audit.push({
    at: ctx.now,
    revision: next.revision,
    requestId,
    actorId: ctx.actorId,
    type,
    target: null,
    subject: input.userId || null,
    result: { ok: true },
  })
  return { state: next, reply: { ok: true, workspace: describe(next, ctx, user) } }
}
module.exports = { actions, requestWork, grantFor }
