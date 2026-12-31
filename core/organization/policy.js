// Portable policy contains post definitions and template bindings only.
// No account, appointment, roster or credentials belong in these files.
const { ensure, keys, text, oneOf, integer, identifier, bool, copy } = require('../validate')
const MODES = ['none', 'admin_exempt', 'independent']
const CHOICES = ['inherit', ...MODES]
const BUILT_IN = ['admin', 'owner', 'publisher']
const CAPABILITIES = ['owner', 'publisher', 'review', 'appoint', 'coordinate']
const ROUTES = ['assign', 'review', 'claim']
const LABEL = {
  none: '无需审批',
  admin_exempt: '管理员免审',
  independent: '独立复核',
  inherit: '跟随团队',
  admin: '业务管理',
  owner: '发起活动',
  publisher: '转发确认',
  review: '复核',
  appoint: '审核任职',
  coordinate: '分派与核定运营任务',
}
const ROUTE_LABEL = { assign: '指定任命', review: '申请后复核', claim: '符合条件可认领' }
const HINT_FORMAT = 'volunkit-publication-hints-1'
function newPosition(id, name, permissions = []) {
  return {
    id,
    name,
    permissions,
    requires: [],
    route: 'assign',
    approver: id === 'admin' ? 'steward' : 'admin',
    minimum: id === 'admin' ? 1 : 0,
    maximum: null,
    termDays: 0,
  }
}
function defaults(team) {
  return {
    minimum: 'none',
    defaultMode: 'independent',
    positions: BUILT_IN.map((id) =>
      newPosition(id, id === 'admin' ? '业务' + team.terms.admin : team.terms[id], [id]),
    ),
  }
}
function post(policy, id) {
  return policy.positions.find((p) => p.id === id)
}
function capable(p, capability) {
  return (
    !!p &&
    (p.permissions.includes(capability) ||
      (p.id === 'admin' && ['review', 'appoint', 'coordinate'].includes(capability)))
  )
}
function list(value, allowed, label) {
  ensure(
    Array.isArray(value) && value.length <= allowed.length && new Set(value).size === value.length,
    'INVALID',
    label + '须为不重复的选项',
  )
  for (const key of value) oneOf(key, allowed, label)
}
function validateOrganization(team, ops) {
  keys(ops, ['minimum', 'defaultMode', 'positions'], '组织规则')
  oneOf(ops.minimum, MODES, '最低要求')
  oneOf(ops.defaultMode, MODES, '默认审批')
  ensure(
    MODES.indexOf(ops.defaultMode) >= MODES.indexOf(ops.minimum),
    'FLOOR',
    '默认方式低于组织最低要求',
  )
  const { positions } = ops
  ensure(
    Array.isArray(positions) && positions.length >= 3 && positions.length <= 16,
    'INVALID',
    '请设置 3 至 16 个岗位',
  )
  const ids = new Set(),
    names = new Set()
  for (const p of positions) {
    keys(
      p,
      ['id', 'name', 'permissions', 'requires', 'route', 'approver', 'minimum', 'maximum', 'termDays'],
      '岗位',
    )
    identifier(p.id, '岗位标识')
    const name = text(p.name, '岗位名称', 24)
    ensure(
      name === p.name && !names.has(name) && !ids.has(p.id) && p.id !== 'steward',
      'INVALID',
      '岗位标识或名称重复、保留或含首尾空格',
    )
    names.add(name)
    ids.add(p.id)
    oneOf(p.route, ROUTES, '产生方式')
    list(p.requires, Object.keys(team.qualifications), '岗位资质')
    integer(p.minimum, '最低人数', 0, 500)
    if (p.maximum !== null) integer(p.maximum, '人数上限', Math.max(1, p.minimum), 500)
    integer(p.termDays, '任期天数', 0, 3650)
    if (BUILT_IN.includes(p.id)) {
      ensure(
        Array.isArray(p.permissions) && p.permissions.length === 1 && p.permissions[0] === p.id,
        'INVALID',
        '内置岗位权限不可更换',
      )
    } else list(p.permissions, CAPABILITIES, '岗位权限')
    if (p.id === 'admin')
      ensure(
        p.route === 'assign' && p.approver === 'steward' && p.maximum === null,
        'INVALID',
        '业务管理员只能由超级管理员任免，不设人数上限',
      )
    if (p.route === 'claim')
      ensure(
        p.permissions.every((k) => ['owner', 'publisher'].includes(k)),
        'INVALID',
        '含审核、运营管理等权限的岗位不能自助认领',
      )
  }
  ensure(
    BUILT_IN.every((k) => ids.has(k)),
    'INVALID',
    '需要保留管理员、领队和转发人岗位',
  )
  for (const p of positions) {
    if (p.approver !== 'steward')
      ensure(capable(post(ops, p.approver), 'appoint'), 'INVALID', p.name + ' 缺少有效的任职审批岗位')
    // A chain of vacant offices must always lead to an appointing authority.
    const seen = new Set([p.id])
    let next = p.approver
    while (next !== 'steward') {
      ensure(!seen.has(next), 'CYCLE', p.name + ' 的任职审批关系构成循环')
      seen.add(next)
      const parent = post(ops, next)
      ensure(parent, 'INVALID', '指定的任职审批岗位不存在')
      next = parent.approver
    }
  }
  return ops
}
function publication(value) {
  if (value && Object.prototype.hasOwnProperty.call(value, 'review')) {
    keys(value, ['review'], '旧发布规则')
    bool(value.review, '需要审批')
    return {
      mode: value.review ? 'independent' : 'none',
      initiator: 'owner',
      reviewer: 'admin',
      exempt: 'admin',
    }
  }
  keys(value, ['mode', 'initiator', 'reviewer', 'exempt'], '发布规则')
  oneOf(value.mode, CHOICES, '发布审批')
  const result = { initiator: 'owner', reviewer: 'admin', exempt: 'admin', ...value }
  for (const k of ['initiator', 'reviewer', 'exempt']) identifier(result[k], '岗位标识')
  return result
}
function binding(t) {
  return { id: t.id, version: t.version, ...publication(t.publication) }
}
function policyFromConfig(config) {
  return {
    schema: 1,
    ...copy(config.team.operations || defaults(config.team)),
    templates: config.templates.map(binding),
  }
}
function validateBinding(p, b, name) {
  keys(b, ['id', 'version', 'mode', 'initiator', 'reviewer', 'exempt'], '模板审批')
  oneOf(b.mode, CHOICES, '发布审批')
  ensure(capable(post(p, b.initiator), 'owner'), 'INVALID', name + ' 须指定有发起权的岗位')
  for (const k of ['reviewer', 'exempt'])
    ensure(capable(post(p, b[k]), 'review'), 'INVALID', name + ' 须指定有复核权的岗位')
  ensure(
    b.mode === 'inherit' || MODES.indexOf(b.mode) >= MODES.indexOf(p.minimum),
    'FLOOR',
    name + ' 低于组织最低要求',
  )
}
function validatePolicy(config, p) {
  keys(p, ['schema', 'minimum', 'defaultMode', 'positions', 'templates'], '组织方案')
  ensure(p.schema === 1, 'INVALID', '组织方案版本不支持')
  const { positions, minimum, defaultMode } = p
  validateOrganization(config.team, { positions, minimum, defaultMode })
  ensure(
    Array.isArray(p.templates) && p.templates.length === config.templates.length,
    'TEMPLATE',
    '请为每个模板设置审批方式',
  )
  for (const t of config.templates) {
    const b = p.templates.find((v) => v?.id === t.id)
    ensure(b && b.version === t.version, 'TEMPLATE', t.name + ' 版本变化，请重新核对审批方式')
    validateBinding(p, b, t.name)
  }
  return p
}
// A new deployment cannot silently overwrite an organization's live policy.
// New or upgraded templates require the steward to confirm a binding.
function editingPolicy(config, p) {
  const draft = copy(p)
  draft.templates = config.templates.map((t) => {
    const old = p.templates.find((b) => b.id === t.id)
    if (old?.version === t.version) return old
    const proposed = binding(t)
    const resolved = (b) => (b.mode === 'inherit' ? p.defaultMode : b.mode)
    const current = old || proposed
    const strictest =
      MODES[
        Math.max(
          MODES.indexOf(p.minimum),
          MODES.indexOf(resolved(current)),
          MODES.indexOf(resolved(proposed)),
        )
      ]
    return {
      ...current,
      version: t.version,
      mode: resolved(current) === strictest ? current.mode : strictest,
    }
  })
  return copy(draft)
}
function effective(policy, t) {
  const row = policy.templates.find((b) => b.id === t.id && b.version === t.version)
  ensure(row, 'TEMPLATE', t.name + ' 尚未核对审批规则，请联系超级管理员')
  validateBinding(policy, row, t.name)
  return {
    ...row,
    mode: row.mode === 'inherit' ? policy.defaultMode : row.mode,
    source: row.mode === 'inherit' ? 'team' : 'template',
  }
}
function hints(config, policy) {
  validatePolicy(config, policy)
  return {
    format: HINT_FORMAT,
    templates: config.templates.map((t) => ({
      id: t.id,
      version: t.version,
      mode: effective(policy, t).mode,
    })),
  }
}
function importHints(config, local, data) {
  keys(data, ['format', 'templates'], '模板建议')
  ensure(
    data.format === HINT_FORMAT &&
      Array.isArray(data.templates) &&
      data.templates.length > 0 &&
      data.templates.length <= 16,
    'INVALID',
    '模板建议格式不正确',
  )
  const p = copy(local)
  const seen = new Set()
  for (const item of data.templates) {
    keys(item, ['id', 'version', 'mode'], '模板建议')
    oneOf(item.mode, MODES, '发布审批')
    ensure(!seen.has(item.id), 'INVALID', '模板建议重复')
    seen.add(item.id)
    const row = p.templates.find((r) => r.id === item.id && r.version === item.version)
    ensure(row, 'TEMPLATE', '本地未找到相同标识和版本的模板，请核对后手动设置')
    row.mode = item.mode
  }
  return validatePolicy(config, p)
}
module.exports = {
  MODES,
  CHOICES,
  BUILT_IN,
  CAPABILITIES,
  ROUTES,
  LABEL,
  ROUTE_LABEL,
  newPosition,
  defaults,
  post,
  capable,
  validateOrganization,
  publication,
  policyFromConfig,
  validatePolicy,
  editingPolicy,
  effective,
  hints,
  importHints,
}
