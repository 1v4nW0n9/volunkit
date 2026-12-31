const { test } = require('node:test')
const assert = require('node:assert/strict')
const { cloud, appId, who, config } = require('./cloud-simulator')
const { NOW } = require('./fixture')
const { copy, localTime } = require('../core/validate')
const { inspectBackup } = require('../tools/check-backup')
const { sample } = require('./transfer-sample')

const options = () => ({ bootstrap: who('jia'), adminIds: [] })
const data = (c) => c.docs().get('deployment').state
const org = (c) => data(c).organization
const version = (c) => org(c)?.version || 0
const secure = (c, fields = {}) => ({ confirmed: true, opsVersion: version(c), ...fields })
const appoint = (id) => ({ userId: who(id), position: 'admin' })
const begin = async (c) => {
  await c.ok('jia', 'opsInitialize', { confirmed: true, opsVersion: 0 })
  await c.ok('jia', 'opsRegister', secure(c, { name: '甲', roles: ['owner'] }))
}
const join = async (c, id, name, actor, roles = []) => {
  await c.ok(id, 'apply', { name })
  await c.ok(actor, 'member', {
    userId: who(id),
    roles,
    status: 'active',
    qualifications: {},
    opsVersion: version(c),
  })
}
async function ready() {
  const c = cloud([], options())
  await begin(c)
  await join(c, 'yi', '乙', 'jia')
  await c.ok('jia', 'opsAppoint', secure(c, appoint('yi')))
  await join(c, 'bing', '丙', 'yi', ['owner'])
  return c
}
const eventFields = (c) => ({
  templateId: 'family_tour',
  templateVersion: 1,
  opsVersion: version(c),
  location: '虚构社区',
  title: '亲子导赏',
  start: localTime(NOW + 86400000),
})
test('云端首次指定、撤权、旧审批页和重启后均按存储的任职判断', async () => {
  const c = cloud([], options())
  assert.equal((await c.ok('yi', 'view')).view.me.admin, false)
  assert.equal(
    (await c.send('yi', 'opsInitialize', { confirmed: true, opsVersion: 0 })).code,
    'FORBIDDEN',
  )
  assert.equal(c.docs().size, 0)
  await begin(c)
  await join(c, 'yi', '乙', 'jia')
  const grant = secure(c, { ...appoint('yi'), requestId: 'manager-yi' })
  c.fail('operations_log_4')
  assert.equal((await c.send('jia', 'opsAppoint', grant)).code, 'STORAGE')
  assert.equal((await c.ok('yi', 'view')).view.me.admin, false)
  c.fail('')
  await c.ok('jia', 'opsAppoint', grant)
  assert.equal((await c.ok('jia', 'opsAppoint', grant)).replayed, true)
  assert.equal((await c.send('yi', 'opsLog')).code, 'FORBIDDEN')
  await join(c, 'bing', '丙', 'yi', ['owner'])
  const { eventId } = await c.ok('bing', 'create', eventFields(c))
  const old = { eventId, accept: true, opsVersion: version(c), requestId: 'review-yi' }
  const original = copy(data(c).events[0])
  await c.ok('jia', 'opsRevoke', secure(c, appoint('yi')))
  assert.equal((await c.send('yi', 'review', old)).code, 'FORBIDDEN')
  assert.deepEqual(data(c).events[0], original)
  assert.equal(data(c).operationsLog, undefined)
  assert.equal((await c.send('yi', 'report')).code, 'FORBIDDEN')
  const rebooted = cloud(c.docs(), { adminIds: [who('yi')], bootstrap: who('yi'), managed: true })
  assert.equal((await rebooted.ok('yi', 'view')).view.me.admin, false)
  assert.equal(
    (
      await rebooted.send('yi', 'opsInitialize', {
        confirmed: true,
        opsVersion: version(c),
        requestId: 'cannot-reinit',
      })
    ).ok,
    false,
  )
  assert.equal((await rebooted.send('yi', 'review', old)).code, 'FORBIDDEN')
  await c.ok('jia', 'opsAppoint', secure(c, appoint('yi')))
  assert.equal((await c.send('yi', 'review', old)).code, 'STALE')
  await c.ok('yi', 'review', { ...old, opsVersion: version(c) })
  await c.ok('jia', 'opsRevoke', secure(c, appoint('yi')))
  assert.equal((await c.send('yi', 'review', old)).code, 'FORBIDDEN')
  const rows = (await c.ok('jia', 'opsLog')).log.entries
  assert.equal(rows[0].type, 'opsRevoke')
  assert.equal(rows[0].actor, who('jia'))
  assert.equal(rows[0].target, who('yi'))
  assert.ok(!JSON.stringify(await c.ok('bing', 'opsView')).includes('operationsLog'))
  assert.ok((await inspectBackup(c.docs())).ok)
  const missing = new Map(c.docs())
  missing.delete('operations_log_1')
  await assert.rejects(inspectBackup(missing))
  c.tick(26)
  await c.ok('jia', 'maintain')
  assert.equal(data(c).audit.length, 1)
  assert.deepEqual((await c.ok('jia', 'opsLog')).log.entries, rows)
})
test('并发接收、取消和过期移交只保留一个超级管理员，原业务管理员可在撤权后接任', async () => {
  const c = await ready()
  await c.ok('jia', 'opsRevoke', secure(c, appoint('yi')))
  const propose = async () => {
    await c.ok('jia', 'opsOffer', secure(c, { userId: who('yi') }))
    return secure(c, { offerId: org(c).offer.id })
  }
  const pending = await propose()
  assert.equal((await c.send('bing', 'opsAccept', pending)).code, 'FORBIDDEN')
  assert.equal((await c.ok('yi', 'view')).view.me.admin, false)
  await c.ok('jia', 'opsCancel', pending)
  const again = await propose()
  assert.equal((await c.send('yi', 'opsAccept', { ...again, offerId: pending.offerId })).code, 'STALE')
  c.tick(25)
  assert.equal((await c.send('yi', 'opsAccept', again)).code, 'STALE')
  const v = await propose()
  const outcomes = await Promise.all([c.send('yi', 'opsAccept', v), c.send('jia', 'opsCancel', v)])
  assert.equal(outcomes.filter((x) => x.ok).length, 1)
  assert.ok(c.retries() > 0)
  if (org(c).steward === who('jia')) await c.ok('yi', 'opsAccept', await propose())
  const me = async (id) => (await c.ok(id, 'view')).view.me
  assert.equal((await me('jia')).admin, false)
  assert.deepEqual((await me('jia')).roles, ['owner'])
  assert.ok((await me('yi')).superAdmin)
  assert.deepEqual((await me('yi')).roles, [])
  assert.equal((await c.send('yi', 'opsRevoke', secure(c, appoint('yi')))).code, 'FORBIDDEN')
  assert.equal((await c.send('jia', 'opsLog')).code, 'FORBIDDEN')
  assert.equal((await c.ok('yi', 'opsLog')).log.entries[0].type, 'opsAccept')
})
test('迁移保留无档案的业务管理员，拒绝来路不明的恢复和缺少组织状态的回滚', async () => {
  const c = cloud([], { bootstrap: who('jia') })
  await c.enroll('bing', '丙')
  await c.ok('jia', 'opsInitialize', { opsVersion: 0, confirmed: true })
  assert.equal((await c.ok('admin', 'view')).view.me.admin, true)
  assert.equal((await c.ok('secondAdmin', 'view')).view.me.superAdmin, false)
  assert.equal(org(c).founderPending, false)
  await c.ok('jia', 'opsRevoke', secure(c, appoint('admin')))
  const recovery = {
    appId,
    teamKey: config.team.key,
    from: who('jia'),
    to: who('bing'),
    basis: '内部登记 R-1',
    version: version(c),
    expires: NOW + 600000,
  }
  const cmd = secure(c, { requestId: 'ops-recovery-1' })
  assert.equal((await c.send('bing', 'opsRecover', { ...cmd, recovery })).code, 'INVALID')
  assert.equal((await c.send('bing', 'opsRecover', cmd)).code, 'FORBIDDEN')
  for (const change of [{ expires: NOW - 10 }, { appId: 'other' }, { version: 0 }, { to: who('jia') }]) {
    const attempt = cloud(c.docs(), { recovery: { ...recovery, ...change } })
    assert.equal((await attempt.send('bing', 'opsRecover', cmd)).code, 'FORBIDDEN')
  }
  const restored = cloud(c.docs(), { recovery, managed: true })
  await restored.ok('bing', 'opsRecover', cmd)
  assert.equal(org(restored).steward, who('bing'))
  assert.equal((await restored.ok('jia', 'view')).view.me.admin, false)
  assert.equal((await restored.ok('admin', 'view')).view.me.admin, false)
  assert.equal((await restored.ok('bing', 'opsLog')).log.entries[0].after.basis, '内部登记 R-1')
  assert.equal(
    (await restored.send('bing', 'opsRecover', secure(restored, { requestId: 'no-recovery-again' })))
      .code,
    'FORBIDDEN',
  )
  assert.equal((await cloud([], { managed: true }).send('admin', 'view')).code, 'DEPLOYMENT')
  delete data(restored).organization
  assert.equal((await restored.send('admin', 'view')).code, 'DEPLOYMENT')
})
test('撤权同时使临时文件、档案和协作授权失效，恢复管理员也不可复用旧预览凭据', async () => {
  const c = await ready()
  const { ticket } = await c.ok('yi', 'workspacePreview', { project: sample(), stage: true })
  await c.ok('jia', 'opsRevoke', secure(c, appoint('yi')))
  for (const [type, fields] of [
    ['workspaceView', {}],
    ['workspaceInstall', { ticket }],
    ['archiveList', { archived: false }],
    ['fileUpload', { upload: { id: 'test-upload', count: 1 }, index: 0, content: '{}' }],
  ])
    assert.equal((await c.send('yi', type, fields)).code, 'FORBIDDEN')
  await c.ok('jia', 'opsAppoint', secure(c, appoint('yi')))
  assert.equal((await c.send('yi', 'workspaceInstall', { ticket })).code, 'FILE')
})
test('云端并发核定只记一次工时，备份交叉校验管理移交、规则和核定记录', async () => {
  const c = await ready()
  const policy = copy(org(c).policy)
  policy.templates[0].mode = 'none'
  await c.ok('jia', 'opsPolicy', secure(c, { policy }))
  await c.ok(
    'jia',
    'opsAssign',
    secure(c, { position: 'owner', title: '值班交接', userId: who('bing') }),
  )
  const taskId = org(c).tasks[0].id
  await c.ok('bing', 'opsStartTask', secure(c, { taskId }))
  await c.ok('bing', 'opsSubmit', secure(c, { taskId, outcome: '交接完成', minutes: 60 }))
  const verify = secure(c, { taskId, accept: true })
  const results = await Promise.all(['jia', 'yi'].map((id) => c.send(id, 'opsVerify', verify)))
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.ok(results.some((r) => r.code === 'STALE'))
  await c.ok('jia', 'opsOffer', secure(c, { userId: who('yi') }))
  await c.ok('yi', 'opsAccept', secure(c, { offerId: org(c).offer.id }))
  const summary = await inspectBackup(c.docs())
  assert.equal(summary.credits, 1)
  assert.equal(summary.minutes, 60)
  assert.equal(summary.operationsVersion, version(c))
  assert.equal(summary.policyVersion, 2)
  for (const change of [
    (s) => {
      s.organization.steward = who('bing')
    },
    (s) => {
      s.organization.policy.templates[0].mode = 'independent'
    },
    (s) => {
      s.records[0].minutes = 70
    },
    (s) => {
      s.records = []
    },
    (s) => {
      s.organization.appointments.push(s.organization.appointments[0])
    },
    (s, docs) => {
      docs.get('operations_log_' + s.organization.sequence).entry.actor = who('bing')
    },
  ]) {
    const snapshot = structuredClone(c.docs())
    change(snapshot.get('deployment').state, snapshot)
    await assert.rejects(inspectBackup(snapshot), { code: 'BACKUP' })
  }
  org(c).appointments = org(c).appointments.filter((a) => a.source !== 'steward')
  assert.equal((await c.send('yi', 'view')).code, 'DEPLOYMENT')
  assert.equal((await c.send('jia', 'opsLog')).code, 'DEPLOYMENT')
})
test('大名单导出途中非管理员领队的资格失效，也会收回已分配的后续文件段', async () => {
  const c = await ready()
  await c.ok('yi', 'member', {
    userId: who('bing'),
    status: 'active',
    roles: ['owner'],
    qualifications: { trained: NOW + 30000 },
    opsVersion: version(c),
  })
  const policy = copy(org(c).policy)
  policy.positions[1].requires = ['trained']
  policy.templates[0].mode = 'none'
  await c.ok('jia', 'opsPolicy', secure(c, { policy }))
  const { eventId } = await c.ok('bing', 'create', eventFields(c))
  const state = data(c)
  for (let i = 0; i < 420; i++) {
    const userId = who('demo-member-' + i)
    state.members.push({
      id: userId,
      name: '虚构成员 ' + i,
      status: 'active',
      roles: [],
      qualifications: { trained: null },
    })
    state.events[0].shift.participants.push({
      userId,
      status: 'confirmed',
      id: 'p' + i,
      at: NOW,
      checkedAt: null,
      outcome: null,
    })
  }
  const response = await c.ok('bing', 'projectExport', { eventId, parts: true })
  assert.ok(response.download.count > 1)
  const part = { ticket: response.download, index: 1 }
  await c.ok('bing', 'fileDownload', part)
  c.tick(1 / 60)
  assert.equal((await c.send('bing', 'fileDownload', part)).code, 'FILE')
  assert.equal((await c.send('bing', 'projectExport', { eventId, parts: true })).code, 'FORBIDDEN')
})
test('管理员的旧任职指令和任务确认在权限撤销后不可重放', async () => {
  const c = await ready()
  const assignment = secure(c, {
    position: 'owner',
    title: '核实项目工作',
    userId: who('bing'),
    requestId: 'delegated-task-1',
  })
  await c.ok('yi', 'opsAssign', assignment)
  const position = secure(c, {
    position: 'publisher',
    userId: who('bing'),
    requestId: 'delegated-post-1',
  })
  await c.ok('yi', 'opsAppoint', position)
  await c.ok('jia', 'opsRevoke', secure(c, appoint('yi')))
  assert.equal((await c.send('yi', 'opsAssign', assignment)).code, 'FORBIDDEN')
  assert.equal((await c.send('yi', 'opsAppoint', position)).code, 'FORBIDDEN')
})
