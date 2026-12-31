const { test } = require('node:test')
const assert = require('node:assert/strict')
const { defaults, table, enabled } = require('../core/work/plan')
const { create, change } = require('../core/work/project')
const { inspect } = require('../core/work/inspect')
const { restore, migrate, LEGACY } = require('../core/work/portable')
const { suggest, ledger } = require('../core/work/shifts')
const { scopedView, scopedChange } = require('../core/work/access')
const { request } = require('../core/request')
const { demoContext } = require('../demo/local')
const { example } = require('../demo/projects')
const scenes = require('../examples/projects.json')
const team = require('../examples/team.json')
const { NOW, fixture } = require('./fixture')
const { copy, localTime } = require('../core/validate')
const ctx = { now: NOW, actor: '窗口甲', pick: () => 0, code: () => 'auto-001' }
const identity = {
  id: 'project_trial',
  title: '志愿服务',
  team: team.brand.team,
  teamKey: team.key,
  color: team.theme.primary,
}
const project = (form = 'family', overrides = {}) =>
  create({ ...identity, name: '第一批', plan: { ...defaults(form), ...overrides } }, ctx)
const run = (p, type, fields = {}, by = ctx) => change(p, { type, batchId: 1, ...fields }, by)
const add = (p, values, kind = 'demands') => run(p, 'add', { values, kind, source: 'desk' })
const batch = (p) => p.batches[0]
const view = (p) => inspect(batch(p))
const household = (code, reference = code) => ({
  code,
  reference,
  adults: '1',
  children: '2',
  area: '一组',
})
const sample = (n = 0) => example(scenes[n], team, identity.id, ctx)
const throws = (fn, code) => assert.throws(fn, (e) => e.code === code)

test('all scenes use one portable project format and optional modules stay optional', () => {
  for (const [i, scene] of scenes.entries()) {
    const p = sample(i),
      b = batch(p)
    assert.deepEqual(restore(JSON.parse(JSON.stringify(p))), p)
    assert.equal('quantity' in table(b.plan, 'demands').fields, scene.plan.form === 'materials')
    assert.equal(enabled(b.plan).includes('hours'), scene.plan.hours !== false)
    const next = run(p, 'batch', {
      name: '下一场',
      plan: { ...defaults('individual'), hours: false, shifts: false },
    })
    assert.deepEqual(next.batches[0], b)
    assert.deepEqual(enabled(next.batches[1].plan), ['demands'])
    throws(() => run(next, 'add', { batchId: 2, kind: 'hours', source: 'desk', values: {} }), 'INVALID')
  }
})
test('raw import, exceptions, accountable corrections, and reversible exclusions share a path', () => {
  let p = sample(2)
  const report = view(p)
  assert.deepEqual(
    [report.ready.length, report.units, report.issues.length, report.done, report.open],
    [8, 11, 4, 1, 1],
  )
  assert.deepEqual(
    report.resources.map((r) => r.units),
    [5, 4, 2],
  )
  assert.deepEqual(
    report.areas.map((a) => [a.name, a.units]),
    [
      ['1号楼', 4],
      ['2号楼', 3],
      ['3号楼', 3],
      ['商务楼', 1],
    ],
  )
  assert.equal(report.issues[0].line, 10)
  assert.match(report.issues[0].errors.join(''), /楼栋/)
  assert.equal(report.issues[0].area, '')
  const row = report.issues[0]
  p = run(p, 'edit', { kind: 'demands', id: row.id, values: { ...row.values, area: '商务楼' } })
  assert.equal(batch(p).demands[8].original.area, '商务楼7层')
  p = run(p, 'exclude', { kind: 'demands', id: 10, reason: '已确认重复' })
  assert.deepEqual([view(p).ready.length, view(p).issues.length, view(p).units], [10, 1, 13])
  p = run(p, 'restore', { kind: 'demands', id: 10 })
  assert.equal(view(p).issues.length, 3)
  assert.equal(restore(copy(p)).audit.length, 4)
  assert.equal(view(p).ready.find((r) => r.id === 4).parties.confirmer, '邻里丙')
})
test('500 registrations with ten bad rows leave 490 actionable, and no accepted row is lost on failure', () => {
  const rows = Array.from({ length: 500 }, (_, i) => ({
    line: i + 2,
    values: household(String(i), i % 50 === 0 ? '' : 'P' + i),
  }))
  const p = run(project(), 'import', { kind: 'demands', rows })
  assert.deepEqual([view(p).ready.length, view(p).issues.length], [490, 10])
  const active = run(p, 'progress', { id: 2, stage: 'done', confirmedBy: '陪同甲' })
  throws(() => add(active, household('１')), 'IN_PROGRESS')
  throws(() => run(active, 'edit', { kind: 'demands', id: 2, values: household('new') }), 'CORRECTION')
  throws(() => run(active, 'progress', { id: 2, stage: 'pending' }), 'CORRECTION')
  assert.equal(view(active).done, 1)
  assert.equal(view(p).done, 0)
})
test('family, per-account, area and supply limits charge atomically, no overselling or ghost totals', () => {
  let p = add(project('family', { limit: 5, children: 2 }), household('H1'))
  p = add(p, household('H2'))
  p = add(p, { ...household('H3'), children: '1' })
  assert.equal(view(p).waiting.length, 2)
  assert.equal(view(p).units, 3)
  p = run(p, 'exclude', { kind: 'demands', id: 1, reason: '取消' })
  assert.equal(view(p).ready[0].values.code, 'H2')
  let q = project('materials', {
    areas: [{ name: '1栋', limit: 3 }],
    perAccount: 2,
    resources: [
      { name: '书包', limit: 2 },
      { name: '文具', limit: 2 },
    ],
  })
  const v = { code: 'A', reference: '1单元201室', area: '1栋', resource: '书包', quantity: '2' }
  q = add(q, v)
  q = add(q, { ...v, code: 'B', area: '1号楼', reference: '1-201', quantity: '1', resource: '文具' })
  q = add(q, { ...v, code: 'C', reference: '202', quantity: '1', resource: '文具' })
  q = add(q, { ...v, code: 'D', area: '2号楼' })
  assert.deepEqual([view(q).units, view(q).waiting.length, view(q).issues.length], [3, 1, 1])
})
test('scheduled public intake trusts server time, separates roles and supports frozen lottery and priority', () => {
  const who = { projectId: identity.id, batchId: 1, role: 'intake', actor: '登记入口' }
  const fields = {
    from: localTime(NOW),
    until: localTime(NOW + 60000),
    limit: 3,
    roster: ['家乙'],
    strategy: 'priority',
  }
  const p = project('family', fields)
  const submit = {
    type: 'submit',
    values: {
      reference: '家甲',
      adults: '1',
      children: '2',
      requester: '代订甲',
      notify: '亲友甲',
      confirmer: '陪同乙',
    },
  }
  const send = (now) => scopedChange(p, who, submit, { ...ctx, now })
  throws(() => send(NOW - 1), 'WINDOW')
  throws(() => send(NOW + 60000), 'WINDOW')
  const a = send(NOW).project,
    b = add(a, household('B', '家乙'))
  assert.equal(view(b).waiting.length, 2)
  assert.equal(view(b).lines[0].parties.confirmer, '陪同乙')
  assert.doesNotMatch(JSON.stringify(scopedView(b, who, NOW)), /家乙|家甲|代订|亲友甲/)
  throws(() => run(b, 'allocate'), 'WINDOW')
  const after = { ...ctx, now: NOW + 60000 }
  const priority = run(b, 'allocate', {}, after)
  assert.equal(view(priority).ready[0].id, 2)
  let lottery = project('family', { ...fields, roster: [], strategy: 'lottery' })
  for (const id of ['A', 'B', 'C']) lottery = add(lottery, household(id))
  lottery = run(lottery, 'allocate', {}, after)
  assert.equal(view(lottery).ready[0].id, 2)
  assert.deepEqual(batch(lottery).draws, [0, 0])
  const forged = copy(lottery)
  batch(forged).draws[0] = 1
  throws(() => restore(forged), 'ORDER')
  delete batch(forged).draws
  assert.deepEqual(batch(restore(forged)).order, batch(lottery).order)
  assert.deepEqual(restore(copy(lottery)), lottery)
  throws(() => run(lottery, 'allocate', {}, after), 'ORDER')
  throws(() => add(lottery, household('D')), 'CLOSED')
  throws(() => run(p, 'add', { kind: 'demands', source: 'phone', values: {} }), 'CONSENT')
})

test('scheduling uses availability, qualification and overlap, and only approved attendance counts', () => {
  let p = project('individual')
  for (const [code, skills, from] of [
    ['甲', '急救', ''],
    ['乙', '', ''],
    ['丙', '急救', '2027-04-06 13:00'],
  ]) {
    p = add(p, { code, name: code + '号', skills, from }, 'volunteers')
  }
  const shift = {
    role: '保障',
    area: '一组',
    requires: '急救',
    start: localTime(NOW),
    minutes: 120,
    minimum: 1,
    maximum: 2,
  }
  p = run(p, 'addShift', { shift })
  p = run(p, 'addShift', { shift: { ...shift, start: localTime(NOW + 3600000) } })
  assert.deepEqual(suggest(batch(p)).additions, [{ person: 1, shift: 1 }])
  p = run(p, 'schedule')
  const target = { shiftId: 1, person: 1, minutes: 105 }
  throws(() => run(p, 'assignShift', { shiftId: 2, person: 1 }), 'SHIFT')
  throws(() => run(p, 'approve', target), 'ATTENDANCE')
  p = run(p, 'checkin', { person: 1, shiftId: 1 })
  assert.equal(ledger(batch(p)).minutes, 0)
  for (const actor of ['甲号', '甲', ' 甲号 '])
    throws(() => run(p, 'approve', target, { ...ctx, actor }), 'FORBIDDEN')
  p = run(p, 'approve', target)
  throws(() => run(p, 'approve', target), 'DUPLICATE')
  const record = {
    code: 'OLD',
    member: '甲',
    checkin: localTime(NOW - 86400000),
    minutes: '15',
    reviewer: '乙',
  }
  p = add(p, record, 'hours')
  p = add(p, { ...record, code: '未审核', member: '戊', minutes: '' }, 'hours')
  p = add(p, { ...record, code: 'S1-1', member: '丙' }, 'hours')
  p = add(p, { ...record, code: '误录', checkin: localTime(NOW) }, 'hours')
  p = add(p, { ...record, code: '双录', member: '丁' }, 'hours')
  p = add(p, { ...record, code: '双录2', member: '丁' }, 'hours')
  assert.deepEqual(ledger(batch(p)).persons, [{ name: '甲', count: 2, minutes: 120 }])
  assert.equal(inspect(batch(p), 'hours').issues.length, 5)
  assert.deepEqual(restore(copy(p)), p)
})
test('untrusted backups and unexpected data versions fail closed, prototype handoffs migrate', () => {
  const legacy = {
    format: LEGACY,
    batch: '旧交接',
    events: ['首批记录'],
    rows: scenes[2].rows.map((r, i) => ({
      x: r.slice(0, 6),
      src: i + 2,
      state: [3, 1, 0, 2][i] || 0,
      off: i === 9,
    })),
  }
  const p = migrate(legacy, identity, ctx)
  assert.deepEqual(
    [view(p).done, view(p).open, view(p).removed.length, view(p).issues.length],
    [1, 1, 1, 2],
  )
  assert.deepEqual(restore(copy(p)).legacyEvents, ['首批记录'])
  throws(() => restore({ ...p, format: 'future' }), 'FORMAT')
  throws(() => restore({ ...p, roles: ['admin'] }), 'INVALID')
  throws(() => restore({ ...p, audit: [] }), 'FORMAT')
  const broken = copy(p)
  broken.batches[0].demands[0].task.delivery = null
  throws(() => restore(broken), 'RESULT')
  assert.throws(() => restore({ ...p, batches: [{ ...batch(p), order: [1, 1] }] }))
})
test('the event engine and portable project agree on capacity, roles, receipts and approved minutes', () => {
  const f = fixture()
  const token = f.open()
  const as = (actor, cmd) => request(f.state(), demoContext(f.config, actor, f.now()), cmd).reply
  const get = (actor) => as(actor, { type: 'projectExport', eventId: f.family }).project
  f.act('guest', 'book', {
    name: '甲',
    parties: { beneficiary: '家庭乙', notify: '亲友丙', confirmer: '陪同丁' },
    token,
    adults: 1,
    children: 2,
  })
  assert.doesNotMatch(JSON.stringify(f.view('member')), /亲友丙|陪同丁/)
  throws(() => get('member'), 'FORBIDDEN')
  f.act('owner', 'start')
  f.kickoff()
  const bookingId = f.event().reservations[0].id
  throws(() => f.act('guest', 'deliver', { bookingId, stage: 'done' }), 'FORBIDDEN')
  f.act('owner', 'deliver', { bookingId, stage: 'issue', note: '等候入场' })
  f.act('owner', 'deliver', {
    bookingId,
    stage: 'done',
    confirmedBy: '陪同丁',
    receiptVersion: f.event().reservations.find((b) => b.id === bookingId).receiptVersion,
  })
  f.act('owner', 'settle', { userId: 'member', minutes: 105 })
  const p = get('owner'),
    report = view(p)
  assert.equal(report.units, f.event().status.audience.people)
  assert.equal(report.done, 1)
  assert.equal(report.ready[0].parties.notify, '亲友丙')
  assert.equal(ledger(batch(p)).minutes, 105)
  assert.doesNotMatch(JSON.stringify(p), /628316|shareToken|actorId|adminIds|qualifications/)
  assert.equal(JSON.stringify(p).includes(token), false)
  assert.equal(f.event('guest').myBooking.stage, 'done')
})
test('scheduled activity rules allow advance sharing without early reservations', () => {
  const config = fixture().config
  config.templates[0].opening.leadMinutes = 60
  const f = fixture(config),
    token = f.open()
  assert.ok(token)
  assert.equal(f.event('guest', f.family, token).status.opening, 'scheduled')
  f.throws(() => f.reserve(token), 'CLOSED')
  f.tick(f.state().events.find((e) => e.id === f.family).startsAt - f.now() - 3600000)
  f.reserve(token)
})
test('offline → web → WeChat → offline retains project identity, protects private fields and rechecks every grant', () => {
  const p = add(add(project(), { ...household('A', '第一户'), requester: '代订甲' }), {
    ...household('B', '第二户'),
    area: '二组',
  })
  const grant = { role: 'worker', projectId: p.id, batchId: 1, area: '一组', actor: '登记岗' }
  assert.doesNotMatch(JSON.stringify(scopedView(p, grant, NOW)), /第一户|第二户|代订甲/)
  throws(() => scopedChange(p, grant, { type: 'claim', id: 2 }, ctx), 'ACCESS')
  const active = scopedChange(p, grant, { type: 'claim', id: 1 }, ctx).project
  assert.match(JSON.stringify(scopedView(active, grant, NOW)), /第一户/)
  assert.doesNotMatch(JSON.stringify(scopedView(active, grant, NOW)), /第二户|代订甲/)
  const web = scopedChange(active, grant, { type: 'progress', id: 1, stage: 'done' }, ctx).project
  const f = fixture()
  let state = f.state(),
    seq = 0
  function send(actor, type, fields = {}, key) {
    const input = { type, ...fields }
    if (['workspaceGrant', 'workspaceRevoke'].includes(type))
      input.accessVersion = state.workspace.accessVersion
    if (type === 'workspaceGrant') {
      input.role = 'worker'
      if (input.bind) input.revision = state.workspace.project.revision
    }
    if (!['workspaceView', 'workspaceExport'].includes(type))
      input.requestId = key || 'action_id_' + ++seq
    const result = request(state, demoContext(f.config, actor, NOW), input)
    state = result.state
    return result.reply
  }
  throws(() => send('owner', 'workspaceInstall', { project: web }), 'FORBIDDEN')
  throws(
    () => send('admin', 'workspaceInstall', { project: { ...web, teamKey: 'other' } }),
    'DEPLOYMENT',
  )
  send('admin', 'workspaceInstall', { project: copy(web) })
  send('admin', 'workspaceGrant', {
    userId: 'publisher',
    area: '一组',
    bind: true,
    actor: '登记岗',
    batchId: 1,
  })
  assert.equal(send('publisher', 'workspaceView').workspace.rows[0].stage, 'done')
  throws(
    () =>
      send('admin', 'workspaceGrant', { userId: 'member', area: '一组', actor: '登记岗', batchId: 1 }),
    'DUPLICATE',
  )
  throws(() => send('admin', 'workspaceInstall', { project: web }), 'EXISTS')
  throws(() => send('member', 'workspaceView'), 'FORBIDDEN')
  send('admin', 'workspaceGrant', { userId: 'member', batchId: 1, area: '二组' })
  const epoch = send('member', 'workspaceView').workspace.epoch
  const act = (id, revision, key) =>
    send('member', 'workspaceAct', { epoch, revision, operation: { type: 'claim', id } }, key)
  throws(() => act(1, web.revision), 'ACCESS')
  const reply = act(2, web.revision, 'unique_key')
  assert.deepEqual(
    reply.workspace.rows.map((r) => r.reference),
    ['第二户'],
  )
  assert.equal(act(2, web.revision, 'unique_key').replayed, true)
  throws(() => act(2, web.revision), 'STALE')
  send('member', 'workspaceAct', {
    epoch,
    revision: reply.workspace.revision,
    operation: { type: 'progress', id: 2, stage: 'done' },
  })
  send('admin', 'workspaceRevoke', { userId: 'member' })
  throws(() => send('member', 'workspaceView'), 'FORBIDDEN')
  throws(() => send('member', 'workspaceExport'), 'FORBIDDEN')
  const saved = restore(send('admin', 'workspaceExport').project)
  assert.equal(saved.id, p.id)
  assert.equal(view(saved).done, 2)
  assert.deepEqual(batch(saved).plan, batch(p).plan)
  assert.equal(state.records.length, 0)
  // Membership reinstatement must not silently restore access to old tasks.
  for (const status of ['suspended', 'active']) {
    send('admin', 'member', { userId: 'publisher', status, roles: [], qualifications: {} })
    throws(() => send('publisher', 'workspaceView'), 'FORBIDDEN')
  }
})

test('supplies can be requested for an arbitrary service point without any residential data', () => {
  const plan = {
    resources: [{ name: '教具', limit: 5 }],
    roster: ['河口学校'],
    shifts: false,
    hours: false,
  }
  const p = project('resources', plan)
  const details = {
    reference: '青少年中心',
    area: '河口集合点',
    beneficiary: '河口学校',
    requester: '教研组',
    quantity: '4',
    resource: '教具',
  }
  const q = add(add(p, { ...details, code: 'R01' }), { ...details, code: 'R02', quantity: '2' })
  assert.deepEqual([view(q).units, view(q).waiting.length], [4, 1])
  assert.equal(view(q).areas[0].name, details.area)
  assert.equal(view(q).ready[0].parties.notify, '河口学校')
  assert.equal(view(q).ready[0].values.reference, '青少年中心')
  assert.deepEqual(restore(copy(q)), q)
})

test('equivalent area spellings share one quota, execution group and printed label, retaining originals', () => {
  let p = project('individual', { areas: [{ name: 'A组', limit: 2 }] })
  for (const [code, area] of [
    ['1', 'a组'],
    ['2', 'Ａ组'],
    ['3', 'A组'],
  ])
    p = add(p, { code, area, reference: '成员' + code })
  assert.deepEqual(
    view(p).areas.map((a) => [a.name, a.units]),
    [['A组', 2]],
  )
  assert.equal(view(p).waiting.length, 1)
  assert.equal(view(p).lines[1].values.area, 'Ａ组')
  const v = scopedView(
    p,
    { projectId: p.id, role: 'worker', batchId: 1, area: 'A组', actor: '志愿者' },
    NOW,
  )
  assert.equal(v.rows.length, 2)
  assert.equal(
    v.rows.some((r) => r.reference),
    false,
  )
})
test('excluded applicants cannot re-enter a frozen draw and displace the promoted household', () => {
  const cmd = { id: 1, kind: 'demands', reason: '登记内容无效' }
  const p = project('family', {
    strategy: 'priority',
    roster: ['家甲'],
    until: localTime(NOW),
    limit: 3,
  })
  const q = run(add(add(p, household('1', '家甲')), household('2', '家乙')), 'allocate')
  assert.equal(view(q).ready[0].id, 1)
  const promoted = run(q, 'exclude', cmd)
  assert.equal(view(promoted).ready[0].id, 2)
  throws(() => run(promoted, 'restore', cmd), 'CLOSED')
  assert.deepEqual(restore(copy(promoted)), promoted)
})

test('optional roles, corrected shifts and reversed approval remain auditable without duplicated minutes', () => {
  let p = add(project(), { code: 'V1', name: '小麦', skills: '基础培训' }, 'volunteers')
  const shift = {
    role: '摄影',
    area: '',
    start: localTime(NOW),
    minutes: 120,
    requires: '',
    minimum: 0,
    maximum: 2,
  }
  const target = { shiftId: 1, person: 1 }
  p = run(p, 'addShift', { shift })
  assert.deepEqual(suggest(batch(p)).additions, [])
  p = run(p, 'assignShift', target)
  throws(() => run(p, 'editShift', { ...target, shift: { ...shift, requires: '急救' } }), 'SHIFT')
  p = run(p, 'editShift', { ...target, shift: { ...shift, requires: '基础培训', role: '场务' } })
  p = run(p, 'checkin', target)
  throws(() => run(p, 'editShift', { ...target, shift }), 'ATTENDANCE')
  p = run(p, 'approve', { ...target, minutes: 120 })
  throws(() => run(p, 'correctAttendance', target), 'TEXT')
  p = run(p, 'correctAttendance', { ...target, reason: '漏扣休息时间' })
  assert.equal(ledger(batch(p)).minutes, 0)
  assert.match(p.audit.at(-1).message, /撤回核定 120 分钟.*漏扣休息时间/)
  p = run(p, 'approve', { ...target, minutes: 105 })
  assert.equal(ledger(batch(p)).minutes, 105)
  p = run(p, 'correctAttendance', { ...target, reason: '误签' })
  p = run(p, 'correctAttendance', { ...target, reason: '误签' })
  assert.equal(batch(p).shifts[0].slots[0].checkedAt, null)
  assert.deepEqual(restore(copy(p)), p)
  throws(() => restore({ ...p, batches: [{ ...batch(p), shifts: [null] }] }), 'INVALID')
})
test('area scope and handover follow canonical spelling when the first row is excluded', () => {
  const { grantScope } = require('../core/work/access')
  const { authorizeHandover, loads } = require('../core/work/dispatch')
  let p = project('individual')
  for (const [code, area] of [
    ['1', 'a组'],
    ['2', 'Ａ组'],
    ['3', 'B组'],
  ])
    p = add(p, { code, area, reference: '成员' + code })
  const east = { ...grantScope(p, 'worker', 1, 'A组'), actor: '志愿者' }
  const other = { ...east, actor: '乙' }
  p = run(p, 'exclude', { id: 1, kind: 'demands', reason: '重复' })
  assert.equal(view(p).ready.find((r) => r.id === 2).area, 'Ａ组')
  assert.deepEqual(
    scopedView(p, east, NOW).rows.map((r) => r.id),
    [2],
  )
  p = scopedChange(p, east, { type: 'claim', id: 2 }, ctx).project
  assert.ok(loads(view(p), [east], 1, NOW).find((g) => g.from === east.actor).covered)
  const cmd = { batchId: 1, type: 'handover', area: 'Ａ组', from: east.actor, owner: other.actor }
  authorizeHandover(cmd, [other], NOW)
  p = change(p, { ...cmd, area: 'a组' }, ctx)
  assert.deepEqual(
    scopedView(p, other, NOW).rows.map((r) => r.reference),
    ['成员2'],
  )
  assert.throws(() => scopedChange(p, east, { type: 'claim', id: 3 }, ctx), { code: 'ACCESS' })
})
test('clearing unassigned self submissions releases capacity without recycling identifiers or changing other tasks', () => {
  let p = project('individual', { limit: 2 })
  const submit = (code) =>
    run(p, 'submit', { kind: 'demands', values: { code, area: '一组', reference: code } })
  p = submit('清除此项')
  p = submit('保留本人')
  p = add(p, { code: '人工', reference: '人工', area: '一组' })
  p = run(p, 'claim', { id: 2 })
  for (const id of [2, 3]) assert.throws(() => run(p, 'purge', { ids: [id] }), { code: 'PURGE' })
  const before = copy(p)
  p = run(p, 'purge', { ids: [1] })
  assert.doesNotMatch(JSON.stringify(p), /清除此项/)
  assert.deepEqual(
    view(p)
      .ready.map((r) => r.id)
      .sort(),
    [2, 3],
  )
  p = submit('新登记')
  assert.equal(view(p).waiting[0].id, 4)
  assert.deepEqual(restore(copy(p)), p)
  p = run(p, 'progress', { id: 2, stage: 'done' })
  assert.equal(batch(p).demands[0].task.stage, 'done')
  assert.equal(batch(p).demands[1].task.stage, 'pending')
  assert.throws(() => run(p, 'progress', { id: 1, stage: 'done' }), { code: 'TASK' })
  const forged = copy(p)
  delete batch(forged).cleared
  assert.throws(() => restore(forged), { code: 'FORMAT' })
  const { checkpoint, receive, outgoing } = require('../core/work/transfer')
  const start = checkpoint(before, [], { id: 'safe-transfer-0001', at: NOW, from: 'web', to: 'offline' })
  const back = checkpoint(p, [start], { id: 'safe-transfer-0002', at: NOW, from: 'offline', to: 'web' })
  assert.deepEqual(
    receive(outgoing(p, [start], back), 'web', before, { trail: [], pending: start }).project,
    p,
  )
})
test('restoring an early submission or editing its size requires explicit acknowledgement of a displaced household', () => {
  let p = project('individual', { limit: 1 })
  p = add(p, { code: 'first', reference: '早' })
  p = run(p, 'exclude', { kind: 'demands', id: 1, reason: '暂不参加' })
  p = run(p, 'submit', { kind: 'demands', values: { code: 'second', reference: '后' } })
  const action = { kind: 'demands', id: 1 }
  assert.throws(() => run(p, 'restore', action), { code: 'DISPLACES' })
  const fixed = run(p, 'restore', { ...action, confirmDisplacement: true })
  assert.equal(view(fixed).waiting[0].id, 2)
  assert.match(fixed.audit.at(-1).message, /候补/)
  let q = project('family', { limit: 5, children: 5 })
  q = add(q, { ...household('a'), adults: '1', children: '1' })
  q = run(q, 'submit', { kind: 'demands', values: { ...household('b'), adults: '1', children: '1' } })
  const edit = { kind: 'demands', id: 1, values: { ...household('a'), adults: '1', children: '3' } }
  assert.throws(() => run(q, 'edit', edit), { code: 'DISPLACES' })
  assert.equal(view(run(q, 'edit', { ...edit, confirmDisplacement: true })).waiting[0].id, 2)
})
test('shift index accepts adjacent slots, checks both neighbors and rejects duplicates on restore', () => {
  const b = batch(add(project('individual'), { code: '甲', name: '甲号' }, 'volunteers'))
  const shift = (id, offset) => ({
    id,
    role: '保障',
    area: '',
    requires: '',
    start: localTime(NOW + offset * 60000),
    minutes: 60,
    minimum: 1,
    maximum: 2,
    slots: [],
  })
  b.shifts = [shift(1, 120), shift(2, 0), shift(3, 60), shift(4, 119), shift(5, 1)]
  const { verifyShifts, choices } = require('../core/work/shifts')
  const result = suggest(b)
  assert.deepEqual(
    result.additions.map((a) => a.shift),
    [1, 2, 3],
  )
  assert.equal(b.shifts[0].slots.length, 0)
  b.shifts = result.shifts
  assert.deepEqual(verifyShifts(b), b.shifts)
  assert.equal(choices(b, b.shifts[3]).length, 0)
  b.shifts[0].slots.push({ ...b.shifts[0].slots[0] })
  throws(() => verifyShifts(b), 'SHIFT')
})

test('upper-bound schedule fills 50,000 slots once and distributes minutes fairly', () => {
  const { verifyShifts } = require('../core/work/shifts')
  const b = batch(project('individual'))
  b.volunteers = Array.from({ length: 2000 }, (_, i) => ({
    id: i + 1,
    values: { name: '成员' + i, code: 'v' + i, skills: '培训', from: '', until: '' },
  }))
  b.shifts = Array.from({ length: 100 }, (_, i) => ({
    id: i + 1,
    role: '保障',
    area: '',
    requires: '培训',
    start: localTime(NOW + i * 3600000),
    minutes: 60,
    minimum: 500,
    maximum: 500,
    slots: [],
  }))
  const result = suggest(b)
  assert.equal(result.additions.length, 50000)
  const count = Array(2000).fill(0)
  for (const a of result.additions) count[a.person - 1]++
  assert.ok(count.every((n) => n === 25))
  b.shifts = result.shifts
  assert.equal(verifyShifts(b).length, 100)
  assert.equal(suggest(b).additions.length, 0)
})
test('shift attendance checks wall time, records paper evidence separately and defers approval until the shift', () => {
  let p = add(project(), { code: 'V2', name: '小麦' }, 'volunteers')
  const start = NOW + 9 * 86400000
  p = run(p, 'addShift', {
    shift: {
      role: '讲解',
      area: '',
      requires: '',
      start: localTime(start),
      minutes: 120,
      minimum: 1,
      maximum: 1,
    },
  })
  p = run(p, 'schedule', {})
  const target = { shiftId: 1, person: 1 }
  const at = (now) => ({ ...ctx, now })
  throws(() => run(p, 'checkin', target), 'WINDOW')
  throws(() => run(p, 'approve', { ...target, minutes: 90 }), 'ATTENDANCE')
  throws(() => run(p, 'checkin', target, at(start - 1800001)), 'WINDOW')
  throws(() => run(p, 'checkin', target, at(start + 7200000)), 'WINDOW')
  const checked = run(p, 'checkin', target, at(start - 1800000))
  throws(() => run(checked, 'approve', { ...target, minutes: 90 }, at(start - 1000)), 'WINDOW')
  const paper = { ...target, actual: localTime(start + 60000), reason: '对照纸质签到表' }
  throws(() => run(p, 'backfill', paper, at(start)), 'WINDOW')
  throws(() => run(p, 'backfill', { ...paper, reason: '' }, at(start + 86400000)), 'TEXT')
  const when = at(start + 86400000)
  const fixed = run(p, 'backfill', paper, when)
  const slot = fixed.batches[0].shifts[0].slots[0]
  assert.equal(slot.checkedAt, start + 60000)
  assert.deepEqual(slot.attendance, {
    method: 'paper',
    by: ctx.actor,
    recordedAt: when.now,
    reason: paper.reason,
  })
  assert.deepEqual(restore(fixed), fixed)
  const invalid = copy(fixed)
  invalid.batches[0].shifts[0].slots[0].attendance.recordedAt = start
  assert.throws(() => restore(invalid))
  throws(() => run(fixed, 'checkin', target, when), 'DUPLICATE')
  const approved = run(fixed, 'approve', { ...target, minutes: 90 }, when)
  assert.equal(ledger(batch(approved)).minutes, 90)
  const corrected = run(fixed, 'correctAttendance', { ...target, reason: '错误' }, when)
  assert.equal(batch(corrected).shifts[0].slots[0].attendance, undefined)
})
function linked(opening = 'dual') {
  let p = project('family', { opening })
  const shift = {
    role: '助教',
    area: '',
    start: localTime(NOW),
    minutes: 120,
    requires: '合格',
    minimum: 3,
    maximum: 5,
  }
  p = run(p, 'addShift', { shift })
  for (const name of ['甲', '乙', '丙', '丁'])
    p = add(p, { code: 'V' + name, name, skills: '合格' }, 'volunteers')
  return p
}
test('staff-linked public intake requires each minimum, two distinct confirmations and fresh approval after shortage', () => {
  const role = (role, actor) => ({ role, actor, batchId: 1, projectId: identity.id })
  const form = role('intake', '自主登记')
  const submit = { type: 'submit', values: { reference: '家庭甲', adults: '1', children: '2' } }
  const visible = (p) => scopedView(p, form, NOW).open
  const send = (p) => scopedChange(p, form, submit, ctx).project
  const confirm = (p, step, actor = step) =>
    scopedChange(p, role(step, actor), { type: 'confirmOpening', batchId: 1, step }, ctx).project
  assert.equal(visible(project()), true)
  assert.equal(visible(project('family', { opening: 'staff' })), false)
  throws(() => project('family', { opening: 'dual', shifts: false }), 'MODULE')
  const zero = linked()
  assert.equal(visible(zero), false)
  throws(() => send(zero), 'WINDOW')
  throws(() => run(zero, 'submit', { kind: 'demands', values: household('a') }), 'WINDOW')
  throws(() => confirm(zero, 'leader'), 'OPENING')
  const paper = { type: 'add', source: 'paper', kind: 'demands', batchId: 1, values: household('P') }
  const intake = { kind: 'demands', rows: [{ values: paper.values }] }
  const desk = role('desk', '值班甲')
  assert.match(scopedView(zero, desk, NOW).intakeBlocked, /岗位/)
  throws(() => scopedChange(zero, desk, paper, ctx), 'WINDOW')
  throws(() => scopedChange(zero, desk, { ...paper, paperReason: '已有纸单' }, ctx), 'ACCESS')
  throws(() => run(zero, 'import', intake), 'WINDOW')
  throws(
    () => run(zero, 'add', { ...paper, source: 'phone', confirmed: true, paperReason: '已有纸单' }),
    'WINDOW',
  )
  const added = run(zero, 'import', { ...intake, paperReason: '核实之前纸质记录' })
  assert.match(added.audit.at(-1).message, /核实之前纸质记录/)
  assert.equal(visible(added), false)
  assert.equal(run(added, 'import', intake), added)
  assert.equal(view(added).units, 3)
  const p = run(zero, 'schedule')
  assert.equal(visible(run(linked('staff'), 'schedule')), true)
  assert.equal(visible(p), false)
  throws(() => confirm(p, 'publisher'), 'OPENING')
  const led = confirm(p, 'leader')
  throws(() => send(led), 'WINDOW')
  throws(() => confirm(led, 'publisher', 'ＬＥＡＤＥＲ'), 'FORBIDDEN')
  const enabled = confirm(led, 'publisher')
  assert.equal(visible(enabled), true)
  assert.equal(view(scopedChange(enabled, desk, paper, ctx).project).units, 3)
  const booked = send(enabled)
  assert.equal(view(booked).units, 3)
  assert.deepEqual(restore(copy(booked)), booked)
  const tampered = copy(booked)
  batch(tampered).approvals[0].by = '不是原经手人'
  throws(() => restore(tampered), 'OPENING')
  const short = run(booked, 'removeShift', { shiftId: 1, person: 1 })
  assert.equal(view(short).units, 3)
  assert.equal(visible(short), false)
  throws(() => send(short), 'WINDOW')
  const ready = run(short, 'assignShift', { shiftId: 1, person: 4 })
  assert.equal(visible(ready), false)
  const reopened = confirm(confirm(ready, 'leader'), 'publisher')
  assert.equal(visible(reopened), true)
  assert.equal(view(reopened).ready[0].values.reference, '家庭甲')
  assert.doesNotMatch(JSON.stringify(scopedView(reopened, role('leader', '岗甲'), NOW)), /家庭甲|V甲/)
  const spare = run(reopened, 'assignShift', { shiftId: 1, person: 1 })
  assert.equal(visible(spare), false)
  assert.equal(batch(spare).approvals, undefined)
  assert.equal(view(spare).units, 3)
  throws(() => confirm(spare, 'publisher'), 'OPENING')
  const reconfirmed = confirm(confirm(spare, 'leader'), 'publisher')
  assert.equal(visible(reconfirmed), true)
  const multi = run(reconfirmed, 'addShift', {
    shift: {
      role: '讲解',
      area: '',
      start: localTime(NOW),
      minutes: 60,
      minimum: 1,
      maximum: 2,
      requires: '',
    },
  })
  assert.equal(visible(multi), false)
  throws(() => confirm(multi, 'leader'), 'OPENING')
  assert.equal(batch(multi).approvals, undefined)
})
test('WeChat confirmation cannot reuse the same account after a rename and carries no account id to the portable project', () => {
  const f = fixture()
  const p = run(linked(), 'schedule')
  const grant = (userId, role, actor = role) =>
    f.send('admin', 'workspaceGrant', {
      userId,
      role,
      actor,
      batchId: 1,
      accessVersion: f.state().workspace.accessVersion,
    })
  const confirm = (user, step) =>
    f.send(user, 'workspaceAct', {
      epoch: f.state().workspace.grants.find((g) => g.userId === user).epoch,
      revision: f.state().workspace.project.revision,
      operation: { type: 'confirmOpening', step },
    })
  f.send('admin', 'workspaceInstall', { project: p })
  grant('member', 'leader')
  confirm('member', 'leader')
  grant('member', 'publisher', '代号乙')
  throws(() => confirm('member', 'publisher'), 'FORBIDDEN')
  grant('owner', 'publisher', '代号丙')
  const reply = confirm('owner', 'publisher')
  assert.equal(reply.workspace.opening.open, true)
  assert.equal(reply.workspace.rows, undefined)
  const portable = restore(f.state().workspace.project)
  assert.equal(portable.batches[0].approvals.length, 2)
  assert.doesNotMatch(JSON.stringify(portable), /userId|openingLeads/)
})
test('a transferable method contains no labels, packet, credentials, or roster and binds a fresh cutoff to the receiving team', () => {
  const { method, readMethod, freshPlan } = require('../core/work/template')
  const { starter } = require('../io/deployment')
  const source = project('family', {
    strategy: 'lottery',
    opening: 'dual',
    role: '私有岗位',
    roster: ['私有家庭'],
    areas: [{ name: '私有组', limit: 9 }],
    limit: 21,
    children: 9,
    notice: '私有通知',
    until: '2027-04-15 17:00',
  })
  const file = method(batch(source).plan)
  assert.doesNotMatch(JSON.stringify(file), /私有|2027|team|title|name|project|roster/)
  const seed = readMethod(file)
  throws(() => readMethod({ ...file, settings: { ...file.settings, roster: ['a'] } }), 'INVALID')
  throws(() => readMethod({ ...file, settings: { form: 'family' } }), 'FORMAT')
  throws(() => freshPlan(seed, {}, NOW), 'WINDOW')
  throws(() => freshPlan(seed, { until: '2027-01-01 09:00' }, NOW), 'WINDOW')
  throws(() => freshPlan(seed, { until: '2027-04-21 09:00' }, NOW), 'LIST')
  const plan = freshPlan(seed, { until: '2027-04-21 09:00', roster: ['新队甲'] }, NOW)
  assert.deepEqual(
    [plan.limit, plan.children, plan.opening, plan.strategy, plan.until],
    [21, 9, 'dual', 'lottery', '2027-04-21 09:00'],
  )
  const f = fixture()
  const active = create({ ...identity, name: '新批次', plan, id: 'bound_new_project' }, ctx)
  assert.deepEqual(restore(active), active)
  f.throws(
    () => f.send('admin', 'workspaceInstall', { project: { ...active, teamKey: 'foreign-team' } }),
    'DEPLOYMENT',
  )
  f.send('admin', 'workspaceInstall', { project: active })
  assert.equal(f.state().workspace.project.teamKey, f.config.team.key)
  const same = starter(source, batch(source))
  assert.equal(same.teamKey, identity.teamKey)
  assert.equal(same.strategy, 'lottery')
  assert.deepEqual(same.plan.roster, [])
  assert.equal(same.plan.role, '私有岗位')
  const priority = readMethod(method({ ...plan, strategy: 'priority' }))
  throws(() => freshPlan(priority, { until: plan.until }, NOW), 'LIST')
})
test('reimport skips existing sheet records, reports conflicts and keeps both assignments and manual corrections', () => {
  const { compareImport } = require('../core/work/import')
  const row = {
    line: 2,
    values: { code: 'F01', reference: '201', area: '一号楼', resource: '水', quantity: '100' },
  }
  const apply = (p, rows) => run(p, 'import', { kind: 'demands', rows })
  const first = apply(project('materials'), [row])
  assert.equal(view(first).units, 100)
  assert.equal(apply(first, [row]), first)
  const busy = run(first, 'assign', { id: 1, owner: '执行甲' })
  assert.equal(apply(busy, [{ ...row, line: 5 }]), busy)
  const changed = { line: 3, values: { ...row.values, code: 'Ｆ０１', quantity: '35' } }
  const extra = { line: 4, values: { ...row.values, code: 'F02', quantity: '30' } }
  const mix = [row, changed, extra]
  const diff = compareImport(batch(busy), 'demands', mix)
  assert.deepEqual([diff.unchanged, diff.conflicts.length, diff.additions.length], [1, 1, 1])
  assert.deepEqual(diff.conflicts[0].differences.at(-1), { key: 'quantity', before: '100', after: '35' })
  assert.equal(apply(busy, [changed]), busy)
  const next = apply(busy, mix)
  assert.deepEqual(batch(busy).demands[0], batch(next).demands[0])
  assert.equal(view(next).units, 130)
  assert.match(next.audit.at(-1).message, /跳过相同 1 条、冲突 1 条/)
  const corrected = run(next, 'edit', {
    kind: 'demands',
    id: 2,
    values: { ...extra.values, code: 'F03', quantity: '40' },
  })
  const restored = restore(copy(corrected))
  assert.equal(apply(restored, mix), restored)
  assert.equal(view(restored).units, 140)
  const manual = add(restored, { ...row.values, code: 'F04' })
  assert.equal(apply(manual, [{ values: { ...row.values, code: 'f04' } }]), manual)
  const excluded = run(restored, 'exclude', { kind: 'demands', id: 2, reason: '已取消' })
  assert.equal(apply(excluded, [extra]), excluded)
  throws(() => apply(excluded, [{ ...row, line: -1 }]), 'INVALID')
})
test('repeat volunteer and service sheets do not displace scheduled people or double-count existing sessions', () => {
  let p = run(linked(), 'schedule')
  const load = (kind, values) => run(p, 'import', { kind, rows: [{ values }] })
  const person = { code: 'V甲', name: '新成员' }
  assert.equal(load('volunteers', person), p)
  const old = {
    code: 'old',
    member: '甲',
    checkin: localTime(NOW - 86400000),
    minutes: '105',
    reviewer: '乙',
  }
  p = load('hours', old)
  assert.equal(load('hours', old), p)
  assert.equal(load('hours', { ...old, code: 'new', minutes: '15' }), p)
  assert.equal(ledger(batch(p)).minutes, 105)
})
