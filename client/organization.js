// Shared by the setup configurator and the native policy editor. Only the
// definitions and validation travel to the device. The server alone decides
// who holds an office and whether a particular action is allowed.
const policy = require('../core/organization/policy')
const { copy, ensure, localTime } = require('../core/validate')
const { LABEL, ROUTE_LABEL, BUILT_IN, CAPABILITIES, MODES, CHOICES, ROUTES, post, capable } = policy
/** @param {string[]} ids @param {Record<string,string>} [names] */
const labels = (ids, names = LABEL) => ids.map((id) => ({ id, name: names[id] }))
const modes = labels(MODES),
  choices = labels(CHOICES),
  routes = labels(ROUTES, ROUTE_LABEL)
const fields = { initiator: '发起岗位', reviewer: '复核岗位', exempt: '可免审的复核岗位' }
function options(draft, permission) {
  return draft.positions.filter((p) => capable(p, permission)).map(({ id, name }) => ({ id, name }))
}
function modeTitle(mode, name) {
  return mode === 'admin_exempt' && name ? name + '免审' : LABEL[mode]
}
function bindings(config, draft) {
  return draft.templates.map((rule, index) => {
    const mode = rule.mode === 'inherit' ? draft.defaultMode : rule.mode
    const name = config.templates.find((t) => t.id === rule.id)?.name || rule.id
    const list = Object.keys(fields).map((key) => {
      const choices = options(draft, key === 'initiator' ? 'owner' : 'review')
      return {
        key,
        label: fields[key],
        options: choices,
        value: choices.findIndex((a) => a.id === rule[key]),
        visible:
          key === 'initiator' ||
          rule[key] !== 'admin' ||
          (key === 'reviewer' ? mode !== 'none' : mode === 'admin_exempt'),
        title: post(draft, rule[key])?.name || '请选择',
      }
    })
    const title = modeTitle(mode, list[2].title)
    return {
      name,
      index,
      version: rule.version,
      mode: CHOICES.indexOf(rule.mode),
      title,
      fields: list,
      description:
        list[0].title +
        '发起，' +
        (mode === 'none'
          ? '直接招募'
          : (mode === 'admin_exempt' ? title + '，其余由' : '由') + '其他' + list[1].title + '复核'),
    }
  })
}
function positions(config, draft) {
  return draft.positions.map((p, index) => {
    const appointments = [
      { id: 'steward', name: '超级管理员' },
      ...options(draft, 'appoint').filter((a) => a.id !== p.id),
    ]
    const certs = Object.entries(config.team.qualifications).map(([id, name]) => ({
      id,
      name,
      checked: p.requires.includes(id),
    }))
    const capabilities = labels(CAPABILITIES).map((q) => ({
      ...q,
      checked: p.permissions.includes(q.id),
    }))
    return {
      ...p,
      index,
      certs,
      capabilities,
      builtin: BUILT_IN.includes(p.id),
      permissionsLabel: p.permissions.map((k) => LABEL[k]).join('、') || '仅执行运营任务',
      appointments,
      approverIndex: appointments.findIndex((a) => a.id === p.approver),
      approverLabel: appointments.find((a) => a.id === p.approver)?.name || '请选择',
      routeIndex: ROUTES.indexOf(p.route),
      routeLabel: ROUTE_LABEL[p.route],
    }
  })
}
function editor(config, draft) {
  let warning = ''
  try {
    policy.validatePolicy(config, draft)
  } catch (error) {
    warning = error.message
  }
  return {
    draft,
    warning,
    minimum: MODES.indexOf(draft.minimum),
    defaultMode: MODES.indexOf(draft.defaultMode),
    rules: bindings(config, draft),
    posts: positions(config, draft),
  }
}
function addPosition(draft) {
  ensure(draft.positions.length < 16, 'LIMIT', '最多设置 16 个岗位')
  const next = copy(draft)
  let n = 1
  while (post(next, 'duty_' + n) || next.positions.some((p) => p.name === '新岗位 ' + n)) n++
  next.positions.push(policy.newPosition('duty_' + n, '新岗位 ' + n))
  return next
}
function removePosition(draft, index) {
  const next = copy(draft)
  const p = next.positions[index]
  ensure(p && !BUILT_IN.includes(p.id), 'INVALID', '请保留内置岗位')
  ensure(
    !next.positions.some((a) => a.approver === p.id) &&
      !next.templates.some((t) => Object.keys(fields).some((k) => t[k] === p.id)),
    'IN_USE',
    '请先更换引用该岗位的审批或发起规则',
  )
  next.positions.splice(index, 1)
  return next
}
function importDraft(config, local, data) {
  const next = data?.format
    ? policy.importHints(config, local, data)
    : policy.validatePolicy(config, data)
  ensure(MODES.indexOf(next.minimum) >= MODES.indexOf(local.minimum), 'FLOOR', '请保留本组织的最低要求')
  // Normalize binding order to the local template list. The source may have
  // sorted templates differently despite matching IDs and versions.
  return policy.editingPolicy(config, next)
}
function applyToConfig(config, draft) {
  policy.validatePolicy(config, draft)
  const next = copy(config)
  const { minimum, defaultMode, positions, templates } = copy(draft)
  next.team.operations = { minimum, defaultMode, positions }
  for (const t of next.templates) {
    const { mode, initiator, reviewer, exempt } = templates.find((b) => b.id === t.id)
    t.publication = { mode, initiator, reviewer, exempt }
  }
  return next
}
function changes(config, before, after) {
  const names = (p) => (p ? p.name : '未指定')
  const result = []
  if (before.minimum !== after.minimum) result.push('最低要求改为' + LABEL[after.minimum])
  if (before.defaultMode !== after.defaultMode) result.push('默认审批改为' + LABEL[after.defaultMode])
  for (const p of before.positions) if (!post(after, p.id)) result.push('移除' + p.name)
  for (const p of after.positions) {
    const old = post(before, p.id)
    if (JSON.stringify(old) === JSON.stringify(p)) continue
    const certs = p.requires.map((k) => config.team.qualifications[k] || k)
    const approver = p.approver === 'steward' ? '超级管理员' : names(post(after, p.approver))
    result.push(
      (old ? '调整' : '新增') +
        p.name +
        ' · ' +
        (certs.join('、') || '无额外资质') +
        ' · ' +
        ROUTE_LABEL[p.route] +
        ' · ' +
        approver +
        '办理 · ' +
        (p.permissions.map((key) => LABEL[key]).join('、') || '仅执行任务') +
        ' · ' +
        p.minimum +
        ' 至 ' +
        (p.maximum ?? '不限') +
        ' 人 · ' +
        (p.termDays ? p.termDays + ' 天' : '长期'),
    )
  }
  for (const rule of bindings(config, after)) {
    const b = after.templates[rule.index]
    const old = before.templates.find((v) => v.id === b.id)
    if (
      JSON.stringify(old) !== JSON.stringify(b) ||
      (b.mode === 'inherit' && before.defaultMode !== after.defaultMode)
    )
      result.push(rule.name + ' v' + rule.version + ' · ' + rule.description)
  }
  for (const t of before.templates)
    if (!after.templates.some((b) => b.id === t.id)) result.push('移除模板 ' + t.id)
  return result
}
const actionNames = {
  opsInitialize: '初始化与迁移',
  opsRegister: '建队登记',
  opsImport: '核验名册',
  opsPolicy: '调整组织规则',
  opsAppoint: '任命',
  opsRenew: '续任',
  opsApply: '申请或认领',
  opsRevoke: '解除任职',
  opsDecide: '复核任职',
  opsWithdraw: '撤回申请',
  opsOffer: '发起移交',
  opsCancel: '取消移交',
  opsAccept: '接收移交',
  opsRecover: '恢复管理',
  opsAssign: '分派运营任务',
  opsReassign: '转派任务',
  opsStartTask: '接单',
  opsSubmit: '提交结果',
  opsVerify: '核定工作',
  opsCloseTask: '终止任务',
  member: '成员与资质变更',
  grant: '培训确认',
}
const results = {
  ok: '完成',
  pending: '待确认',
  cancelled: '已取消',
  declined: '未通过',
  withdrawn: '已撤回',
  returned: '已退回',
}
function logEntries(log) {
  return log.entries.map((row) => ({
    index: row.index,
    title: actionNames[row.type] || row.type,
    time: row.time,
    actor: row.actor,
    target: row.target,
    result: results[row.result] || row.result,
    before: JSON.stringify(row.before),
    after: JSON.stringify(row.after),
  }))
}
function startView(data) {
  const states = { assigned: '待接单', accepted: '执行中', submitted: '待核定' }
  if (!data.ready) return data
  return {
    ...data,
    positions: data.positions.map((p) => ({
      ...p,
      routeLabel: ROUTE_LABEL[p.route],
      requiresLabel: p.requires.join('、') || '无额外资质',
    })),
    tasks: {
      ...data.tasks,
      rows: data.tasks.rows.map((t) => ({
        ...t,
        statusLabel: states[t.status],
        time: localTime(t.assignedAt),
      })),
    },
  }
}
module.exports = {
  ...policy,
  editor,
  modes,
  choices,
  routes,
  labels,
  bindings,
  positions,
  options,
  addPosition,
  removePosition,
  applyToConfig,
  importDraft,
  changes,
  logEntries,
  startView,
}
