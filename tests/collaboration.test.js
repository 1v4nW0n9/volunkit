const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const { store, random } = require('../server/store')
const { change, create } = require('../core/work/project')
const { defaults } = require('../core/work/plan')
const { copy } = require('../core/validate')
const { manifest, checkpoint, outgoing, seal, read, receive } = require('../core/work/transfer')
const { NOW } = require('./fixture')
const hash = (value) => createHash('sha256').update(value).digest('hex')
const ctx = { actor: '原经手人', now: NOW }
const denial = (fn, code) => assert.throws(fn, (e) => e.code === code)
const person = (code, area = '东队') => ({
  code,
  area,
  reference: '服务对象' + code,
  requester: '代办' + code,
})
function project() {
  let p = create(
    {
      id: 'trial_project',
      title: '志愿团队',
      name: '仅限周一',
      color: '#116654',
      team: '独立小队',
      teamKey: 'vk',
      plan: defaults('individual'),
    },
    ctx,
  )
  const act = (cmd, batchId = 2) => {
    p = change(p, { batchId, ...cmd }, ctx)
  }
  const add = (values, kind = 'demands', batchId = 2) =>
    act({ type: 'add', source: 'desk', values, kind }, batchId)
  add(person('机密'), 'demands', 1)
  act({ type: 'batch', name: '周二', plan: defaults('individual') })
  add(person('甲'))
  add(person('乙'))
  add(person('丙', '西队'))
  add({ code: 'V2', name: '小月', skills: '巡护' }, 'volunteers')
  act({
    type: 'addShift',
    shift: {
      role: '助教',
      area: '东队',
      requires: '巡护',
      start: '2027-04-06 09:00',
      minutes: 120,
      minimum: 1,
      maximum: 2,
    },
  })
  act({ type: 'schedule' })
  add(
    { code: '旧工时', member: '小青', checkin: '2027-04-03 08:00', minutes: '45', reviewer: '负责人' },
    'hours',
  )
  return p
}
const apply = (revision, data, requestId = random()) => ({ op: 'apply', revision, data, requestId })
const invite = (actor, role, extra = {}) => ({
  op: 'issue',
  data: { role, actor, hours: 2, area: '东队', batchId: 2, ...extra },
})
const initial = project()
const rev = initial.revision
function setup(t, concurrent = false) {
  let now = NOW
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-04-'))
  const filename = path.join(root, 'private.sqlite')
  const admin = random()
  const open = () => store(filename, admin, () => now)
  const a = open(),
    b = concurrent ? open() : a
  t.after(() => {
    a.close()
    if (b !== a) b.close()
    fs.rmSync(root, { recursive: true })
  })
  const owner = (body) => a.operate(admin, body)
  owner({ op: 'install', data: initial })
  const send = (key, body = { op: 'view' }) => b.operate(key, body)
  const issue = (...args) => owner(invite(...args)).result.secret
  const member = (actor, role, options = {}) =>
    send(issue(actor, role, { member: true, days: 10, ...options }), { op: 'activate' }).result
  return {
    owner,
    send,
    issue,
    member,
    admin,
    filename,
    tick: (hours) => {
      now += hours * 3600000
    },
  }
}
test('0.4 preserves legacy projects and requires personal sign-in before desk access', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-upgrade-'))
  const filename = path.join(root, 'project.sqlite')
  const key = random(),
    admin = random()
  const legacy = new DatabaseSync(filename)
  legacy.exec(`CREATE TABLE workspace(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE links(id INTEGER PRIMARY KEY, digest BLOB NOT NULL UNIQUE,
      scope TEXT NOT NULL, expires INTEGER NOT NULL, enabled INTEGER NOT NULL);
    CREATE TABLE receipts(link INTEGER NOT NULL, requestId TEXT NOT NULL,
      digest BLOB NOT NULL, result TEXT NOT NULL, PRIMARY KEY(link,requestId));`)
  legacy.prepare('INSERT INTO workspace VALUES(1,?)').run(JSON.stringify(initial))
  const scope = { role: 'desk', batchId: 2, projectId: initial.id, area: '', actor: '登记员' }
  legacy
    .prepare('INSERT INTO links VALUES(1,?,?,?,1)')
    .run(Buffer.from(hash(key), 'hex'), JSON.stringify(scope), NOW + 4000)
  legacy.close()
  const service = store(filename, admin, () => NOW)
  t.after(() => {
    service.close()
    fs.rmSync(root, { recursive: true })
  })
  denial(() => service.operate(key, { op: 'view' }), 'AUTH')
  denial(() => service.operate(key, apply(rev, { type: 'add' })), 'AUTH')
  service.operate(admin, { op: 'revoke', data: { id: 1 } })
  const invitation = service.operate(admin, invite('新登记员', 'desk', { member: true, days: 2 })).result
    .secret
  const desk = service.operate(invitation, { op: 'activate' }).result.session
  const send = (body = { op: 'view' }) => service.operate(desk, body)
  const view = send().view
  assert.deepEqual(
    view.project.batches.map((b) => b.id),
    [2],
  )
  assert.doesNotMatch(JSON.stringify(view), /仅限周一|机密|巡护|小月|旧工时|原经手人/)
  assert.equal(view.project.batches[0].demands.length, 3)
  const add = { type: 'add', kind: 'demands', source: 'paper', values: person('丁'), batchId: 2 }
  const preview = change(view.project, add, ctx)
  assert.equal(preview.batches[0].demands.length, 4)
  for (const cmd of [
    { ...add, batchId: 1 },
    { ...add, kind: 'volunteers' },
    { ...add, kind: 'hours' },
    { type: 'allocate', batchId: 2 },
    { type: 'approve', batchId: 2 },
  ])
    denial(() => send(apply(rev, cmd)), 'ACCESS')
  for (const op of [
    'preflight',
    'install',
    'pause',
    'rollback',
    'resume',
    'download',
    'revoke',
    'issue',
    'reset',
    'revise',
  ])
    denial(() => send({ op }), 'ACCESS')
  assert.equal(send(apply(rev, add)).view.project.batches.length, 1)
  assert.equal(service.operate(admin, { op: 'view' }).view.project.batches[1].demands.length, 4)
})
test('concurrent clients can finish different tasks from one revision but cannot overwrite an intervening claim or rule change', (t) => {
  const { send, owner, issue } = setup(t, true)
  const x = issue('甲岗', 'worker'),
    y = issue('乙岗', 'worker')
  const claim = (id) => apply(rev, { type: 'claim', id })
  const before = send(x, { op: 'sync' })
  assert.deepEqual(Object.keys(before), ['cursor'])
  const first = send(x, claim(1))
  assert.ok(first.cursor > before.cursor)
  assert.equal(send(y, { op: 'sync' }).cursor, first.cursor)
  denial(() => send(y, claim(1)), 'STALE')
  assert.equal(send(y, claim(2)).view.revision, rev + 2)
  const delivery = apply(rev + 1, { type: 'progress', id: 1, stage: 'done', note: '已当面确认' })
  const result = send(x, delivery)
  assert.equal(result.view.revision, rev + 3)
  assert.equal(send(x, delivery).result.replayed, true)
  denial(() => send(x, { ...delivery, requestId: random() }), 'STALE')
  denial(() => send(y, apply(rev + 3, { type: 'progress', id: 1, stage: 'done' })), 'ACCESS')
  const west = issue('另一岗', 'worker', { area: '西队' })
  owner(apply(rev + 3, { type: 'configure', batchId: 2, plan: defaults('individual'), name: '修改后' }))
  denial(() => send(west, apply(rev + 3, { type: 'claim', id: 3 })), 'STALE')
  denial(() => send(west, apply(rev + 88, { type: 'claim', id: 3 })), 'STALE')
  const changed = owner(
    apply(rev, { type: 'add', batchId: 1, kind: 'demands', source: 'desk', values: person('丁') }),
  )
  assert.equal(changed.view.project.revision, rev + 5)
  assert.equal(manifest(changed.view.project).totals.done, 1)
})
test('one-use invites, personal login, per-device signout, rotation, scope change, revocation and expiry apply to retries too', (t) => {
  const { send, owner, issue, filename, tick } = setup(t, true)
  const invitation = issue('小陆', 'worker', { member: true, days: 3 })
  const welcome = send(invitation)
  assert.equal(welcome.view.role, 'invite')
  assert.doesNotMatch(JSON.stringify(welcome), /服务对象|机密|小月|巡护/)
  const claim = apply(rev, { type: 'claim', id: 1 })
  denial(() => send(invitation, claim), 'ACCESS')
  const { secret, session } = send(invitation, { op: 'activate' }).result
  denial(() => send(invitation, { op: 'activate' }), 'AUTH')
  denial(() => send(secret), 'AUTH')
  const second = send(secret, { op: 'signin' }).result.session
  assert.notEqual(second, session)
  assert.equal(send(second, claim).view.rows[0].reference, '服务对象甲')
  send(second, { op: 'logout' })
  denial(() => send(second, claim), 'AUTH')
  assert.ok(send(session, claim).result.replayed)
  const { id, devices } = owner({ op: 'view' }).view.links[0]
  assert.equal(devices, 1)
  owner({ op: 'revise', data: { id, role: 'observer', batchId: 1 } })
  denial(() => send(session, claim), 'AUTH')
  const observer = send(secret, { op: 'signin' })
  assert.equal(observer.view.totals.ready, 1)
  assert.doesNotMatch(JSON.stringify(observer.view), /服务对象|机密|巡护|代办|旧工时|原经手人/)
  const token = observer.result.session
  denial(() => send(token, claim), 'ACCESS')
  denial(() => send(token, apply(rev + 1, { type: 'claim', id: 1 })), 'ACCESS')
  tick(1)
  const reset = owner({ op: 'reset', data: { id } }).result.secret
  denial(() => send(secret, { op: 'signin' }), 'AUTH')
  denial(() => send(token, { op: 'sync' }), 'AUTH')
  const replacement = send(reset, { op: 'activate' }).result
  const last = owner({ op: 'view' }).view
  assert.equal(last.links[0].expires, NOW + 72 * 3600000)
  assert.ok(last.events.some((e) => e.action.includes('调整权限')))
  const bytes = fs.readFileSync(filename)
  for (const key of [
    secret,
    session,
    second,
    invitation,
    token,
    reset,
    replacement.secret,
    replacement.session,
  ]) {
    assert.equal(bytes.includes(key), false)
    assert.equal(JSON.stringify(last).includes(key), false)
  }
  tick(8)
  denial(() => send(replacement.session), 'AUTH')
  const active = send(replacement.secret, { op: 'signin' }).result.session
  owner({ op: 'revoke', data: { id } })
  denial(() => send(active, { op: 'sync' }), 'AUTH')
  denial(() => send(replacement.secret, { op: 'signin' }), 'AUTH')
  denial(() => issue('小陆', 'worker'), 'BIND')
  const confirmed = issue('小陆', 'worker', { bind: true })
  assert.equal(send(confirmed).view.rows[0].reference, '服务对象甲')
  tick(2)
  denial(() => send(confirmed), 'AUTH')
})
test('scheduling, registering attendance and approving minutes are separately authorized and projected', (t) => {
  const { send, member, owner, issue } = setup(t)
  denial(() => issue('普通', 'reviewer'), 'ACCESS')
  const planner = member('排班岗', 'planner').session
  const approver = member('核时岗', 'reviewer').session
  const me = member('小月', 'reviewer').session
  const observer = issue('值守岗', 'observer')
  assert.doesNotMatch(JSON.stringify(send(planner).view), /服务对象|旧工时|机密|代办/)
  assert.match(JSON.stringify(send(planner).view), /巡护/)
  assert.deepEqual(send(approver).view.rows, [])
  const check = { batchId: 2, type: 'checkin', shiftId: 1, person: 1 }
  const approve = { ...check, type: 'approve', minutes: 105 }
  for (const key of [approver, observer]) denial(() => send(key, apply(rev, check)), 'ACCESS')
  denial(() => send(planner, apply(rev, { ...check, type: 'correctAttendance' })), 'ACCESS')
  send(planner, apply(rev, check))
  const view = send(approver).view
  assert.equal(view.rows[0].name, '小月')
  assert.doesNotMatch(JSON.stringify(view), /服务对象|旧工时|巡护|代办/)
  denial(() => send(planner, apply(rev + 1, approve)), 'ACCESS')
  denial(() => send(me, apply(rev + 1, approve)), 'FORBIDDEN')
  send(approver, apply(rev + 1, approve))
  assert.equal(send(approver).view.rows[0].minutes, 105)
  assert.equal(send(planner).view.project.batches[0].shifts[0].slots[0].minutes, null)
  assert.equal(send(observer).view.totals.minutes, 150)
  assert.equal(manifest(owner({ op: 'view' }).view.project).totals.minutes, 150)
})
function nextFile(file, to = 'web', cmd, mutate = () => {}) {
  const { project, history } = read(file, hash)
  const p = cmd ? change(project, cmd, ctx) : project
  mutate(p, history)
  const last = checkpoint(p, history, { from: 'offline', to, id: random(), at: NOW })
  return seal(outgoing(p, history, last), hash)
}
test('paused source, offline work and return are atomic, bound to the exact trip and recoverable until first grant or write', (t) => {
  const { send, owner, issue } = setup(t, true)
  const worker = issue('小河', 'worker')
  const pause = { op: 'pause', revision: rev, data: { to: 'offline' } }
  denial(() => owner({ ...pause, revision: rev - 1 }), 'STALE')
  const travel = owner(pause).view.travel
  assert.ok(travel.pending.id)
  assert.deepEqual(owner({ op: 'view' }).view.links, [])
  denial(() => send(worker, { op: 'sync' }), 'AUTH')
  const cmd = { type: 'assign', batchId: 2, id: 2, owner: '新班长' }
  denial(() => owner(apply(rev, cmd)), 'FROZEN')
  denial(() => issue('其他', 'worker'), 'FROZEN')
  const file = owner({ op: 'download' }).result.file
  assert.deepEqual(file, owner({ op: 'download' }).result.file)
  assert.doesNotMatch(JSON.stringify(file), /小河|digest|sessions|secret/)
  assert.equal(read(file, hash).history[0].id, travel.pending.id)
  denial(() => owner({ op: 'install', data: file }), 'DESTINATION')
  const updated = nextFile(file, 'web', cmd)
  const changed = copy(updated)
  changed.project.batches[1].demands[0].values.reference = '误改'
  denial(() => owner({ op: 'install', data: changed }), 'CHECKSUM')
  const alter = (fn) => nextFile(file, 'web', cmd, fn)
  for (const [code, data] of [
    [
      'IDENTITY',
      alter((p) => {
        p.teamKey = 'other'
      }),
    ],
    [
      'IDENTITY',
      alter((p) => {
        p.id = 'other-project'
      }),
    ],
    [
      'BRANCH',
      alter((p, h) => {
        h[0].id = random()
      }),
    ],
    [
      'BRANCH',
      alter((p) => {
        p.audit[0].by = '另一人'
      }),
    ],
    [
      'BRANCH',
      alter((p) => {
        p.batches[0].demands = []
      }),
    ],
    [
      'BRANCH',
      alter((p) => {
        p.batches[0].demands[0].values.reference = '篡改'
      }),
    ],
    ['BRANCH', initial],
  ])
    denial(() => owner({ op: 'install', data }), code)
  const check = owner({ op: 'preflight', data: updated }).result
  assert.equal(check.manifest.totals.assigned, 1)
  assert.deepEqual(owner({ op: 'view' }).view.project, initial)
  const take = () => owner({ op: 'install', data: updated })
  const received = take()
  assert.equal(received.view.travel.canUndo, true)
  assert.equal(received.view.project.revision, rev + 1)
  denial(() => take(), 'EXISTS')
  const rollback = () => owner({ op: 'rollback', revision: rev + 1, cursor: received.cursor })
  const before = rollback()
  assert.deepEqual(before.view.project, initial)
  assert.deepEqual(before.view.travel.pending, travel.pending)
  const again = take()
  assert.deepEqual(again.view.project, received.view.project)
  owner(apply(rev + 1, { ...cmd, owner: '替班员' }))
  assert.equal(owner({ op: 'view' }).view.travel.canUndo, false)
  denial(() => rollback(), 'STALE')
  denial(() => send(worker), 'AUTH')
})
test('cancelled transfer, stale return and wrong target never replace a source or restore old credentials', (t) => {
  const { send, owner, issue } = setup(t)
  const link = issue('外勤', 'worker')
  const pause = () => owner({ op: 'pause', revision: rev, data: { to: 'offline' } })
  const id = pause().view.travel.pending.id
  const file = owner({ op: 'download' }).result.file
  const returned = nextFile(file)
  const cancel = { op: 'resume', revision: rev, data: { id } }
  owner(cancel)
  denial(() => send(link), 'AUTH')
  denial(() => owner({ op: 'install', data: returned }), 'EXISTS')
  pause()
  denial(() => owner(cancel), 'STALE')
  denial(() => owner({ op: 'install', data: returned }), 'BRANCH')
  denial(() => receive(read(file, hash), 'wechat', null, {}, 'vk'), 'DESTINATION')
  denial(() => receive(read(file, hash), 'offline', null, {}, 'different'), 'DEPLOYMENT')
  assert.deepEqual(receive(read(file, hash), 'offline').project, initial)
})
test('empty destination can undo the first import before authorizing a new team', (t) => {
  const { owner, issue } = setup(t)
  const first = owner({ op: 'view' })
  const result = owner({ op: 'rollback', revision: rev, cursor: first.cursor })
  assert.equal(result.view.project, null)
  owner({ op: 'install', data: initial })
  issue('楼栋岗', 'worker')
  const { cursor, view } = owner({ op: 'view' })
  assert.equal(view.travel.canUndo, false)
  denial(() => owner({ op: 'rollback', revision: rev, cursor }), 'STALE')
})
test('two attendance desks and intake operators can progress concurrently without signing in or approving a person twice', (t) => {
  const { send, owner, issue, member } = setup(t, true)
  const a = member('甲排班', 'planner').session,
    b = member('乙排班', 'planner').session
  const desk = member('人工岗', 'desk').session
  const intake = issue('自主入口', 'intake')
  const reviewer = member('核时员', 'reviewer').session
  send(
    a,
    apply(rev, {
      type: 'add',
      source: 'desk',
      batchId: 2,
      kind: 'volunteers',
      values: { code: 'V3', name: '小云', skills: '巡护' },
    }),
  )
  const version = send(a, apply(rev + 1, { type: 'assignShift', batchId: 2, shiftId: 1, person: 2 }))
    .view.revision
  const attendance = (type, person) => ({
    batchId: 2,
    type,
    person,
    shiftId: 1,
    ...(type === 'approve' ? { minutes: 80 } : {}),
  })
  send(a, apply(version, attendance('checkin', 1)))
  send(intake, apply(null, { type: 'submit', values: { area: '东队', reference: '远方' } }))
  send(
    desk,
    apply(version, {
      type: 'add',
      batchId: 2,
      kind: 'demands',
      source: 'phone',
      confirmed: true,
      values: person('丁'),
    }),
  )
  const checked = send(b, apply(version, attendance('checkin', 2))).view.revision
  assert.equal(checked, version + 4)
  denial(() => send(a, apply(version, attendance('checkin', 2))), 'STALE')
  send(reviewer, apply(checked, attendance('approve', 1)))
  send(reviewer, apply(checked, attendance('approve', 2)))
  denial(() => send(reviewer, apply(checked, attendance('approve', 1))), 'STALE')
  const { project } = owner({ op: 'view' }).view
  assert.deepEqual(manifest(project).totals.minutes, 205)
  assert.equal(project.batches[1].demands.length, 5)
  owner(
    apply(project.revision, {
      type: 'correctAttendance',
      batchId: 2,
      shiftId: 1,
      person: 1,
      reason: '应为 60 分钟',
    }),
  )
  denial(() => send(reviewer, apply(checked, attendance('approve', 1))), 'STALE')
})
test('handover only moves the old worker’s unfinished tasks in one area and retains issue history after revocation', (t) => {
  const { send, owner, issue, member } = setup(t)
  const old = issue('早班', 'worker')
  const next = member('晚班', 'worker').session
  const west = issue('西线', 'worker', { area: '西队' })
  issue('尚未加入', 'worker', { member: true, days: 2 })
  const desk = member('登记', 'desk').session
  const act = (key, data) => send(key, apply(owner({ op: 'view' }).view.project.revision, data))
  for (const id of [1, 2]) act(old, { type: 'claim', id })
  act(old, { type: 'progress', id: 1, stage: 'done' })
  act(old, { type: 'progress', id: 2, stage: 'issue', note: '需要联系陪同人' })
  act(west, { type: 'claim', id: 3 })
  const view = owner({ op: 'view' }).view
  const links = view.links
  owner({ op: 'revoke', data: { id: links.find((g) => g.actor === '早班').id } })
  const cmd = { type: 'handover', batchId: 2, from: '早班', area: '东队', owner: '晚班' }
  denial(() => act(desk, cmd), 'ACCESS')
  denial(() => act(next, cmd), 'ACCESS')
  for (const actor of ['尚未加入', '西线', '登记'])
    denial(() => owner(apply(view.project.revision, { ...cmd, owner: actor })), 'AREA')
  const moved = owner(apply(view.project.revision, cmd)).view.project
  const rows = moved.batches[1].demands
  assert.deepEqual(
    rows.map((row) => row.task.owner),
    ['早班', '晚班', '西线'],
  )
  assert.deepEqual(rows[1].task.delivery, view.project.batches[1].demands[1].task.delivery)
  assert.equal(send(next).view.rows[0].note, '需要联系陪同人')
  assert.match(moved.audit.at(-1).message, /早班.*晚班/)
  owner(apply(moved.revision, { ...cmd, from: '晚班', owner: '' }))
  assert.equal(send(next).view.rows[0].mine, false)
  assert.doesNotMatch(JSON.stringify(send(next).view), /需要联系陪同人|服务对象/)
})
test('two administrators cannot apply an old form to a replacement at the same revision or overwrite a newer permission', (t) => {
  const { owner, send } = setup(t, true)
  const login = owner({ op: 'signin' })
  const admin = (body) => send(login.result.session, body)
  owner({ op: 'rollback', revision: rev, cursor: login.cursor })
  owner({ op: 'install', data: { ...initial, id: 'replacement_04' } })
  const stale = { cursor: login.cursor }
  denial(() => admin({ ...invite('旧入口', 'observer'), ...stale }), 'STALE')
  denial(
    () => admin({ ...apply(rev, { type: 'assign', batchId: 2, id: 1, owner: '旧班长' }), ...stale }),
    'STALE',
  )
  const current = admin({ op: 'view' })
  const invitee = admin({
    ...invite('轮岗甲', 'worker', { member: true, days: 2 }),
    cursor: current.cursor,
  })
  const person = send(invitee.result.secret, { op: 'activate' }).result
  const prior = admin({ op: 'view' })
  const id = invitee.result.id
  owner({ op: 'revise', data: { id, role: 'observer', batchId: 1 } })
  denial(
    () => admin({ op: 'revise', cursor: prior.cursor, data: { id, role: 'planner', batchId: 2 } }),
    'STALE',
  )
  denial(
    () => admin({ op: 'pause', cursor: prior.cursor, revision: rev, data: { to: 'offline' } }),
    'STALE',
  )
  denial(() => send(person.session), 'AUTH')
  const view = send(person.secret, { op: 'signin' }).view
  assert.equal(view.role, 'observer')
  assert.equal(view.batchId, 1)
  assert.equal(admin({ op: 'view' }).view.project.revision, rev)
})
test('two servers share committed revisions, send only changed rows to admins and fall back after a cutover', (t) => {
  const { advance } = require('../core/work/delta')
  const { owner, send, issue, admin, filename } = setup(t, true)
  const key = issue('值守一组', 'worker')
  const start = owner({ op: 'view' })
  const base = start.view.project
  const baseline = { id: base.id, revision: base.revision, cursor: start.cursor }
  assert.ok(Object.isFrozen(base.batches[1].demands[0]))
  denial(() => send(key, { op: 'view', baseline }), 'ACCESS')
  send(key, apply(rev, { type: 'claim', id: 1 }))
  const changed = owner({ op: 'view', baseline }).view
  assert.ok(!changed.project)
  assert.equal(changed.delta.audit.length, 1)
  assert.equal(changed.delta.batches.length, 1)
  assert.deepEqual(
    changed.delta.batches[0].rows.map((r) => r.id),
    [1],
  )
  assert.doesNotMatch(JSON.stringify(changed.delta), /机密|服务对象乙|旧工时/)
  assert.deepEqual(advance(base, changed.delta), send(admin).view.project)
  const add = apply(rev + 1, {
    type: 'add',
    batchId: 2,
    kind: 'demands',
    source: 'desk',
    values: person('戊'),
  })
  const added = owner({ ...add, baseline })
  assert.deepEqual(advance(base, added.view.delta), send(admin).view.project)
  assert.equal(owner(add).result.replayed, true)
  const batch = owner({
    ...apply(rev + 2, { type: 'batch', name: '周三', plan: defaults('family') }),
    baseline,
  })
  assert.deepEqual(advance(base, batch.view.delta), send(admin).view.project)
  const before = send(admin)
  const other = new DatabaseSync(filename)
  other.exec(
    "CREATE TRIGGER reject_receipt BEFORE INSERT ON receipts BEGIN SELECT RAISE(ABORT, 'fixture rollback'); END;",
  )
  assert.throws(
    () => owner(apply(rev + 3, { type: 'assign', batchId: 2, id: 2, owner: '甲' })),
    /fixture rollback/,
  )
  assert.deepEqual(owner({ op: 'view' }).view.project, before.view.project)
  other.exec('DROP TRIGGER reject_receipt')
  other.close()
  owner({ op: 'pause', revision: rev + 3, data: { to: 'offline' } })
  const response = owner({ op: 'view', baseline })
  assert.deepEqual(response.view.project, before.view.project)
  assert.ok(!response.view.delta)
})
test('server requires separate personal grants, rechecks staff on a stale public form and leaves previous rows in place', (t) => {
  const { owner, send, issue, member } = setup(t, true)
  const plan = { ...defaults('individual'), opening: 'dual' }
  owner(apply(rev, { type: 'configure', plan, batchId: 2, name: '双人确认' }))
  const form = issue('入口', 'intake')
  const submit = () =>
    send(form, apply(1, { type: 'submit', values: { reference: '新申请', area: '东队' } }))
  const confirm = (step) => ({ type: 'confirmOpening', step, batchId: 2 })
  assert.equal(send(form).view.open, false)
  denial(submit, 'WINDOW')
  denial(() => issue('临时', 'leader'), 'ACCESS')
  denial(() => owner(apply(rev + 1, confirm('leader'))), 'ACCESS')
  const lead = member('甲领队', 'leader').session,
    publisher = member('乙转发', 'publisher').session
  denial(() => send(lead, apply(rev + 1, confirm('publisher'))), 'ACCESS')
  send(lead, apply(rev + 1, confirm('leader')))
  denial(submit, 'WINDOW')
  send(publisher, apply(rev + 2, confirm('publisher')))
  assert.equal(send(form).view.open, true)
  submit()
  owner(apply(rev + 4, { type: 'removeShift', batchId: 2, shiftId: 1, person: 1 }))
  assert.equal(send(form).view.open, false)
  denial(submit, 'WINDOW')
  assert.equal(owner({ op: 'view' }).view.project.batches[1].demands.length, 4)
})
test('a repeated spreadsheet does not consume an operation or refresh every session, and a mixed retry preserves the job', (t) => {
  const { owner, send, member } = setup(t)
  const key = member('录入员', 'desk').session
  const input = (revision, values) =>
    apply(revision, {
      type: 'import',
      batchId: 2,
      kind: 'demands',
      rows: values.map((values) => ({ values })),
    })
  const row = person('新甲')
  const added = send(key, input(rev, [row]))
  const noop = send(key, input(rev + 1, [row]))
  assert.equal(noop.result.noChange, true)
  assert.equal(noop.cursor, added.cursor)
  assert.equal(noop.view.revision, rev + 1)
  owner(apply(rev + 1, { type: 'assign', id: 4, owner: '专员', batchId: 2 }))
  const mixed = input(rev + 2, [row, { ...row, reference: '其他人' }, person('新乙')])
  assert.deepEqual(send(key, mixed).result.imported, { added: 1, unchanged: 1, conflicts: 1 })
  assert.equal(send(key, mixed).result.replayed, true)
  const after = owner({ op: 'view' }).view.project.batches[1].demands
  assert.equal(after[3].task.owner, '专员')
  assert.equal(after[3].values.reference, row.reference)
  assert.equal(after.length, 5)
})
