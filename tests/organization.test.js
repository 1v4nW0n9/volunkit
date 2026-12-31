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
      ['opsPreview', 'create', 'review', 'member', 'takeover', 'reviewHandoff'].includes(type)
        ? { opsVersion: state.organization?.version || 0 }
        : {}),
      ...fields,
    }
    const response = request(state, { ...ctx(actor), ...extra }, cmd)
    state = response.state
    return response.reply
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
    reject,
    create,
    apply,
    config,
    view: (id) => send(id, 'view').view,
    policy: () => copy(state.organization.policy),
    update: (policy) => send('jia', 'opsPolicy', { policy, confirmed: true }),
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
  t.reject('yi', 'opsDecide', { ...admin, accept: true })
  t.send('jia', 'opsDecide', { ...admin, accept: true })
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
  t.reject('yi', 'opsDecide', { ...applicant, accept: true })
  t.send('ding', 'opsDecide', { ...applicant, accept: true })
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
  assert.equal(org.policy.templates[0].mode, 'inherit')
  org.policy.templates[0].mode = 'none'
  t.update(org.policy)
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
  t.send('yi', 'opsDecide', { ...sender, accept: true })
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
  t.reject('yi', 'opsDecide', { ...sender, accept: true }, 'INELIGIBLE')
  t.send('yi', 'member', {
    userId: 'bing',
    status: 'active',
    roles: ['publisher'],
    qualifications: { trained: null },
  })
  t.send('yi', 'opsDecide', { ...sender, accept: true })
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
  t.send('yi', 'opsDecide', { ...appoint('jia', 'owner'), accept: true })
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
  t.send('yi', 'review', { eventId: e.id, accept: false, reason: '补充地点' })
  const p = t.policy()
  p.templates[0].mode = 'none'
  t.update(p)
  const event = t.state().events[0]
  t.send('bing', 'resubmit', {
    eventId: e.id,
    ownerVersion: event.lastTakeover.revision,
    title: e.title,
    start: localTime(e.startsAt),
    location: '东门',
  })
  assert.equal(t.state().events[0].stage, 'pending')
  t.reject('jia', 'review', { eventId: e.id, accept: true })
  t.send('yi', 'review', { eventId: e.id, accept: true })
  assert.equal(t.state().events[0].stage, 'published')
})
