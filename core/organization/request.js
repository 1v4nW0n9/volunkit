const { copy, ensure, keys } = require('../validate')
const { record, replay } = require('../history')
const { actorFor, hasPermission } = require('./authority')
const { post } = require('./policy')
const { changePosition, checkVersion, register, canStaff } = require('./appointments')
const {
  initialize,
  offer,
  transfer,
  importRoster,
  previewPolicy,
  amendPolicy,
  requireSteward,
} = require('./governance')
const { project, logView } = require('./projection')
const { duty } = require('./duties')
const postFields = ['userId', 'position']
const actions = {
  opsInitialize: [initialize, []],
  opsRegister: [register, ['name', 'roles']],
  opsImport: [importRoster, ['rows']],
  opsOffer: [offer, ['userId']],
  opsCancel: [transfer, ['offerId']],
  opsAccept: [transfer, ['offerId']],
  opsRecover: [transfer, []],
  opsPolicy: [amendPolicy, ['policy', 'confirmChanges']],
  opsAppoint: [changePosition, postFields],
  opsRevoke: [changePosition, postFields],
  opsApply: [changePosition, [...postFields, 'renew']],
  opsRenew: [changePosition, postFields],
  opsDecide: [changePosition, [...postFields, 'applicationId', 'accept']],
  opsWithdraw: [changePosition, [...postFields, 'applicationId']],
  opsAssign: [duty, ['userId', 'position', 'title']],
  opsReassign: [duty, ['userId', 'taskId']],
  opsStartTask: [duty, ['taskId']],
  opsSubmit: [duty, ['taskId', 'outcome', 'minutes']],
  opsVerify: [duty, ['taskId', 'accept', 'reason']],
  opsCloseTask: [duty, ['taskId', 'reason']],
}
const organizationOperations = ['opsView', 'opsLog', 'opsPreview', ...Object.keys(actions)]
function operation(state, ctx, cmd) {
  const actor = actorFor(state, ctx)
  if (cmd.type === 'opsView') {
    keys(cmd, ['type', 'terms', 'applications', 'tasks'], '组织运营')
    return { state, reply: { ok: true, organization: copy(project(state, ctx, cmd)) } }
  }
  if (cmd.type === 'opsPreview') {
    keys(cmd, ['type', 'policy', 'opsVersion'], '规则预览')
    requireSteward(actor)
    checkVersion(state.organization, cmd.opsVersion)
    return { state, reply: { ok: true, impact: previewPolicy(state, ctx, cmd, actor) } }
  }
  if (cmd.type === 'opsLog') {
    keys(cmd, ['type', 'page'], '变更记录')
    return { state, reply: copy(logView(state, ctx, cmd)) }
  }
  const [apply, fields] = actions[cmd.type]
  keys(cmd, ['type', 'requestId', 'opsVersion', 'confirmed', ...fields], '组织运营')
  ensure(cmd.confirmed === true, 'CONFIRM', '请核对身份与影响后再次确认')
  if (fields.includes('userId'))
    ensure(
      typeof cmd.userId === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(cmd.userId),
      'INVALID',
      '请核对内部账号标识',
    )
  if (fields.includes('taskId'))
    ensure(typeof cmd.taskId === 'string' && /^t[a-z0-9]+$/.test(cmd.taskId), 'INVALID', '请选择任务')
  if (fields.includes('position')) ensure(typeof cmd.position === 'string', 'INVALID', '请选择岗位')
  if (
    ['opsOffer', 'opsCancel', 'opsPolicy', 'opsImport', 'opsRegister'].includes(cmd.type) ||
    (['opsAppoint', 'opsRenew', 'opsRevoke'].includes(cmd.type) && cmd.position === 'admin')
  )
    requireSteward(actor)
  // Revoking an office also revokes the ability to obtain a successful
  // acknowledgement for a previously completed management request.
  const org = state.organization
  if (org && ['opsAppoint', 'opsRenew', 'opsRevoke', 'opsDecide'].includes(cmd.type)) {
    const p = post(org.policy, cmd.position)
    ensure(p && canStaff(actor, p), 'FORBIDDEN', '请由指定审批人办理')
  }
  if (org && ['opsAssign', 'opsReassign', 'opsVerify', 'opsCloseTask'].includes(cmd.type))
    ensure(hasPermission(org, actor, 'coordinate'), 'FORBIDDEN', '需要当前有效的运营管理权限')
  const { before, digest } = replay(state, ctx, cmd)
  // Successful control operations return an acknowledgement only. Never
  // replay a cached roster, preview or authorization decision.
  if (before) return { state, reply: { ok: true, replayed: true } }
  checkVersion(state.organization, cmd.opsVersion)
  ensure(state.organization || cmd.type === 'opsInitialize', 'FORBIDDEN', '请先由部署方指定首任管理人')
  const next = {
    ...state,
    members: copy(state.members),
    records: state.records.slice(),
    messages: state.messages.slice(),
  }
  if (state.organization)
    next.organization = { ...copy(state.organization), version: state.organization.version + 1 }
  apply(next, ctx, cmd, actor)
  record(next, ctx, cmd, digest, { ok: true })
  return { state: next, reply: { ok: true } }
}
module.exports = { organizationOperations, operation }
