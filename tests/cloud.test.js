const { test } = require('node:test')
const assert = require('node:assert/strict')
const { defaults, fixture, NOW } = require('./fixture')
const { handler, accountId, MAX_BYTES } = require('../cloudfunctions/volunkit/service')
const { copy } = require('../core/validate')
const APPID = 'test-app'

// Optimistic transactions: repeat a callback whenever another request committed
// between read and write. An exception discards the uncommitted candidate.
function cloudFixture(initial = null) {
  let data = initial ? { appId: APPID, state: initial } : null,
    version = 0,
    retries = 0
  const config = defaults()
  let now = NOW
  const doc = (value, set) => ({
    collection(name) {
      assert.equal(name, 'volunkit')
      return {
        doc(id) {
          assert.equal(id, 'deployment')
          return { get: async () => ({ data: copy(value) }), set: async (input) => set(input.data) }
        },
      }
    },
  })
  const db = {
    collection: (name) => doc(data).collection(name),
    async runTransaction(work) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const before = version
        let write
        const result = await work(
          doc(data, (value) => {
            write = value
          }),
        )
        if (before !== version) {
          retries++
          continue
        }
        if (write) {
          data = write
          version++
        }
        return result
      }
      throw Object.assign(new Error('transaction exhausted'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
    },
  }
  function call(id, input, appId = APPID) {
    return handler({
      db,
      appId: APPID,
      config,
      adminIds: [accountId(APPID, 'operator')],
      getContext: () => ({ APPID: appId, OPENID: id }),
      clock: () => now,
    })(input)
  }
  return {
    call,
    retries: () => retries,
    data: () => data,
    clock: (t) => {
      now = t
    },
    db,
  }
}

test('50 households compete for the last place, retry, release and reuse it atomically', async () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token, 'first', { adults: 1, children: 7 })
  const cloud = cloudFixture(f.state())
  const contenders = Array.from({ length: 50 }, (_, i) => 'family-' + i)
  const book = (id, requestId = 'booking-1') =>
    cloud.call(id, {
      type: 'book',
      eventId: f.family,
      token,
      name: id,
      adults: 1,
      children: 1,
      requestId,
    })
  const replies = await Promise.all(contenders.map((id) => book(id)))
  assert.equal(cloud.retries(), 49)
  assert.equal(replies.filter((r) => r.ok).length, 1)
  assert.equal(replies.filter((r) => !r.ok && r.code === 'FULL').length, 49)
  const winner = contenders[replies.findIndex((r) => r.ok)]
  const next = contenders.find((id) => id !== winner)
  assert.equal((await book(winner)).replayed, true)
  assert.equal((await book(winner, 'booking-2')).code, 'DUPLICATE')
  const saved = cloud.data().state.events.find((e) => e.id === f.family)
  assert.equal(saved.shift.bookings.length, 2)
  assert.equal(
    saved.shift.bookings.reduce((sum, b) => sum + b.children, 0),
    8,
  )
  const release = { type: 'release', eventId: f.family, requestId: 'release-1' }
  assert.equal((await cloud.call(winner, release)).ok, true)
  assert.equal((await book(next, 'booking-2')).ok, true)
  assert.equal((await cloud.call(winner, release)).replayed, true)
  assert.equal((await book(winner, 'booking-3')).code, 'FULL')
  const bookings = cloud.data().state.events.find((e) => e.id === f.family).shift.bookings
  assert.equal(bookings.filter((b) => b.status === 'cancelled').length, 1)
  assert.equal(
    bookings.filter((b) => b.status === 'confirmed').reduce((n, b) => n + b.children, 0),
    8,
  )
})

test('cloud identity, owner powers, administrative review and idempotency never trust client fields', async () => {
  const cloud = cloudFixture()
  const call = cloud.call
  assert.equal((await call('', { type: 'view' })).code, 'AUTH')
  assert.equal((await call('guest', { type: 'view' }, 'wrong-app')).code, 'AUTH')
  const real = 'real-open-id-placeholder'
  const a = await call(real, { type: 'view' })
  assert.equal(a.view.me.admin, false)
  assert.equal((await call(real, { type: 'view', admin: true })).code, 'INVALID')
  assert.equal((await call(real, { type: 'view', demo: true })).code, 'INVALID')
  const body = { type: 'apply', name: '申请者', requestId: 'applying' }
  const [first, second] = await Promise.all([call(real, body), call(real, body)])
  assert.equal(first.ok, true)
  assert.equal(second.replayed, true)
  assert.ok(!JSON.stringify(cloud.data()).includes(real))
  const member = {
    type: 'member',
    userId: a.view.me.id,
    roles: ['owner'],
    qualifications: { trained: null },
    status: 'active',
    requestId: 'activate',
  }
  assert.equal((await call(real, member)).code, 'FORBIDDEN')
  assert.equal((await call('operator', member)).ok, true)
  const form = {
    type: 'create',
    templateId: 'family_tour',
    title: '家庭体验',
    location: '中庭',
    start: '2027-04-10 09:00',
    requestId: 'create-1',
    overrides: { minimum: 1 },
  }
  const { eventId } = await call(real, form)
  assert.ok(eventId)
  const review = { type: 'review', accept: true, eventId, requestId: 'review-1' }
  assert.equal((await call(real, review)).code, 'FORBIDDEN')
  assert.equal((await call('operator', review)).ok, true)
  assert.equal((await call('worker', body)).ok, true)
  await call('operator', {
    ...member,
    userId: accountId(APPID, 'worker'),
    roles: [],
    requestId: 'activate2',
  })
  const op = (type, user, fields = {}) =>
    call(user, { type, eventId, requestId: 'request-' + type, ...fields })
  assert.equal((await op('enroll', 'worker')).ok, true)
  assert.equal((await op('start', real)).code, 'EARLY')
  cloud.clock(Date.parse('2027-04-10T08:30:00+08:00'))
  const result = await op('start', real)
  const code = result.view.events[0].checkin.code
  assert.match(code, /^\d{6}$/)
  assert.equal((await call('worker', { type: 'view' })).view.events[0].checkin, undefined)
  assert.equal((await op('checkin', 'worker', { code: '000000' })).code, 'WRONG_CODE')
  assert.equal((await op('checkin', 'worker', { code, requestId: 'request-checkin-2' })).ok, true)
})

test('storage errors and deployment mismatches are fail-closed and redact internals', async () => {
  const cloud = cloudFixture()
  cloud.db.collection = () => {
    throw new Error('sensitive database diagnostics')
  }
  const result = await cloud.call('someone', { type: 'view' })
  assert.equal(result.code, 'STORAGE')
  assert.ok(!JSON.stringify(result).includes('sensitive'))
  const f = fixture()
  const bad = { ...f.state(), teamKey: 'wrong' }
  assert.equal((await cloudFixture(bad).call('worker', { type: 'view' })).code, 'DEPLOYMENT')
})

test('pilot size guard rejects before writing', async () => {
  const f = fixture()
  f.state().audit.push({ type: 'test', detail: 'x'.repeat(MAX_BYTES) })
  const cloud = cloudFixture(f.state())
  const result = await cloud.call('someone', { type: 'apply', name: '青禾', requestId: 'register' })
  assert.equal(result.code, 'LIMIT')
  assert.equal(cloud.data().state.revision, f.state().revision)
})

test('only administrators see pilot storage usage, with a warning before reaching the limit', async () => {
  const f = fixture()
  f.state().audit.push({ type: 'test', detail: 'x'.repeat(Math.ceil(MAX_BYTES * 0.71)) })
  const cloud = cloudFixture(f.state())
  const { view } = await cloud.call('operator', { type: 'view' })
  assert.equal(view.storage.warning, true)
  assert.ok(view.storage.usedKiB >= (0.7 * MAX_BYTES) / 1024)
  assert.equal(view.storage.limitKiB, MAX_BYTES / 1024)
  assert.equal((await cloud.call('reader', { type: 'view' })).view.storage, undefined)
  const first = await cloudFixture().call('operator', { type: 'view' })
  assert.equal(first.view.storage.warning, false)
})

test('a read-only visitor cannot grow storage by marking an empty inbox as read', async () => {
  const cloud = cloudFixture()
  const result = await cloud.call('visitor', { type: 'read', requestId: 'read-inbox' })
  assert.equal(result.ok, true)
  assert.equal(cloud.data(), null)
  assert.equal(
    (
      await cloud.call('visitor', {
        type: 'apply',
        name: '青禾',
        eventId: 'other',
        requestId: 'apply-bad',
      })
    ).code,
    'INVALID',
  )
  assert.equal(cloud.data(), null)
})

test('500-row handoff keeps the active queue and exceptions through SQLite, WeChat and a new offline session', async (t) => {
  const { create, change } = require('../core/work/project')
  const { defaults: planFor, table } = require('../core/work/plan')
  const { restore } = require('../core/work/portable')
  const { inspect } = require('../core/work/inspect')
  const { ledger } = require('../core/work/shifts')
  const { delimited, mapRows } = require('../io/tables')
  const { store, random } = require('../server/store')
  const plan = planFor('materials')
  const ctx = { actor: '筹备组', now: NOW }
  const team = defaults().team
  const p = create(
    {
      id: 'trial_500',
      team: team.brand.team,
      teamKey: team.key,
      color: team.theme.primary,
      title: '交接演练',
      name: '第一批',
      plan,
    },
    ctx,
  )
  const data = ['明细编号,楼栋,房号,套餐,份数,提交人代号,通知对象代号,确认人代号']
  for (let i = 1; i <= 500; ++i) {
    const area = i % 50 === 0 ? '商务楼7层701室' : 1 + (i % 10) + '栋'
    data.push(
      [
        'T' + i,
        area,
        1000 + i,
        i % 2 ? '教具' : '文具',
        1 + (i % 2),
        '帮办' + i,
        '联络' + i,
        '确认' + i,
      ].join(','),
    )
  }
  const rows = mapRows(delimited(data.join('\n')), table(plan, 'demands'))
  const intake = change(p, { type: 'import', batchId: 1, kind: 'demands', rows }, ctx)
  const offline = change(
    intake,
    {
      type: 'add',
      batchId: 1,
      kind: 'hours',
      source: 'paper',
      values: {
        code: 'H1',
        member: '轮值甲',
        checkin: '2026-01-01 09:00',
        minutes: '105',
        reviewer: '负责人',
      },
    },
    ctx,
  )
  function tally(project) {
    const b = project.batches[0],
      r = inspect(b)
    return [r.ready.length, r.issues.length, r.units, r.done, r.open, ledger(b).minutes]
  }
  assert.deepEqual(tally(offline), [490, 10, 740, 0, 0, 105])

  const admin = random(),
    db = store(':memory:', admin, () => NOW)
  t.after(() => db.close())
  db.operate(admin, { op: 'install', data: copy(offline) })
  const assignment = { batchId: 1, actor: '协作甲', area: '2号楼' }
  const secret = db.operate(admin, { op: 'issue', data: { role: 'worker', hours: 2, ...assignment } })
    .result.secret
  db.operate(secret, {
    op: 'apply',
    revision: offline.revision,
    requestId: 'webclaim',
    data: { type: 'claim', id: 1 },
  })
  db.operate(secret, {
    op: 'apply',
    revision: offline.revision + 1,
    requestId: 'webissue',
    data: { type: 'progress', id: 1, stage: 'issue', note: '暂时未领取' },
  })
  const web = db.operate(admin, { op: 'view' }).view.project
  assert.deepEqual(tally(web), [490, 10, 740, 0, 1, 105])

  const cloud = cloudFixture()
  const send = async (actor, type, fields = {}) => {
    const readonly = ['workspaceExport', 'workspaceView'].includes(type)
    const result = await cloud.call(actor, {
      type,
      ...fields,
      ...(readonly ? {} : { requestId: 'try_' + type }),
    })
    assert.equal(result.ok, true, result.code)
    return result
  }
  await send('operator', 'workspaceInstall', { project: web })
  const userId = (await send('staff', 'apply', { name: '轮值' })).view.me.id
  await send('operator', 'member', { userId, status: 'active', roles: [], qualifications: {} })
  assert.equal((await cloud.call('staff', { type: 'workspaceView' })).code, 'FORBIDDEN')
  await send('operator', 'workspaceGrant', {
    userId,
    role: 'worker',
    bind: true,
    accessVersion: cloud.data().state.workspace.accessVersion,
    revision: web.revision,
    ...assignment,
  })
  const w = (await send('staff', 'workspaceView')).workspace
  assert.equal(w.rows.length, 50)
  assert.equal(w.rows.filter((r) => r.reference).length, 1)
  assert.equal(w.rows[0].note, '暂时未领取')
  assert.equal(w.rows[0].notify, '联络1')
  await send('staff', 'workspaceAct', {
    epoch: w.epoch,
    revision: w.revision,
    operation: { type: 'progress', stage: 'done', id: 1, confirmedBy: '确认1', received: 2 },
  })
  const returned = restore((await send('operator', 'workspaceExport')).project)
  assert.equal(returned.id, p.id)
  assert.deepEqual(tally(returned), [490, 10, 740, 1, 0, 105])
  assert.equal(returned.batches[0].demands[49].values.area, '商务楼7层701室')
  assert.ok(!JSON.stringify(returned).includes(userId) && !JSON.stringify(returned).includes(secret))
})
test('30 simultaneous household bookings for 30 seats recover from a three-attempt backend', async () => {
  const f = fixture(),
    token = f.open()
  const capacity = f.state().events.find((e) => e.id === f.family).rules.audience.capacity
  Object.assign(capacity, { children: 30, people: 60 })
  const c = cloudFixture(f.state())
  const replies = await Promise.all(
    Array.from({ length: 30 }, (_, i) =>
      c.call('family-' + i, {
        type: 'book',
        eventId: f.family,
        token,
        name: '家庭' + i,
        adults: 1,
        children: 1,
        requestId: 'book_once',
      }),
    ),
  )
  assert.ok(c.retries() > 30)
  assert.deepEqual(
    replies.filter((r) => !r.ok).map((r) => r.code),
    [],
  )
  const saved = c.data().state.events.find((e) => e.id === f.family)
  assert.equal(new Set(saved.shift.bookings.map((b) => b.userId)).size, 30)
  assert.equal(saved.shift.bookings.length, 30)
})
test('conflict retry budget is explicit, bounded and never treats other database failures as BUSY', async () => {
  const c = cloudFixture()
  const attempts = []
  c.db.runTransaction = async (_, limit) => {
    attempts.push(limit)
    throw Object.assign(new Error('private data'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
  }
  const cmd = { type: 'apply', name: '明月', requestId: 'join_once' }
  assert.equal((await c.call('x', cmd)).code, 'BUSY')
  assert.ok(attempts.length > 1 && attempts.length <= 3)
  assert.ok(attempts.every((t) => Number.isInteger(t) && t > 3))
  c.db.runTransaction = async () => {
    attempts.push(0)
    throw Error('private data')
  }
  const previous = attempts.length
  assert.equal((await c.call('x', cmd)).code, 'STORAGE')
  assert.equal(attempts.length, previous + 1)
  assert.equal(c.data(), null)
})
test('at 90% new reservations and applications stop but release, check-in, settlement and closing remain writable', async () => {
  const f = fixture(),
    token = f.open()
  f.reserve(token, 'family')
  const id = (name) => accountId(APPID, name)
  const state = JSON.parse(
    JSON.stringify(f.state(), (k, v) =>
      ['id', 'userId', 'ownerId', 'actorId', 'by', 'to'].includes(k) &&
      ['owner', 'member', 'family'].includes(v)
        ? id(v)
        : v,
    ),
  )

  state.padding = 'x'.repeat(Math.floor(MAX_BYTES * 0.9) - JSON.stringify(state).length)
  const c = cloudFixture(state)
  const act = (actor, type, other = {}) =>
    c.call(actor, { type, eventId: f.family, requestId: 'request-' + type, ...other })
  assert.equal(
    (await c.call('x', { type: 'apply', name: '明月', requestId: 'join-once' })).code,
    'LIMIT',
  )
  assert.equal((await act('x', 'book', { token, name: '家庭', adults: 1, children: 1 })).code, 'LIMIT')
  assert.equal(
    (
      await c.call('owner', {
        type: 'create',
        templateId: 'family_tour',
        start: '2027-04-10 09:00',
        title: '活动',
        location: '南门',
        requestId: 'create-new',
      })
    ).code,
    'LIMIT',
  )
  assert.ok((await act('family', 'release')).ok)
  c.clock(state.events.find((e) => e.id === f.family).startsAt)
  const start = await act('owner', 'start')
  assert.ok(start.ok, start.message)
  const code = start.view.events.find((e) => e.id === f.family).checkin.code
  assert.ok((await act('member', 'checkin', { code })).ok)
  for (const userId of ['a', 'b'])
    assert.ok(
      (
        await act('owner', 'backfill', {
          userId,
          actual: require('../core/validate').localTime(
            state.events.find((e) => e.id === f.family).startsAt,
          ),
          reason: '纸质名单',
          requestId: 'paper-name-' + userId,
        })
      ).ok,
    )
  assert.ok((await act('owner', 'begin')).ok)
  assert.ok((await act('owner', 'settle', { userId: id('member'), minutes: 80 })).ok)
  assert.ok((await act('owner', 'close')).ok)
  assert.equal(c.data().state.records[0].minutes, 80)
  assert.ok((await c.call('operator', { type: 'view' })).view.storage.reserved)
})
test('cloud failure diagnostics only include recognized operations, categories and codes', async () => {
  const logs = []
  const main = handler({
    db: {
      collection() {
        throw new Error('confidential value')
      },
    },
    appId: APPID,
    adminIds: [],
    config: defaults(),
    getContext: () => ({ APPID, OPENID: 'private actor' }),
    log: (item) => logs.push(item),
  })
  assert.equal((await main({ type: 'view' })).code, 'STORAGE')
  assert.equal((await main({ type: 'private actor' })).code, 'STORAGE')
  assert.deepEqual(logs, [
    { name: 'Error', operation: 'view', code: 'STORAGE' },
    { name: 'TypeError', operation: 'unknown', code: 'STORAGE' },
  ])
})
