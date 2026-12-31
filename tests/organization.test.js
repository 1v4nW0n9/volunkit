const test = require('node:test')
const assert = require('node:assert/strict')
const { defaults, NOW } = require('./fixture')
const { emptyState } = require('../core/engine')
const { request } = require('../core/request')
const { readOnly } = require('../core/operations')
const { copy, localTime } = require('../core/validate')
const {
  policyFromConfig,
  newPosition,
  validatePolicy,
  hints,
  importHints,
} = require('../core/organization/policy')

function team(config = defaults(), initial = emptyState(config.team.key)) {
  let state = initial,
    now = NOW,
    seq = 0
  const ctx = (actorId) => ({
    actorId,
    config,
    now,
    demo: true,
    bootstrap: 'jia',
    legacyAdmins: [],
    admin: false,
    token: () => 'demo-a',
    code: () => '123456',
  })
  function send(actor, type, fields = {}, extra = {}) {
    const cmd = {
      type,
      ...(!readOnly(type) ? { requestId: 'team-request-' + ++seq } : {}),
      ...((type.startsWith('ops') && !readOnly(type)) ||
      ['opsPreview', 'create', 'review', 'member', 'takeover', 'reviewHandoff', 'grant'].includes(type)
        ? { opsVersion: state.organization?.version || 0 }
        : {}),
      ...fields,
    }
    const response = request(state, { ...ctx(actor), ...extra }, cmd)
    state = response.state
    return response.reply
  }
  function decision({ userId, position }, accept = true) {
    const row = state.organization.applications.find(
      (a) => a.userId === userId && a.position === position,
    )
    return { userId, position, accept, confirmed: true, applicationId: row.id }
  }
  function reject(actor, type, fields, code = 'FORBIDDEN', extra) {
    const before = copy(state)
    assert.throws(
      () => send(actor, type, fields, extra),
      (err) => err.code === code,
    )
    assert.deepEqual(state, before)
  }
  const apply = (id, name, roles = [], by = 'jia', qualifications = {}) => {
    send(id, 'apply', { name })
    send(by, 'member', { userId: id, status: 'active', roles, qualifications })
  }
  function create(actor, idx = 0, extra = {}) {
    const tpl = config.templates[idx]
    const res = send(actor, 'create', {
      templateId: tpl.id,
      templateVersion: tpl.version,
      title: tpl.name,
      location: '虚构场地',
      start: localTime(now + 86400000),
      ...extra,
    })
    return state.events.find((e) => e.id === res.eventId)
  }
  return {
    send,
    decision,
    reject,
    create,
    apply,
    config,
    view: (id) => send(id, 'view').view,
    policy: () => copy(state.organization.policy),
    update: (policy) => {
      const { confirmChanges } = send('jia', 'opsPreview', { policy }).impact
      return send('jia', 'opsPolicy', { policy, confirmed: true, confirmChanges })
    },
    tick: (ms) => {
      now += ms
    },
    state: () => state,
  }
}
const appoint = (userId, position = 'admin') => ({ userId, position, confirmed: true })
function start(t = team()) {
  t.send('jia', 'opsInitialize', { confirmed: true })
  t.send('jia', 'opsRegister', { name: '甲', roles: ['owner'], confirmed: true })
  return t
}
function trio() {
  const t = start()
  t.apply('yi', '乙')
  t.send('jia', 'opsAppoint', appoint('yi'))
  t.apply('bing', '丙', ['owner'], 'yi')
  return t
}
test('初始指定不随访问顺序变化，超级管理员登记一次，不得自授专业资质', () => {
  const t = team()
  assert.equal(t.view('yi').me.admin, false)
  t.reject('yi', 'opsInitialize', { confirmed: true })
  t.send('jia', 'opsInitialize', { confirmed: true })
  assert.equal(t.view('jia').me.superAdmin, true)
  assert.equal(t.view('jia').canCreate, false)
  t.reject(
    'jia',
    'opsRegister',
    { name: '甲', roles: ['owner'], qualifications: { trained: null }, confirmed: true },
    'INVALID',
  )
  t.send('jia', 'opsRegister', { name: '甲', roles: ['owner'], confirmed: true })
  t.reject('jia', 'opsRegister', { name: '甲', roles: [], confirmed: true }, 'STAGE')
  t.reject('jia', 'member', {
    userId: 'jia',
    roles: ['owner'],
    status: 'active',
    qualifications: { trained: null },
  })
  assert.deepEqual(t.view('jia').me.qualifications, {})
})
test('甲乙丙完成任命和三种发布方式，既有待审不能事后豁免，外部预约条件保留', () => {
  const t = trio()
  t.reject('yi', 'opsAppoint', appoint('bing'))
  t.reject('yi', 'opsPolicy', { policy: t.policy(), confirmed: true })
  assert.equal(t.view('yi').canCreate, false)
  const p = t.policy()
  p.templates[0].mode = 'none'
  p.templates[1].mode = 'admin_exempt'
  p.templates[2].mode = 'independent'
  t.update(p)
  const expected = [
    ['published', 'published'],
    ['published', 'pending'],
    ['pending', 'pending'],
  ]
  const events = expected.map((pair, i) =>
    ['jia', 'bing'].map((actor, j) => {
      const e = t.create(actor, i)
      assert.equal(e.stage, pair[j])
      assert.equal(e.shift.invite, null)
      return e
    }),
  )
  assert.equal(events[1][0].approval.reason, 'admin_exempt')
  assert.equal(
    t.state().audit.some((r) => r.type === 'review'),
    false,
  )
  t.reject('jia', 'review', { eventId: events[2][0].id, accept: true })
  t.send('yi', 'review', { eventId: events[2][0].id, accept: true })
  const before = events[1][1]
  t.send('jia', 'opsAppoint', appoint('bing'))
  p.templates[1].mode = 'none'
  t.update(p)
  t.reject('bing', 'review', { eventId: before.id, accept: true })
  const after = t.state().events.find((e) => e.id === before.id)
  assert.equal(after.stage, 'pending')
  assert.deepEqual(after.approval, before.approval)
})
test('各团队独立的审批下限、模板继承和携带范围，不允许未知授权、循环审批或申请人自提权', () => {
  const first = defaults()
  first.templates[0].publication = { review: false }
  first.templates[1].publication = { mode: 'inherit' }
  const a = policyFromConfig(first)
  a.defaultMode = 'admin_exempt'
  a.positions[1].route = 'claim'
  const portable = hints(first, a)
  assert.deepEqual(
    portable.templates.map((b) => b.mode),
    ['none', 'admin_exempt', 'independent', 'independent'],
  )
  assert.deepEqual(Object.keys(portable).sort(), ['format', 'templates'])
  assert.deepEqual(Object.keys(portable.templates[0]).sort(), ['id', 'mode', 'version'])
  const second = defaults()
  const b = policyFromConfig(second)
  b.minimum = 'independent'
  assert.throws(() => importHints(second, b, portable), { code: 'FLOOR' })
  b.minimum = 'none'
  const updated = importHints(second, b, portable)
  assert.deepEqual(updated.positions, b.positions)
  assert.equal(updated.defaultMode, 'independent')
  assert.equal(updated.templates[0].mode, 'none')
  assert.equal(b.templates[0].mode, 'independent')
  assert.throws(() => importHints(second, b, { ...portable, members: [] }), { code: 'INVALID' })
  assert.throws(
    () =>
      importHints(second, b, { ...portable, templates: [{ ...portable.templates[0], version: 10 }] }),
    { code: 'TEMPLATE' },
  )
  const bad = (change, code = 'INVALID') => {
    const p = copy(b)
    change(p)
    assert.throws(() => validatePolicy(second, p), { code })
  }
  bad((p) => (p.positions[1].requires = ['missing']))
  bad((p) => (p.positions[0].approver = 'admin'))
  bad((p) => (p.positions[0].route = 'claim'))
  bad((p) => (p.positions[1].permissions = ['admin']))
  bad((p) => p.positions.push({ ...newPosition('super', '超级授权', ['appoint']), route: 'claim' }))
  bad((p) => (p.positions[0].maximum = 1))
  bad((p) => (p.templates[0].reviewer = 'owner'))
  bad((p) => (p.templates[0].role = 'admin'))
  bad(
    (p) =>
      p.positions.push(
        { ...newPosition('a', '初审', ['appoint']), approver: 'b' },
        { ...newPosition('b', '复核', ['appoint']), approver: 'a' },
      ),
    'CYCLE',
  )
  bad((p) => p.positions.push({ ...newPosition('a', '审核', ['review']), minimum: 3, maximum: 1 }))
})

test('普通岗位开放认领仍限制资质、人数和管理员自办，申请不得跳过他人审核', () => {
  const t = trio()
  t.apply('ding', '丁', [], 'yi', { trained: null })
  const p = t.policy(),
    position = p.positions[2]
  Object.assign(position, { requires: ['trained'], route: 'claim', minimum: 1, maximum: 1, termDays: 7 })
  p.positions[1].route = 'review'
  t.update(p)
  const mine = appoint('ding', 'publisher')
  t.reject('bing', 'opsApply', appoint('bing', 'publisher'), 'INELIGIBLE')
  t.reject('bing', 'opsApply', mine)
  t.reject('yi', 'opsAppoint', appoint('ding', 'owner'))
  t.reject('yi', 'member', {
    userId: 'ding',
    status: 'active',
    roles: ['owner'],
    qualifications: { trained: null },
  })
  t.send('ding', 'opsApply', mine)
  assert.deepEqual(t.view('ding').me.roles, ['publisher'])
  assert.equal(t.view('ding').totalMinutes, 0)
  const jobs = () => t.send('ding', 'opsView').organization
  assert.equal(jobs().positions[2].due, 1)
  assert.equal(jobs().positions[2].missing, 0)
  assert.equal(jobs().terms.total, 1)
  assert.equal(jobs().policy, undefined)
  t.apply('wu', '戊', [], 'yi', { trained: null })
  t.reject('wu', 'opsApply', appoint('wu', 'publisher'), 'FULL')
  t.send('yi', 'member', { userId: 'ding', roles: ['publisher'], status: 'active', qualifications: {} })
  assert.equal(jobs().positions[2].missing, 1)
  assert.equal(jobs().positions[2].reserved, 1)
  assert.deepEqual(t.view('ding').me.roles, [])
  t.tick(7 * 86400000)
  assert.equal(jobs().positions[2].reserved, 0)
  assert.equal(jobs().positions[2].mine, '任期已满')
  t.send('jia', 'member', {
    userId: 'yi',
    roles: [],
    status: 'active',
    qualifications: { trained: null },
  })
  const admin = appoint('yi', 'publisher')
  t.send('yi', 'opsApply', admin)
  assert.equal(t.view('yi').me.roles.length, 0)
  t.reject('yi', 'opsDecide', t.decision(admin))
  t.send('jia', 'opsDecide', t.decision(admin))
  assert.deepEqual(t.view('yi').me.roles, ['publisher'])
  t.reject(
    'jia',
    'member',
    { userId: 'yi', roles: [], status: 'suspended', qualifications: {} },
    'ADMIN_ACTIVE',
  )
  t.send('jia', 'opsRevoke', appoint('yi'))
  t.send('jia', 'member', { userId: 'yi', roles: [], status: 'suspended', qualifications: {} })
  t.reject('yi', 'opsView', {})
  assert.deepEqual(t.view('yi').me.positions, [])
})

test('自定义岗位只获得指定模板的发起、任职复核与发布复核范围，证书到期实时停权', () => {
  const t = trio()
  const p = t.policy()
  const coach = { ...newPosition('coach', '课程督导', ['review', 'appoint']), requires: ['trained'] }
  const lecturer = {
    ...newPosition('lecturer', '主讲人', ['owner']),
    route: 'review',
    approver: 'coach',
  }
  p.positions.push(coach, lecturer)
  Object.assign(p.templates[2], { mode: 'independent', initiator: 'lecturer', reviewer: 'coach' })
  t.update(p)
  t.apply('ding', '丁', [], 'yi', { trained: NOW + 3600000 })
  t.send('yi', 'opsAppoint', appoint('ding', 'coach'))
  const applicant = appoint('bing', 'lecturer')
  t.send('bing', 'opsApply', applicant)
  assert.equal(t.send('yi', 'opsView').organization.applications.total, 0)
  t.reject('yi', 'opsDecide', t.decision(applicant))
  t.send('ding', 'opsDecide', t.decision(applicant))
  const lecture = t.create('bing', 2)
  const parent = t.create('bing', 0)
  assert.equal(t.view('ding').me.admin, false)
  assert.equal(t.view('ding').members, undefined)
  t.reject('ding', 'report', {})
  t.reject('ding', 'opsLog', {})
  assert.deepEqual(
    t.view('ding').events.map((e) => e.id),
    [lecture.id],
  )
  assert.equal(t.view('ding').events[0].can.review, true)
  t.reject('yi', 'review', { eventId: lecture.id, accept: true })
  t.reject('ding', 'review', { eventId: parent.id, accept: true })
  t.send('ding', 'review', { eventId: lecture.id, accept: true })
  assert.equal(t.state().events.find((e) => e.id === lecture.id).lastReview.by, 'ding')
  const another = t.create('bing', 2)
  t.tick(3600001)
  t.reject('ding', 'review', { eventId: another.id, accept: true })
  assert.ok(!t.view('ding').me.positions.includes('coach'))
  assert.match(t.view('bing').publication[2].message, /暂无其他/)
  t.reject('ding', 'opsRevoke', applicant)
  const changed = t.policy()
  changed.positions.at(-1).permissions.push('coordinate')
  t.reject('jia', 'opsPolicy', { policy: changed, confirmed: true }, 'IN_USE')
})
test('名册以完整标识和核验依据导入，重复、本人、暗藏角色或无效资质整批回退', () => {
  const t = start()
  const entry = {
    userId: 'yi',
    name: '乙',
    basis: '入职培训记录 12',
    qualifications: { trained: NOW + 10000 },
  }
  const cmd = (rows) => ({ confirmed: true, rows })
  t.reject('jia', 'opsImport', cmd([entry, { ...entry, userId: 'jia' }]))
  t.reject('jia', 'opsImport', cmd([entry]), 'INVALID', { demo: false })
  t.reject('jia', 'opsImport', cmd([entry, entry]), 'DUPLICATE')
  for (const invalid of [
    { basis: '' },
    { qualifications: { unlisted: null } },
    { roles: ['owner'] },
    { admin: true },
  ])
    t.reject('jia', 'opsImport', cmd([{ ...entry, ...invalid }]), 'INVALID')
  t.send('yi', 'apply', { name: '乙' })
  t.send('jia', 'opsImport', cmd([entry]))
  assert.equal(t.view('yi').me.status, 'active')
  assert.deepEqual(t.view('yi').me.roles, [])
  assert.equal(t.view('yi').me.admin, false)
  const log = t.send('jia', 'opsLog').log.entries[0]
  assert.equal(log.after[0].basis, entry.basis)
  assert.deepEqual(log.after[0].qualifications, entry.qualifications)
  assert.equal(log.actor, 'jia')
  t.reject('yi', 'opsImport', cmd([{ ...entry, userId: 'bing' }]))
})
test('调整岗位要求先只读预览，新版本模板须核对，旧模板和已提交活动仍按快照审批', () => {
  const t = trio()
  const event = t.create('bing')
  const next = t.policy()
  next.positions[1].requires = ['trained']
  const state = copy(t.state())
  assert.equal(t.send('jia', 'opsPreview', { policy: next }).impact.paused, 2)
  assert.deepEqual(t.state(), state)
  t.reject('yi', 'opsPreview', { policy: next })
  t.reject('jia', 'opsPolicy', { policy: next, confirmed: true, opsVersion: 1 }, 'STALE')
  t.update(next)
  assert.equal(t.view('bing').canCreate, false)
  const previous = t.policy()
  previous.positions[1].requires = []
  assert.equal(t.send('jia', 'opsPreview', { policy: previous }).impact.restored, 2)
  t.update(previous)
  t.config.templates[0].version++
  t.config.templates[0].publication = { mode: 'none' }
  assert.equal(t.view('bing').publication[0].allowed, false)
  assert.throws(() => t.create('bing'), { code: 'TEMPLATE' })
  const org = t.send('jia', 'opsView').organization
  assert.equal(org.rebind, true)
  assert.equal(org.policy.templates[0].mode, 'independent')
  org.policy.templates[0].mode = 'none'
  const { impact } = t.send('jia', 'opsPreview', { policy: org.policy })
  assert.equal(impact.confirmChanges.length, 1)
  t.reject('jia', 'opsPolicy', { policy: org.policy, confirmed: true }, 'CONFIRM')
  t.send('jia', 'opsPolicy', {
    policy: org.policy,
    confirmed: true,
    confirmChanges: impact.confirmChanges,
  })
  assert.equal(t.create('bing').stage, 'published')
  const original = t.state().events.find((e) => e.id === event.id)
  assert.equal(original.stage, 'pending')
  assert.equal(original.approval.mode, 'independent')
  assert.equal(original.rules.version, 1)
  t.send('yi', 'review', { eventId: original.id, accept: true })
})

test('运营任务可退回、重派与结束，交付后任期届满仍可独立核定一次，不因任职自动入账', () => {
  const t = trio()
  const p = t.policy()
  p.positions.push({ ...newPosition('service', '会员服务', ['coordinate']), termDays: 2 })
  t.update(p)
  for (const id of ['bing', 'yi']) t.send('jia', 'opsAppoint', appoint(id, 'service'))
  const send = (user, type, fields) => t.send(user, type, { ...fields, confirmed: true })
  const assign = (userId) =>
    send('jia', 'opsAssign', { title: '培训材料维护', position: 'service', userId })
  assign('bing')
  const taskId = t.state().organization.tasks[0].id
  const cmd = { taskId, confirmed: true }
  t.reject('yi', 'opsStartTask', cmd)
  send('bing', 'opsStartTask', cmd)
  send('bing', 'opsSubmit', { taskId, outcome: '初稿', minutes: 55 })
  t.reject('bing', 'opsVerify', { ...cmd, accept: true })
  t.reject('jia', 'opsReassign', { ...cmd, userId: 'yi' }, 'STAGE')
  send('jia', 'opsVerify', { taskId, accept: false, reason: '缺材料目录' })
  send('jia', 'opsReassign', { taskId, userId: 'yi' })
  t.reject('bing', 'opsSubmit', { ...cmd, outcome: '补充', minutes: 60 })
  send('yi', 'opsStartTask', cmd)
  send('yi', 'opsSubmit', { taskId, outcome: '定稿已交接', minutes: 30 })
  t.reject('yi', 'opsVerify', { ...cmd, accept: true })
  assert.equal(t.view('yi').totalMinutes, 0)
  t.tick(2 * 86400000)
  t.reject('jia', 'opsAssign', { ...appoint('yi', 'service'), title: '新任务' }, 'INELIGIBLE')
  const verify = {
    ...cmd,
    accept: true,
    opsVersion: t.state().organization.version,
    requestId: 'approve-once',
  }
  send('jia', 'opsVerify', verify)
  assert.ok(send('jia', 'opsVerify', verify).replayed)
  t.reject('jia', 'opsVerify', { ...cmd, accept: true }, 'STAGE')
  assert.equal(t.view('yi').totalMinutes, 30)
  assert.equal(t.view('bing').totalMinutes, 0)
  assert.equal(t.state().records[0].approvedBy, 'jia')
  assert.match(t.send('jia', 'report').csv, /组织运营 · 会员服务/)
  assert.equal(t.state().organization.tasks.length, 0)
  t.send('jia', 'opsAppoint', appoint('yi', 'service'))
  assign('yi')
  send('jia', 'opsCloseTask', { taskId: t.state().organization.tasks[0].id, reason: '工作已转交' })
  assert.equal(t.view('yi').totalMinutes, 30)
})
test('续任保留原任期剩余时间，不可连续延长、替自己审批或让过期资质通过', () => {
  const t = start()
  const p = t.policy()
  p.positions[0].termDays = 30
  Object.assign(p.positions[2], { route: 'review', requires: ['trained'], termDays: 30, maximum: 1 })
  t.update(p)
  t.apply('yi', '乙')
  t.apply('bing', '丙', [], 'jia', { trained: NOW + 22 * 86400000 })
  const admin = appoint('yi')
  const sender = appoint('bing', 'publisher')
  t.send('jia', 'opsAppoint', admin)
  t.send('bing', 'opsApply', sender)
  t.send('yi', 'opsDecide', t.decision(sender))
  t.reject('jia', 'opsRenew', admin, 'STAGE')
  t.tick(21 * 86400000)
  t.reject('yi', 'opsRenew', admin)
  t.send('jia', 'opsRenew', admin)
  const terms = t.state().organization.appointments
  assert.equal(terms.filter((a) => a.userId === 'yi').length, 1)
  assert.equal(terms.find((a) => a.userId === 'yi').until, NOW + 60 * 86400000)
  t.reject('jia', 'opsRenew', admin, 'STAGE')
  t.reject('yi', 'opsRenew', sender)
  t.send('bing', 'opsApply', { ...sender, renew: true })
  t.tick(2 * 86400000)
  t.reject('yi', 'opsDecide', t.decision(sender), 'INELIGIBLE')
  t.send('yi', 'member', {
    userId: 'bing',
    status: 'active',
    roles: ['publisher'],
    qualifications: { trained: null },
  })
  t.send('yi', 'opsDecide', t.decision(sender))
  assert.equal(
    t.state().organization.appointments.find((a) => a.userId === 'bing').until,
    NOW + 60 * 86400000,
  )
  t.tick(37 * 86400000)
  assert.equal(t.view('yi').me.admin, false)
  assert.equal(t.view('jia').me.superAdmin, true)
  assert.deepEqual(t.view('bing').me.roles, [])
})
test('两个组织从同一代码载入不同任职方案，应用本地模板顺序且导入不能放宽最低要求', () => {
  const ui = require('../client/organization')
  const { seed } = require('../demo/local')
  const { validateConfig } = require('../core/config')
  const campus = require('../examples/operations/campus.json')
  const community = require('../examples/operations/community.json')
  const shared = require('../examples/operations/publication-hints.json')
  const config = defaults()
  const local = ui.policyFromConfig(config)
  assert.deepEqual(ui.hints(config, community), shared)
  for (const policy of [campus, community]) {
    const reordered = { ...policy, templates: policy.templates.slice().reverse() }
    const draft = ui.importDraft(config, local, reordered)
    const next = validateConfig(ui.applyToConfig(config, draft))
    assert.deepEqual(draft, policy)
    assert.deepEqual(ui.policyFromConfig(next), policy)
    const examples = seed(next, NOW)
    assert.equal(examples.events.length, 4)
    assert.ok(examples.events.every((e) => e.stage === 'published'))
  }
  assert.throws(() => ui.importDraft(config, campus, community), { code: 'FLOOR' })
  assert.throws(() => ui.importDraft(config, campus, shared), { code: 'FLOOR' })
  assert.deepEqual(config, defaults())
})
test('提前申请入队不妨碍首次建队，首任也不能绕过组织指定的独立任职复核', () => {
  const c = defaults()
  const ui = require('../client/organization')
  const p = policyFromConfig(c)
  p.positions[1].route = 'review'
  const t = team(ui.applyToConfig(c, p))
  t.send('yi', 'apply', { name: '乙' })
  t.send('jia', 'apply', { name: '甲' })
  t.send('jia', 'opsInitialize', { confirmed: true })
  t.reject('jia', 'opsRegister', { name: '甲', roles: ['owner'], confirmed: true })
  t.send('jia', 'opsRegister', { name: '甲', roles: [], confirmed: true })
  assert.equal(t.state().members.length, 2)
  assert.equal(t.view('jia').canCreate, false)
  t.send('jia', 'member', { userId: 'yi', status: 'active', roles: [], qualifications: {} })
  t.send('jia', 'opsAppoint', appoint('yi'))
  t.send('jia', 'opsApply', appoint('jia', 'owner'))
  t.send('yi', 'opsDecide', t.decision(appoint('jia', 'owner')))
  assert.equal(t.view('jia').canCreate, true)
})
test('日常管理所需资质到期只暂停履职，管理人仍可安排他人值守且不能自证', () => {
  const t = trio()
  t.send('yi', 'member', {
    userId: 'jia',
    roles: ['owner'],
    status: 'active',
    qualifications: { trained: NOW + 1000 },
  })
  t.send('jia', 'member', {
    userId: 'yi',
    roles: [],
    status: 'active',
    qualifications: { trained: null },
  })
  const p = t.policy()
  p.positions[0].requires = ['trained']
  p.templates[0].mode = 'admin_exempt'
  t.update(p)
  const first = t.create('jia')
  assert.equal(first.approval.reason, 'admin_exempt')
  assert.equal(first.approval.version, 1)
  assert.equal(first.approval.organizationVersion, t.state().organization.version)
  t.tick(1001)
  const profile = t.view('jia').me
  assert.ok(profile.superAdmin)
  assert.equal(profile.admin, false)
  assert.equal(t.create('jia').stage, 'pending')
  t.reject('jia', 'member', {
    userId: 'jia',
    status: 'active',
    roles: ['owner'],
    qualifications: { trained: null },
  })
  t.reject('jia', 'report', {}, 'FORBIDDEN', { admin: true })
  t.reject('jia', 'opsAppoint', appoint('bing'), 'INELIGIBLE')
  t.send('yi', 'member', {
    userId: 'bing',
    status: 'active',
    roles: ['owner'],
    qualifications: { trained: null },
  })
  t.send('jia', 'opsAppoint', appoint('bing'))
  assert.equal(t.view('bing').me.admin, true)
  t.send('bing', 'member', {
    userId: 'jia',
    roles: ['owner'],
    status: 'active',
    qualifications: { trained: null },
  })
  assert.ok(t.view('jia').me.admin)
})
test('活动交接不消除发起人的回避义务，改为无需审批也不能让退回申请跳过独立复核', () => {
  const t = trio()
  const e = t.create('jia')
  t.send('jia', 'opsAppoint', appoint('bing'))
  t.send('yi', 'takeover', {
    previous: 'jia',
    userId: 'bing',
    ownerVersion: 0,
    eventId: e.id,
    reason: '领队换班',
  })
  for (const id of ['jia', 'bing']) t.reject(id, 'review', { eventId: e.id, accept: true })
  const freshReview = () => t.view('yi').events.find((row) => row.id === e.id).reviewVersion
  const initialVersion = freshReview()
  t.send('yi', 'review', {
    eventId: e.id,
    accept: false,
    reason: '补充地点',
    reviewVersion: initialVersion,
  })
  const p = t.policy()
  p.templates[0].mode = 'none'
  t.update(p)
  const event = t.state().events[0]
  t.send('bing', 'resubmit', {
    eventId: e.id,
    ownerVersion: event.lastTakeover.revision,
    reviewVersion: event.reviewVersion,
    title: e.title,
    start: localTime(e.startsAt),
    location: '东门',
  })
  assert.equal(t.state().events[0].stage, 'pending')
  t.reject('jia', 'review', { eventId: e.id, accept: true })
  t.reject('yi', 'review', { eventId: e.id, accept: true, reviewVersion: initialVersion }, 'STALE')
  t.send('yi', 'review', { eventId: e.id, accept: true, reviewVersion: freshReview() })
  assert.equal(t.state().events[0].stage, 'published')
})

test('交回原发起人后，本轮重提人仍回避，缺口、旧表单与实际审批保持一致', () => {
  const t = trio()
  t.send('jia', 'opsAppoint', appoint('bing'))
  const e = t.create('jia')
  const move = (previous, userId, ownerVersion) =>
    t.send('yi', 'takeover', { eventId: e.id, previous, userId, ownerVersion, reason: '志愿者临时换班' })
  const row = (actor) => t.view(actor).events.find((x) => x.id === e.id)
  const initial = { eventId: e.id, reviewVersion: row('bing').reviewVersion, accept: true }
  move('jia', 'bing', 0)
  const revision = row('yi').reviewVersion
  t.reject('yi', 'review', initial, 'STALE')
  t.send('yi', 'review', { eventId: e.id, reviewVersion: revision, accept: false, reason: '核对集合点' })
  t.send('bing', 'resubmit', {
    eventId: e.id,
    ownerVersion: row('bing').ownerVersion,
    reviewVersion: revision,
    title: e.title,
    start: localTime(e.startsAt),
    location: '新集合点',
  })
  move('bing', 'jia', row('bing').ownerVersion)
  const latest = { ...initial, reviewVersion: row('yi').reviewVersion }
  for (const id of ['bing', 'jia']) {
    assert.equal(row(id).can.review, false)
    t.reject(id, 'review', initial)
    t.reject(id, 'review', latest)
  }
  assert.equal(row('yi').submission.by, '丙')
  assert.equal(row('yi').submission.earlier[0].feedback, '核对集合点')
  assert.equal(row('yi').submission.earlier[0].location, e.location)
  t.send('jia', 'opsRevoke', appoint('yi'))
  assert.match(row('jia').approvalReason, /暂无合格复核人/)
  const { impact } = t.send('jia', 'opsPreview', { policy: t.policy() })
  assert.ok(impact.warnings.some((w) => w.includes('现有 1 场')))
  t.send('jia', 'opsAppoint', appoint('yi'))
  t.send('yi', 'review', latest)
  const result = t.state().events[0]
  assert.deepEqual(
    [result.creatorId, result.ownerId, result.submittedBy, result.lastReview.by],
    ['jia', 'jia', 'bing', 'yi'],
  )
  assert.equal(result.returnedSubmissions[0].lastReview.by, 'yi')
  assert.equal(result.stage, 'published')
})
test('不换负责人时，旧的通过、退回、编辑表单仍不能用于下一轮，其他活动变更不影响本场', () => {
  const t = trio()
  const e = t.create('bing')
  const previous = { eventId: e.id, reviewVersion: 0, accept: false, reason: '请补充地点' }
  const edit = {
    eventId: e.id,
    title: e.title,
    start: localTime(e.startsAt),
    location: '乙区',
    reviewVersion: 0,
  }
  const v = t.state().organization.version
  t.send('yi', 'review', previous)
  t.send('bing', 'resubmit', edit)
  const next = t.state().events[0].reviewVersion
  assert.equal(t.state().organization.version, v)
  for (const accept of [false, true]) t.reject('yi', 'review', { ...previous, accept }, 'STALE')
  t.reject('yi', 'review', { eventId: e.id, accept: true }, 'STALE')
  t.send('yi', 'review', { ...previous, reviewVersion: next })
  t.reject('bing', 'resubmit', edit, 'STALE')
  const { reviewVersion, ...withoutVersion } = edit
  assert.equal(reviewVersion, 0)
  t.reject('bing', 'resubmit', withoutVersion, 'STALE')
  t.send('bing', 'resubmit', { ...edit, location: '丙区', reviewVersion: next })
  const current = t.state().events[0]
  t.create('jia')
  t.send('yi', 'review', { eventId: e.id, reviewVersion: current.reviewVersion, accept: true })
  const last = t.state().events.find((x) => x.id === e.id)
  assert.equal(last.stage, 'published')
  assert.deepEqual(
    last.returnedSubmissions.map((r) => r.location),
    [e.location, '乙区'],
  )
})
test('任期截止当刻停权，资质有效至截止毫秒。相同权限的其他岗位不能替代本场岗位', () => {
  const day = 86400000
  for (const term of [true, false]) {
    const t = trio()
    const p = t.policy()
    p.positions.push({
      ...newPosition('host', '带队员', ['owner']),
      termDays: term ? 1 : 0,
      requires: term ? [] : ['trained'],
    })
    p.templates[0].initiator = 'host'
    t.update(p)
    if (!term)
      t.send('yi', 'member', {
        userId: 'bing',
        roles: ['owner'],
        status: 'active',
        qualifications: { trained: NOW + day },
      })
    t.send('yi', 'opsAppoint', appoint('bing', 'host'))
    const offer = t.view('bing').publication[0]
    assert.equal(offer.leadLimit.at, NOW + day)
    assert.equal(offer.leadLimit.term, term)
    const e = t.create('bing', 0, { start: localTime(NOW + 3 * day) })
    const actor = (id) => t.view(id).events.find((r) => r.id === e.id)
    assert.match(actor('bing').leadWarning, /无法覆盖/)
    assert.equal(actor('yi').leadLimit, undefined)
    t.tick(day)
    assert.equal(actor('yi').can.approve, !term)
    if (!term) t.tick(1)
    assert.ok(t.view('bing').me.roles.includes('owner'))
    assert.equal(actor('yi').can.review, true)
    assert.equal(actor('yi').can.approve, false)
    assert.match(actor('yi').approvalBlocked, /负责人/)
    t.reject('yi', 'review', { eventId: e.id, accept: true }, 'OWNER')
    assert.equal(actor('yi').stage, 'pending')
    const fork = team(t.config, copy(t.state()))
    fork.tick(day + 1)
    fork.send('yi', 'review', { eventId: e.id, accept: false, reason: '请安排移交' })
    assert.equal(fork.state().events[0].stage, 'returned')
    if (term) t.send('yi', 'opsAppoint', appoint('bing', 'host'))
    else {
      t.apply('ding', '丁', [], 'jia', { trained: null })
      t.send('yi', 'opsAppoint', appoint('ding', 'host'))
      t.send('yi', 'takeover', {
        eventId: e.id,
        previous: 'bing',
        ownerVersion: 0,
        userId: 'ding',
        reason: '资质到期',
      })
    }
    t.send('yi', 'review', { eventId: e.id, reviewVersion: actor('yi').reviewVersion, accept: true })
    assert.equal(actor('yi').stage, 'published')
  }
})
test('升版沿用组织专用复核岗，团队默认免审时仍取较严要求，改岗或降低审批须逐项核对', () => {
  const t = trio()
  t.apply('ding', '丁')
  const p = t.policy()
  p.positions.push(newPosition('mentor', '带教老师', ['review']))
  p.defaultMode = 'none'
  p.templates[0].reviewer = 'mentor'
  t.update(p)
  t.send('yi', 'opsAppoint', appoint('ding', 'mentor'))
  const first = t.create('bing')
  t.config.templates[0].version++
  t.config.templates[0].publication = { review: true }
  let draft = t.send('jia', 'opsView').organization.policy
  assert.equal(draft.templates[0].reviewer, 'mentor')
  assert.equal(draft.templates[0].mode, 'independent')
  assert.throws(() => t.create('bing'), { code: 'TEMPLATE' })
  const impact = t.send('jia', 'opsPreview', { policy: draft }).impact
  assert.equal(impact.bindings[0].previous.reviewer, 'mentor')
  assert.equal(impact.bindings[0].declared.reviewer, 'admin')
  assert.equal(impact.bindings[0].teamDefault, 'none')
  assert.equal(impact.bindings[0].proposed.reviewer, 'mentor')
  assert.deepEqual(impact.confirmChanges, [])
  t.update(draft)
  const second = t.create('bing')
  assert.equal(second.stage, 'pending')
  assert.equal(t.view('yi').events[0].can.review, false)
  t.reject('yi', 'review', { eventId: second.id, accept: true })
  t.send('ding', 'review', { eventId: second.id, accept: true })
  assert.equal(t.state().events.find((r) => r.id === first.id).stage, 'pending')
  draft = t.policy()
  draft.templates[0].reviewer = 'admin'
  const preview = t.send('jia', 'opsPreview', { policy: draft }).impact
  assert.equal(preview.confirmChanges.length, 1)
  t.reject('jia', 'opsPolicy', { confirmed: true, policy: draft }, 'CONFIRM')
  draft.templates[0].mode = 'none'
  t.reject(
    'jia',
    'opsPolicy',
    { confirmed: true, policy: draft, confirmChanges: preview.confirmChanges },
    'CONFIRM',
  )
  t.update(draft)
  assert.equal(t.create('bing').stage, 'published')
  assert.equal(t.send('jia', 'opsLog').log.entries[0].confirmChanges[0].proposed.mode, 'none')
})
test('团队默认放宽须确认每份继承模板，旧确认不能复用，升版从严预填', () => {
  const t = trio()
  const p = t.policy()
  p.templates[0].mode = 'inherit'
  p.templates[1].mode = 'inherit'
  t.update(p)
  p.defaultMode = 'none'
  const { impact } = t.send('jia', 'opsPreview', { policy: p })
  assert.deepEqual(
    impact.confirmChanges.map((x) => x.scope),
    ['team', 'template', 'template'],
  )
  const ack = { policy: p, confirmed: true, confirmChanges: impact.confirmChanges }
  t.reject('jia', 'opsPolicy', { ...ack, confirmChanges: ack.confirmChanges.slice(0, 2) }, 'CONFIRM')
  t.reject('jia', 'opsPolicy', { ...ack, confirmChanges: true }, 'CONFIRM')
  t.send('jia', 'opsPolicy', ack)
  assert.equal(t.create('bing').stage, 'published')
  t.config.templates[0].version++
  const { policy } = t.send('jia', 'opsView').organization
  assert.equal(policy.templates[0].mode, 'independent')
  t.update(policy)
  assert.equal(t.create('bing').stage, 'pending')
})

test('待审岗位不被规则编辑、外部指定或旧决定替换，续任到期必须重新申请', () => {
  const t = trio()
  const p = t.policy()
  Object.assign(p.positions[2], { route: 'review', termDays: 3 })
  t.update(p)
  const post = appoint('bing', 'publisher')
  const approve = { ...post, accept: true }
  t.send('bing', 'opsApply', post)
  const { id, policyVersion, approver, termDays } = t.state().organization.applications[0]
  assert.equal(id, t.state().organization.version)
  assert.deepEqual([policyVersion, approver, termDays], [2, 'admin', 3])
  for (const change of [
    { approver: 'steward' },
    { termDays: 0 },
    { maximum: 3 },
    { requires: ['trained'] },
    { route: 'claim' },
  ]) {
    const policy = t.policy()
    Object.assign(policy.positions[2], change)
    t.reject('jia', 'opsPreview', { policy }, 'IN_USE')
    t.reject('jia', 'opsPolicy', { confirmed: true, policy }, 'IN_USE')
  }
  const stale = { ...approve, opsVersion: t.state().organization.version }
  t.send('bing', 'opsWithdraw', { ...post, applicationId: id })
  t.send('bing', 'opsApply', post)
  assert.notEqual(t.state().organization.applications[0].id, id)
  t.reject('yi', 'opsDecide', stale, 'STALE')
  t.reject('yi', 'opsDecide', approve, 'STALE')
  t.reject('yi', 'opsDecide', { ...approve, applicationId: id }, 'STALE')
  t.reject('bing', 'opsWithdraw', { ...post, applicationId: id }, 'STALE')
  t.send('yi', 'opsDecide', t.decision(post))
  t.tick(2 * 86400000)
  t.send('bing', 'opsApply', { ...post, renew: true })
  t.tick(86400000)
  const view = t.send('yi', 'opsView').organization
  assert.match(view.applications.rows[0].problem, /任期已满/)
  t.reject('yi', 'opsDecide', t.decision(post), 'STAGE')
  t.reject(
    'yi',
    'member',
    { userId: 'bing', roles: ['owner', 'publisher'], status: 'active', qualifications: {} },
    'IN_USE',
  )
  t.send('yi', 'opsDecide', t.decision(post, false))
  t.reject(
    'yi',
    'member',
    { userId: 'bing', roles: ['owner', 'publisher'], status: 'active', qualifications: {} },
    'STAGE',
  )
  t.send('bing', 'opsApply', post)
  t.send('yi', 'opsDecide', t.decision(post))
  assert.ok(t.view('bing').me.roles.includes('publisher'))
})
test('运营任务随连续续任保留，撤职后重任须重派，已提交的成果按原岗位名称独立核定', () => {
  const t = trio()
  const p = t.policy()
  p.positions.push({ ...newPosition('group', '活动联络员'), termDays: 3 })
  t.update(p)
  const post = appoint('bing', 'group')
  t.send('yi', 'opsAppoint', post)
  t.send('jia', 'opsAssign', { ...post, title: '筹备值班' })
  const first = t.state().organization.tasks[0]
  const task = { taskId: first.id, confirmed: true }
  const submit = { ...task, outcome: '已核对排班', minutes: 90 }
  const row = () => t.send('jia', 'opsView').organization.tasks.rows[0]
  t.tick(2 * 86400000)
  t.send('yi', 'opsRenew', post)
  assert.equal(row().unavailable, false)
  t.send('bing', 'opsStartTask', task)
  t.send('yi', 'opsRevoke', post)
  t.send('yi', 'opsAppoint', post)
  assert.equal(row().unavailable, true)
  t.reject('bing', 'opsSubmit', submit)
  t.send('jia', 'opsReassign', { ...task, userId: 'bing' })
  assert.notEqual(row().appointmentId, first.appointmentId)
  assert.equal(row().unavailable, false)
  t.send('bing', 'opsStartTask', task)
  t.send('bing', 'opsSubmit', submit)
  const changed = t.policy()
  changed.positions.at(-1).name = '新的岗位名'
  t.update(changed)
  t.send('yi', 'opsRevoke', post)
  assert.equal(row().positionName, '活动联络员')
  assert.equal(row().unavailable, true)
  t.send('jia', 'opsVerify', { ...task, accept: true })
  const credit = t.state().records[0]
  assert.equal(credit.template, '组织运营 · 活动联络员')
  assert.equal(credit.approvedBy, 'jia')
  assert.equal(credit.minutes, 90)
  assert.equal(t.view('bing').totalMinutes, 90)
})
test('成员资格失效暂停新增，已预约家庭仍能查看与取消，现有岗位和审批均保留', () => {
  const t = trio()
  const p = t.policy()
  p.positions[1].requires = ['trained']
  t.send('yi', 'member', {
    userId: 'bing',
    roles: ['owner'],
    status: 'active',
    qualifications: { trained: NOW + 3600000 },
  })
  t.update(p)
  t.apply('ding', '丁', ['publisher'], 'yi', { trained: null })
  const e = t.create('bing', 0, { overrides: { minimum: 1 } })
  const act = (id, type, extra = {}) => t.send(id, type, { eventId: e.id, ...extra })
  const read = (id, token) =>
    t.send(id, 'view', token ? { token } : {}).view.events.find((r) => r.id === e.id)
  act('yi', 'review', { accept: true })
  act('ding', 'enroll')
  act('bing', 'confirm')
  act('ding', 'confirm')
  const token = read('ding').shareToken
  const booking = { eventId: e.id, token, adults: 1, children: 1, name: '测试家庭' }
  t.send('guest', 'book', booking)
  t.tick(3600001)
  assert.equal(read('ding').status.paused, true)
  assert.equal(read('yi').can.needsOwner, true)
  assert.equal(read('ding').shareToken, undefined)
  assert.equal(read('guest', token).myBooking.name, booking.name)
  t.reject('other', 'book', booking, 'CLOSED')
  t.reject('yi', 'enroll', { eventId: e.id }, 'CLOSED')
  act('guest', 'release', { token, bookingId: read('guest', token).myBooking.id })
  assert.equal(read('guest', token).myBooking, null)
  t.send('yi', 'member', {
    userId: 'bing',
    roles: ['owner'],
    status: 'active',
    qualifications: { trained: null },
  })
  assert.equal(read('ding').status.opening, 'open')
  assert.equal(read('ding').myParticipation.status, 'confirmed')
  assert.equal(t.state().events[0].lastReview.by, 'yi')
})

test('旧版重提没有提交人时按已知交接链回避，未携带版本的复核页必须刷新', () => {
  const t = trio()
  t.send('jia', 'opsAppoint', appoint('bing'))
  const e = t.create('jia')
  const state = copy(t.state())
  const old = state.events[0]
  delete old.reviewVersion
  delete old.submittedBy
  delete old.submittedAt
  old.lastReview = { by: 'yi', accepted: false, at: NOW }
  old.lastTakeover = {
    from: 'ding',
    to: 'jia',
    by: 'yi',
    at: NOW,
    revision: state.revision,
    kind: 'emergency',
    reason: '历史记录',
  }
  old.handoffs = [{ from: 'jia', to: 'bing' }, { from: 'bing', to: 'ding' }, old.lastTakeover]
  state.audit = []
  const legacy = team(t.config, state)
  const cmd = { eventId: e.id, accept: true }
  legacy.reject('bing', 'review', cmd)
  legacy.reject('yi', 'review', cmd, 'STALE')
  const row = legacy.view('yi').events[0]
  assert.equal(row.can.review, true)
  assert.match(row.submission.by, /未记录/)
  assert.equal(row.submission.decision, '')
  legacy.send('yi', 'review', { ...cmd, reviewVersion: row.reviewVersion })
  assert.deepEqual(legacy.state().events[0].legacyReview, old.lastReview)
})

test('解除旧任期仅中止关联续任，不能同时清掉同岗位的新申请', () => {
  const t = trio()
  const p = t.policy()
  Object.assign(p.positions[2], { route: 'review', termDays: 3 })
  t.update(p)
  const post = appoint('bing', 'publisher')
  t.send('bing', 'opsApply', post)
  t.send('yi', 'opsDecide', t.decision(post))
  t.tick(3 * 86400000)
  t.send('bing', 'opsApply', post)
  const latest = t.decision(post)
  t.send('yi', 'opsRevoke', post)
  assert.deepEqual(t.decision(post), latest)
  t.send('yi', 'opsDecide', latest)
  t.tick(2 * 86400000)
  t.send('bing', 'opsApply', { ...post, renew: true })
  const renewal = t.decision(post)
  t.send('yi', 'opsRevoke', post)
  assert.equal(t.state().organization.applications.length, 0)
  const change = t.send('jia', 'opsLog').log.entries[0]
  assert.equal(change.before.application.id, renewal.applicationId)
  assert.deepEqual(change.after.endedApplication, { id: renewal.applicationId, reason: 'revoked' })
})
test('交接管理权保留接任人的连续业务任职和执行中的任务，原管理人的任务须交班', () => {
  const t = trio()
  const assign = (id) => t.send('jia', 'opsAssign', { ...appoint(id), title: '整理值班记录' })
  assign('yi')
  assign('jia')
  const [first, second] = t.state().organization.tasks
  t.send('yi', 'opsStartTask', { confirmed: true, taskId: first.id })
  t.send('jia', 'opsOffer', { confirmed: true, userId: 'yi' })
  t.send('yi', 'opsAccept', { confirmed: true, offerId: t.state().organization.offer.id })
  const rows = t.send('yi', 'opsView').organization.tasks.rows
  assert.equal(rows.find((r) => r.id === first.id).unavailable, false)
  assert.equal(rows.find((r) => r.id === second.id).unavailable, true)
  t.reject('jia', 'opsStartTask', { confirmed: true, taskId: second.id })
  t.send('yi', 'opsSubmit', { confirmed: true, taskId: first.id, minutes: 20, outcome: '已存档' })
  t.reject('yi', 'opsVerify', { confirmed: true, taskId: first.id, accept: true })
})

test('培训确认和成员档案共用组织版本，不能用旧表单覆盖刚核验的资质', () => {
  const t = trio()
  const e = t.create('jia', 3)
  const eventId = e.id,
    userId = 'bing'
  t.send('yi', 'review', { eventId, accept: true })
  t.send(userId, 'enroll', { eventId })
  t.send('jia', 'decide', { eventId, userId, accept: true })
  t.send('jia', 'start', { eventId })
  t.send(userId, 'checkin', { eventId, code: '123456' })
  t.send('jia', 'begin', { eventId })
  const version = t.view('jia').opsVersion
  const expires = NOW + 86400000
  t.send('yi', 'member', {
    userId,
    status: 'active',
    roles: ['owner'],
    qualifications: { trained: expires },
  })
  for (const opsVersion of [version, undefined])
    t.reject('jia', 'grant', { eventId, userId, opsVersion }, 'STALE')
  assert.equal(t.view(userId).me.qualifications.trained, expires)
  t.send('jia', 'grant', { eventId, userId })
  const log = t.send('jia', 'opsLog').log.entries[0]
  assert.equal(log.type, 'grant')
  assert.equal(log.before.trained, expires)
  assert.equal(log.after.eventId, eventId)
  assert.equal(log.after.qualifications.trained, null)
  assert.equal(t.view(userId).totalMinutes, 0)
})

test('只编辑岗位保留资质原到期时刻，规则预览提示受影响的在办场次', () => {
  const { qualificationDeadline } = require('../client/submission')
  const expiry = NOW + 1234
  const date = localTime(expiry).slice(0, 10)
  assert.equal(qualificationDeadline(expiry, date), expiry)
  assert.equal(qualificationDeadline(null, date), Date.parse(date + 'T23:59:59.999+08:00'))
  assert.equal(qualificationDeadline(expiry, ''), null)
  const t = trio()
  const e = t.create('bing')
  const rules = t.policy()
  rules.positions.find((p) => p.id === 'owner').requires = ['trained']
  const { impact } = t.send('jia', 'opsPreview', { policy: rules })
  assert.ok(impact.warnings.some((w) => w.includes('1 场活动的负责人')))
  assert.equal(t.state().events[0].id, e.id)
  assert.ok(t.view('yi').events[0].can.approve)
  t.update(rules)
  assert.equal(t.view('yi').events[0].can.approve, false)
  assert.equal(t.view('yi').events[0].can.review, true)
})
