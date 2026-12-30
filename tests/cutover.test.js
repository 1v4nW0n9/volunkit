const test = require('node:test')
const assert = require('node:assert/strict')
const { defaults, NOW } = require('./fixture')
const { copy } = require('../core/validate')
const { readOnly } = require('../core/operations')
const { create, change } = require('../core/work/project')
const { defaults: plan } = require('../core/work/plan')
const transfer = require('../core/work/transfer')
const { store, random } = require('../server/store')
const { handler, accountId, MAX_BYTES, PROJECT_LIMIT } = require('../cloudfunctions/volunkit/service')
const { sha256, sizeOf } = require('../cloudfunctions/volunkit/storage')

const ctx = { now: NOW, actor: '登记甲' }
const config = defaults()
const appId = 'cloud-cutover'
const who = (id) => accountId(appId, id)
const sample = (count = 4) => {
  let p = create(
    {
      id: 'cutover_demo',
      title: '守护河流',
      name: '自然课堂',
      color: '#116654',
      team: '独立小队',
      teamKey: config.team.key,
      plan: plan('family'),
    },
    ctx,
  )
  const rows = Array.from({ length: count }, (_, i) => ({
    line: i + 2,
    values: {
      code: 'F' + (i + 1),
      area: '北组',
      reference: '林间家庭' + (i + 1),
      adults: '1',
      children: '2',
      requester: '代办' + (i + 1) + '甲'.repeat(35),
      beneficiary: '家长' + (i + 1) + '乙'.repeat(35),
      notify: '陪同' + (i + 1) + '丙'.repeat(35),
      confirmer: '接送' + (i + 1) + '丁'.repeat(35),
    },
  }))
  p = change(p, { type: 'import', batchId: 1, kind: 'demands', rows }, ctx)
  for (const entry of [
    {
      type: 'add',
      source: 'paper',
      kind: 'volunteers',
      values: { code: 'M001', name: '阿希', skills: '基础培训' },
    },
    {
      type: 'addShift',
      shift: {
        role: '讲解',
        area: '北组',
        requires: '基础培训',
        start: '2027-04-06 09:00',
        minutes: 120,
        minimum: 1,
        maximum: 1,
      },
    },
    { type: 'schedule' },
  ])
    p = change(p, { ...entry, batchId: 1 }, ctx)
  return p
}
// Optimistic multi-document transaction fixture. Deliberately fail one write
// after earlier chunks have been staged and retry conflicting transactions.
function cloud() {
  let records = new Map(),
    seq = 0,
    now = NOW,
    version = 0,
    retries = 0,
    fail = ''
  let onChunk
  const hits = []
  const docs = (map) => ({
    collection(name) {
      assert.equal(name, 'volunkit')
      return {
        where: (match) => ({
          remove: async () => {
            for (const [id, d] of map)
              if (Object.entries(match).every(([k, v]) => d[k] === v)) map.delete(id)
          },
        }),
        doc(id) {
          return {
            get: async () => {
              hits.push('get:' + id)
              if (onChunk && id.startsWith('project_live_')) {
                const next = onChunk
                onChunk = null
                await next()
                return { data: copy(records.get(id) || null) }
              }
              return { data: copy(map.get(id) || null) }
            },
            set: async ({ data }) => {
              hits.push('set:' + id)
              if (fail === id) throw Error('private data')
              assert.ok(sizeOf(data) <= MAX_BYTES)
              map.set(id, copy(data))
            },
            remove: async () => map.delete(id),
          }
        },
      }
    },
  })
  const db = {
    collection: (name) => docs(records).collection(name),
    async runTransaction(work) {
      for (let attempt = 0; attempt < 3; ++attempt) {
        const before = version
        const batch = new Map(records)
        const result = await work(docs(batch))
        if (before !== version) {
          retries++
          continue
        }
        records = batch
        version++
        return result
      }
      throw Object.assign(new Error('transaction exhausted'), { code: 'DATABASE_TRANSACTION_CONFLICT' })
    },
  }
  async function send(id, type, fields = {}) {
    const call = handler({
      db,
      appId,
      config,
      getContext: () => ({ APPID: appId, OPENID: id }),
      adminIds: [who('admin'), who('secondAdmin')],
      clock: () => now,
    })
    return call({
      type,
      ...(!readOnly(type) && !type.startsWith('file') ? { requestId: 'operation_' + ++seq } : {}),
      ...fields,
    })
  }
  async function ok(id, type, fields = {}) {
    const r = await send(id, type, fields)
    assert.equal(r.ok, true, type + ' ' + (r.message || r.code))
    return r
  }
  const admin = (type, fields) => {
    const guarded = [
      'workspaceGrant',
      'workspaceRevoke',
      'workspaceHandover',
      'workspacePause',
    ].includes(type)
    return ok(
      'admin',
      type,
      guarded
        ? { accessVersion: records.get('deployment')?.state.workspace?.accessVersion || 0, ...fields }
        : fields,
    )
  }
  async function enroll(actor, name) {
    await ok(actor, 'apply', { name })
    await admin('member', { userId: who(actor), roles: [], status: 'active', qualifications: {} })
  }
  function grant(id, role, actor, other = {}) {
    return admin('workspaceGrant', { role, userId: who(id), area: '北组', batchId: 1, actor, ...other })
  }
  return {
    send,
    ok,
    admin,
    enroll,
    grant,
    onChunk: (fn) => {
      onChunk = fn
    },
    hits,
    docs: () => records,
    fail: (id) => {
      fail = id
    },
    tick: (hours) => {
      now += hours * 3600000
    },
    retries: () => retries,
  }
}
const act = (view, operation, rest = {}) => ({
  epoch: view.epoch,
  revision: view.revision,
  operation,
  ...rest,
})
function pack(project, history, from, to) {
  const hop = transfer.checkpoint(project, history, { id: random(), at: NOW, from, to })
  return transfer.seal(transfer.outgoing(project, history, hop), sha256)
}

test('WeChat roles separate attendance, review and totals, reauthorize old commands and refuse a different retry payload', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample() })
  for (const [id, role, name] of [
    ['host', 'planner', '小草'],
    ['lead', 'reviewer', '小舟'],
    ['guest', 'observer', '观察岗'],
  ]) {
    await c.enroll(id, name)
    await c.grant(id, role, name, { hours: 2 })
  }
  const initial = (await c.ok('host', 'workspaceView')).workspace
  const guest = (await c.ok('guest', 'workspaceView')).workspace
  assert.doesNotMatch(JSON.stringify(initial), /基础培训|林间家庭|代办|陪同/)
  assert.doesNotMatch(JSON.stringify(guest), /M001|阿希|林间家庭|接送/)
  const check = { type: 'checkin', shiftId: 1, person: 1 }
  const approve = { ...check, type: 'approve', minutes: 105 }
  assert.equal((await c.send('host', 'workspaceAct', act(initial, approve))).code, 'ACCESS')
  assert.equal((await c.send('guest', 'workspaceAct', act(guest, check))).code, 'ACCESS')
  const payload = act(initial, check, { requestId: 'checking_id' })
  const result = await c.ok('host', 'workspaceAct', payload)
  assert.equal(result.workspace.rows[0].checkedAt, NOW)
  assert.equal((await c.ok('host', 'workspaceAct', payload)).replayed, true)
  assert.equal((await c.send('host', 'workspaceAct', { ...payload, operation: approve })).code, 'REPLAY')
  const lead = (await c.ok('lead', 'workspaceView')).workspace
  const { accessVersion } = (await c.admin('workspaceView')).workspace
  assert.equal(lead.rows[0].minutes, null)
  await c.ok('lead', 'workspaceAct', act(lead, approve))
  assert.equal((await c.ok('guest', 'workspaceView')).workspace.totals.minutes, 105)
  await c.grant('host', 'worker', '小草', { hours: 1 })
  assert.equal(
    (await c.send('admin', 'workspaceRevoke', { userId: who('host'), accessVersion })).code,
    'STALE',
  )
  assert.equal((await c.ok('host', 'workspaceView')).workspace.role, 'worker')
  assert.equal((await c.send('host', 'workspaceAct', payload)).code, 'STALE')
  assert.equal(
    (await c.send('host', 'workspaceAct', act(initial, { type: 'claim', id: 1 }))).code,
    'STALE',
  )
  c.tick(1)
  assert.equal((await c.send('host', 'workspaceView')).code, 'FORBIDDEN')
  assert.equal((await c.ok('host', 'view')).view.canWork, false)
  assert.equal((await c.send('host', 'workspaceAct', payload)).code, 'FORBIDDEN')
  assert.equal((await c.send('guest', 'workspacePause', { revision: 1, to: 'web' })).code, 'FORBIDDEN')
})
test('concurrent native workers claim separately, see a single winner on the same task and cannot follow across scopes', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample(124) })
  for (const id of ['one', 'two']) {
    await c.enroll(id, id)
    await c.grant(id, 'worker', id)
  }
  const read = async (id, page = 0) => (await c.ok(id, 'workspaceView', { page })).workspace
  const first = await read('one'),
    second = await read('two')
  assert.deepEqual([first.total, first.pages, first.rows.length], [124, 3, 60])
  assert.equal((await read('two', 2)).rows.length, 4)
  const claim = (user, v, id) => c.send(user, 'workspaceAct', act(v, { type: 'claim', id }))
  const claims = await Promise.all([claim('one', first, 1), claim('two', second, 2)])
  assert.ok(claims.every((r) => r.ok))
  const now = [await read('one'), await read('two')]
  const race = await Promise.all([claim('one', now[0], 3), claim('two', now[1], 3)])
  assert.equal(race.filter((r) => r.ok).length, 1)
  assert.equal(race.filter((r) => r.code === 'STALE').length, 1)
  assert.ok(c.retries() >= 2)
  await c.admin('workspaceRevoke', { userId: who('one') })
  assert.equal((await c.send('one', 'workspaceView')).code, 'FORBIDDEN')
})
test('web → WeChat → offline → WeChat → web preserves the same project and leaves every device grant behind', async (t) => {
  const c = cloud()
  const key = random()
  const db = store(':memory:', key, () => NOW)
  t.after(() => db.close())
  const owner = (body) => db.operate(key, body)
  const p = sample()
  owner({ op: 'install', data: p })
  const link = owner({
    op: 'issue',
    data: { actor: '网页执行', role: 'worker', batchId: 1, area: '北组', hours: 6 },
  }).result.secret
  owner({ op: 'pause', revision: p.revision, data: { to: 'wechat' } })
  const file = owner({ op: 'download' }).result.file
  const damaged = copy(file)
  damaged.project.title = '改动'
  assert.equal((await c.send('admin', 'workspaceInstall', { project: damaged })).code, 'CHECKSUM')
  const preview = await c.admin('workspacePreview', { project: file })
  assert.equal(preview.manifest.totals.units, 12)
  assert.equal(c.docs().size, 0)
  const first = (await c.admin('workspaceInstall', { project: file })).workspace
  assert.ok(first.undo)
  assert.equal(first.grants.length, 0)
  assert.equal((await c.admin('workspaceUndo', { key: first.undo })).workspace.installed, false)
  await c.admin('workspaceInstall', { project: file })
  await c.enroll('helper', '领队')
  await c.grant('helper', 'worker', '领队')
  assert.equal((await c.send('admin', 'workspaceUndo', { key: first.undo })).code, 'STALE')
  const w = (await c.ok('helper', 'workspaceView')).workspace
  const claimed = await c.ok('helper', 'workspaceAct', act(w, { type: 'claim', id: 1 }))
  const pending = (
    await c.admin('workspacePause', { revision: claimed.workspace.revision, to: 'offline' })
  ).workspace.pending
  assert.equal((await c.send('helper', 'workspaceView')).code, 'FORBIDDEN')
  assert.equal(
    (await c.send('admin', 'workspaceGrant', { userId: who('helper'), area: '北组', batchId: 1 })).code,
    'FROZEN',
  )
  const off = (await c.admin('workspaceTransfer')).project
  assert.deepEqual((await c.admin('workspaceTransfer')).project, off)
  const incoming = transfer.receive(transfer.read(off, sha256), 'offline')
  const delivered = change(
    incoming.project,
    { type: 'progress', batchId: 1, id: 1, stage: 'done', confirmedBy: '陪同', note: '到场' },
    ctx,
  )
  const next = pack(delivered, off.history, 'offline', 'wechat')
  const wrong = pack(delivered, [], 'offline', 'wechat')
  assert.equal((await c.send('admin', 'workspaceInstall', { project: wrong })).code, 'BRANCH')
  assert.equal((await c.send('admin', 'workspaceResume', { id: 'other' })).code, 'STALE')
  const ret = (await c.admin('workspaceInstall', { project: next })).workspace
  assert.equal(ret.batches[0].done, 1)
  assert.deepEqual((await c.admin('workspaceUndo', { key: ret.undo })).workspace.pending, pending)
  await c.admin('workspaceInstall', { project: next })
  await c.admin('workspacePause', { revision: delivered.revision, to: 'web' })
  const returned = (await c.admin('workspaceTransfer')).project
  const received = owner({ op: 'install', data: returned }).view
  assert.equal(received.travel.trail.length, 4)
  assert.deepEqual(received.project, delivered)
  assert.deepEqual(received.links, [])
  assert.throws(
    () => db.operate(link, { op: 'view' }),
    (e) => e.code === 'AUTH',
  )
  for (const secret of [key, link, who('helper'), who('admin'), first.undo])
    assert.equal(JSON.stringify(returned).includes(secret), false)
})
test('shards over 800 KiB commit atomically, survive a separate membership change and shrink after undo', async () => {
  const c = cloud()
  const project = sample(1250)
  assert.ok(sizeOf(project) > MAX_BYTES && sizeOf(project) < PROJECT_LIMIT)
  const packet = pack(project, [], 'offline', 'wechat')
  c.fail('project_live_1')
  const fail = await c.send('admin', 'workspaceInstall', { project: packet })
  assert.equal(fail.code, 'STORAGE')
  assert.equal(c.docs().size, 0)
  assert.doesNotMatch(fail.message, /private/)
  c.fail('')
  const result = await c.admin('workspaceInstall', { project: packet })
  assert.ok(result.workspace.storage.projectKiB > 800)
  assert.ok(result.workspace.storage.usedKiB < 800)
  assert.ok(c.docs().size >= 3)
  await c.admin('workspaceUndo', { key: result.workspace.undo })
  assert.deepEqual(Array.from(c.docs().keys()), ['deployment'])
  await c.admin('workspaceInstall', { project: packet })
  await c.enroll('helper', '夏青')
  await c.grant('helper', 'worker', '夏青')
  const before = await c.ok('helper', 'workspaceView')
  assert.equal(before.workspace.total, 1250)
  assert.equal(JSON.stringify(before.workspace).includes('林间家庭'), false)
  const saved = c.docs().get('project_live_1')
  c.docs().delete('project_live_1')
  assert.equal((await c.send('admin', 'workspaceExport')).code, 'STORAGE')
  c.docs().set('project_live_1', { ...saved, content: saved.content.slice(4) })
  assert.equal((await c.send('helper', 'workspaceView')).code, 'STORAGE')
  c.docs().set('project_live_1', saved)
  const claim = act(before.workspace, { type: 'claim', id: 1 })
  c.fail('deployment')
  assert.equal((await c.send('helper', 'workspaceAct', claim)).code, 'STORAGE')
  c.fail('')
  assert.deepEqual((await c.admin('workspaceExport')).project, project)
  const claimed = await c.ok('helper', 'workspaceAct', claim)
  assert.equal(claimed.workspace.rows[0].reference, '林间家庭1')
  await c.admin('workspacePause', { revision: project.revision + 1, to: 'offline' })
  const file = (await c.admin('workspaceTransfer')).project
  const returned = pack(file.project, file.history, 'offline', 'wechat')
  const install = await c.admin('workspaceInstall', { project: returned })
  assert.ok(c.docs().has('project_undo_0'))
  c.hits.length = 0
  await c.admin('workspaceView')
  assert.ok(!c.hits.some((key) => key.startsWith('get:project_undo_')))
  await c.admin('workspaceUndo', { key: install.workspace.undo })
  assert.ok(c.hits.includes('get:project_undo_0'))
  assert.ok(!c.docs().has('project_undo_0'))
  assert.deepEqual((await c.admin('workspaceExport')).project, file.project)
  const tooLarge = copy(project)
  tooLarge.batches.push({ ...copy(tooLarge.batches[0]), id: 2 })
  while (sizeOf(tooLarge) <= PROJECT_LIMIT)
    tooLarge.batches.push({ ...copy(tooLarge.batches[0]), id: tooLarge.batches.length + 1 })
  const empty = cloud()
  for (const type of ['workspacePreview', 'workspaceInstall'])
    assert.equal((await empty.send('admin', type, { project: tooLarge })).code, 'LIMIT')
  assert.equal(empty.docs().size, 0)
  // Refuse the handoff on the source, before its team loses access.
  const key = random()
  const web = store(':memory:', key, () => NOW)
  try {
    web.operate(key, { op: 'install', data: tooLarge })
    const observer = web.operate(key, {
      op: 'issue',
      data: { role: 'observer', batchId: 1, actor: '汇总', hours: 1 },
    }).result.secret
    assert.throws(
      () => web.operate(key, { op: 'pause', revision: tooLarge.revision, data: { to: 'wechat' } }),
      { code: 'LIMIT' },
    )
    assert.equal(web.operate(key, { op: 'view' }).view.travel.pending, null)
    assert.equal(web.operate(observer, { op: 'view' }).view.role, 'observer')
  } finally {
    web.close()
  }
})
test('only the WeChat project admin can find orphaned work and transfer it to a current group member', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample() })
  for (const id of ['one', 'two']) {
    await c.enroll(id, id)
    await c.grant(id, 'worker', id)
  }
  const w = (await c.ok('one', 'workspaceView')).workspace
  const { workspace } = await c.ok('one', 'workspaceAct', act(w, { type: 'claim', id: 1 }))
  await c.admin('workspaceRevoke', { userId: who('one') })
  const jobs = (await c.admin('workspaceDispatch', { batchId: 1 })).dispatch.jobs
  const orphan = jobs.find((g) => g.from === 'one')
  assert.equal(orphan.covered, false)
  const to = {
    accessVersion: (await c.admin('workspaceView')).workspace.accessVersion,
    revision: workspace.revision,
    batchId: 1,
    from: 'one',
    area: '北组',
    owner: 'two',
  }
  assert.equal((await c.send('two', 'workspaceDispatch', { batchId: 1 })).code, 'FORBIDDEN')
  assert.equal((await c.send('two', 'workspaceHandover', to)).code, 'FORBIDDEN')
  assert.equal((await c.send('admin', 'workspaceHandover', { ...to, owner: 'missing' })).code, 'AREA')
  await c.admin('workspaceHandover', to)
  assert.ok((await c.ok('two', 'workspaceView')).workspace.rows.find((r) => r.id === 1).mine)
  assert.equal((await c.send('admin', 'workspaceHandover', to)).code, 'STALE')
})
test('WeChat requires explicit revocation, current access version and a second binding decision', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample() })
  for (const id of ['one', 'two']) await c.enroll(id, id)
  const grant = { role: 'worker', actor: '轮班', batchId: 1, area: '北组', userId: who('one') }
  assert.equal((await c.send('admin', 'workspaceGrant', grant)).code, 'STALE')
  await c.admin('workspaceGrant', grant)
  const w = (await c.ok('one', 'workspaceView')).workspace
  await c.ok('one', 'workspaceAct', act(w, { type: 'claim', id: 1 }))
  const { accessVersion } = (await c.admin('workspaceView')).workspace
  assert.equal(
    (await c.send('admin', 'workspaceGrant', { userId: who('one'), accessVersion })).ok,
    false,
  )
  assert.equal((await c.send('admin', 'workspaceRevoke', { userId: who('one') })).code, 'STALE')
  assert.equal((await c.ok('one', 'workspaceView')).workspace.rows[0].mine, true)
  const after = (await c.admin('workspaceRevoke', { userId: who('one') })).workspace
  const second = { ...grant, userId: who('two'), accessVersion: after.accessVersion }
  const blocked = await c.send('admin', 'workspaceGrant', second)
  assert.equal(blocked.code, 'BIND')
  assert.match(blocked.message, /1 条/)
  assert.doesNotMatch(blocked.message, /家庭|门牌号\d|陪同/)
  assert.equal((await c.send('two', 'workspaceView')).code, 'FORBIDDEN')
  assert.equal(
    (await c.send('admin', 'workspaceGrant', { ...second, bind: true, revision: w.revision })).code,
    'STALE',
  )
  await c.admin('workspaceGrant', { ...second, bind: true, revision: after.batches[0].revision })
  assert.equal((await c.ok('two', 'workspaceView')).workspace.rows[0].mine, true)
})
test('a concurrent project commit between manifest and chunk reads reloads the authorized snapshot', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample(1250) })
  await c.enroll('helper', '小青')
  await c.grant('helper', 'worker', '小青')
  const w = (await c.ok('helper', 'workspaceView')).workspace
  c.onChunk(async () => c.ok('helper', 'workspaceAct', act(w, { type: 'claim', id: 1 })))
  const view = await c.ok('helper', 'workspaceView')
  assert.equal(view.workspace.revision, w.revision + 1)
  assert.equal(view.workspace.rows[0].mine, true)
  c.onChunk(async () => {
    await c.ok(
      'helper',
      'workspaceAct',
      act(view.workspace, { type: 'progress', id: 1, stage: 'active' }),
    )
    await c.admin('workspaceRevoke', { userId: who('helper') })
  })
  assert.equal((await c.send('helper', 'workspaceView')).code, 'FORBIDDEN')
})
test('old project pointers are readable and subsequent saves update only changed fragments', async () => {
  const { save, expand, snapshot } = require('../cloudfunctions/volunkit/storage')
  const c = cloud()
  const project = sample(1250)
  await c.admin('workspaceInstall', { project })
  const docs = c.docs()
  const disk = docs.get('deployment').state
  const meta = disk.workspace.project
  assert.ok(meta.parts.length > 1)
  meta.format = 'volunkit-chunks-1'
  delete meta.parts
  for (let i = 0; i < meta.count; i++) docs.get('project_live_' + i).digest = meta.digest
  assert.deepEqual((await c.admin('workspaceExport')).project, project)
  await c.enroll('helper', '小青')
  await c.grant('helper', 'worker', '小青')
  const stored = c.docs().get('deployment').state
  assert.equal(stored.workspace.project.format, 'volunkit-chunks-2')
  const writes = []
  const db = {
    collection: () => ({
      doc: (id) => ({
        get: async () => ({ data: c.docs().get(id) }),
        set: async ({ data }) => {
          writes.push(id)
          c.docs().set(id, data)
        },
      }),
    }),
  }
  const full = await expand(db, appId, snapshot(stored))
  full.workspace.project.title = '守护绿地'
  await save(db, appId, stored, full)
  assert.deepEqual(writes, ['project_live_0', 'deployment'])
  assert.deepEqual((await c.admin('workspaceExport')).project, full.workspace.project)
})
test('activity ledgers spill, preserve audit replays, fail closed, and compact without losing unread mail or hours', async () => {
  const c = cloud()
  await c.admin('workspaceInstall', { project: sample() })
  const state = c.docs().get('deployment').state
  const id = who('one')
  for (let i = 0; i < 800; i++) {
    state.audit.push({
      at: NOW,
      revision: i,
      requestId: 'old-request-' + i,
      actorId: id,
      type: 'read',
      target: null,
      result: { ok: true },
      subject: null,
      extra: 'x'.repeat(20),
    })
    state.messages.push({
      id: 'msg' + i,
      to: id,
      read: false,
      title: '提醒',
      body: '未读内容'.repeat(12),
      at: NOW,
      eventId: null,
    })
    state.records.push({
      userId: id,
      minutes: 1,
      number: 'TEST-' + i,
      name: '代号',
      title: '课程'.repeat(12),
      template: '试点',
      startsAt: NOW,
      checkedAt: NOW,
      approvedAt: NOW,
      cardName: '活动',
    })
  }
  const result = await c.ok('one', 'apply', { name: '成员', requestId: 'repeatable' })
  assert.equal(result.view.totalMinutes, 800)
  assert.equal(result.view.unread, 800)
  for (const name of ['audit', 'messages', 'records']) assert.ok(c.docs().has('project_' + name + '_0'))
  assert.equal((await c.ok('one', 'apply', { name: '成员', requestId: 'repeatable' })).replayed, true)
  assert.equal((await c.send('one', 'apply', { name: '其他', requestId: 'repeatable' })).code, 'REPLAY')
  assert.equal((await c.ok('two', 'view')).view.unread, 0)
  const saved = c.docs().get('project_records_0')
  c.docs().delete('project_records_0')
  assert.equal((await c.send('one', 'view')).code, 'STORAGE')
  c.docs().set('project_records_0', saved)
  c.hits.length = 0
  await c.admin('workspaceView')
  assert.equal(c.hits.includes('get:project_messages_0'), false)
  assert.equal(c.hits.includes('get:project_records_0'), false)
  assert.equal((await c.send('one', 'maintain')).code, 'FORBIDDEN')
  c.tick(26)
  await c.admin('maintain')
  assert.ok(!c.docs().has('project_audit_0'))
  assert.ok(c.docs().get('deployment').state.auditSummary.count >= 800)
  const kept = await c.ok('one', 'view')
  assert.equal(kept.view.unread, 800)
  assert.equal(kept.view.totalMinutes, 800)
  assert.equal(kept.view.messages[0].id, 'msg0')
  const read = await c.ok('one', 'read')
  assert.equal(read.view.messages.length, 20)
  assert.equal(read.view.unread, 0)
  assert.ok(!c.docs().has('project_messages_0'))
  assert.equal((await c.ok('one', 'view')).view.totalMinutes, 800)
})
test('native transfer keeps individual calls bounded near 2 MiB and retries only a missing part or receipt', async () => {
  const { connect } = require('../client/remote')
  const { split, PART_BYTES } = require('../core/file-parts')
  const multibyte = '甲\\"🚚'.repeat(36000)
  const parts = split(multibyte)
  assert.equal(parts.join(''), multibyte)
  for (const s of parts) {
    assert.ok(sizeOf(s) <= PART_BYTES + 2)
    assert.ok(s.isWellFormed())
  }
  const c = cloud()
  const p = sample(2000)
  p.batches[0].demands[0].values.reference = '甲\\"🚚'
  // Padding represents historic handoff notes, within the project format.
  while (sizeOf(p) < PROJECT_LIMIT - 1200) {
    const n = Math.min(100, Math.floor((PROJECT_LIMIT - sizeOf(p) - 300) / 903))
    if (n === 0) break
    p.legacyEvents.push(...Array(n).fill('演'.repeat(300)))
  }
  assert.ok(sizeOf(p) <= PROJECT_LIMIT && sizeOf(p) > PROJECT_LIMIT * 0.94)
  const requests = []
  let lostPart = false,
    lostReceipt = false,
    largest = 0
  const client = connect(
    { envId: 'local' },
    {
      init() {},
      async callFunction({ data }) {
        const { type, ...fields } = data
        const response = await c.send('admin', type, fields)
        largest = Math.max(largest, sizeOf(data), sizeOf(response))
        assert.ok(largest < 80 * 1024)
        requests.push({ type, index: data.index, id: data.requestId, bytes: sizeOf(data) })
        if (
          (!lostPart && type === 'fileUpload' && data.index === 2) ||
          (!lostReceipt && type === 'workspaceInstall')
        ) {
          if (type === 'fileUpload') lostPart = true
          else lostReceipt = true
          throw new Error('dropped response')
        }
        return { result: response }
      },
    },
  )
  const preview = await client.call({ type: 'workspacePreview', project: p })
  assert.ok(preview.ticket, preview.message)
  assert.equal(preview.ticket.digest, sha256(JSON.stringify(p)))
  const files = (channel) => [...c.docs().values()].filter((v) => v.channel === channel)
  assert.equal(files('upload').length, 0)
  assert.ok(files('preview').length > 0)
  const install = await client.call({ type: 'workspaceInstall', ticket: preview.ticket })
  assert.ok(install.ok, install.message)
  assert.equal(install.replayed, true)
  const attempts = requests.filter((r) => r.type === 'workspaceInstall')
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].id, attempts[1].id)
  assert.ok(attempts.every((r) => r.bytes < 512))
  assert.equal(files('preview').length, 0)
  assert.equal(requests.filter((r) => r.type === 'fileUpload').length, preview.ticket.count + 1)
  assert.equal(c.docs().get('deployment').state.revision, 1)
  const saved = await client.call({ type: 'workspaceExport' })
  assert.deepEqual(saved.project, p)
  assert.equal(files('export').length, 0)
  assert.ok(requests.some((r) => r.type === 'fileDownload'))
  assert.ok(largest > 70000)
  assert.equal(install.workspace.accessVersion, 1)
})
test('untrusted, missing, expired, corrupt and stale file parts fail closed and old cleanup respects a new session', async () => {
  const c = cloud(),
    id = 'upload_session_01',
    upload = { id, count: 2 }
  const partial = { upload, index: 0, content: '{}' }
  const preview = (actor = 'admin') =>
    c.send(actor, 'workspacePreview', { stage: true, project: sample() })
  assert.equal((await c.send('guest', 'fileUpload', partial)).code, 'FORBIDDEN')
  assert.equal(
    (await c.send('admin', 'fileUpload', { ...partial, content: '字'.repeat(26000) })).code,
    'SIZE',
  )
  await c.admin('fileUpload', partial)
  assert.equal((await c.send('admin', 'workspacePreview', { stage: true, upload })).code, 'FILE')
  const old = await preview()
  assert.equal((await c.send('secondAdmin', 'workspaceInstall', { ticket: old.ticket })).code, 'FILE')
  assert.equal((await c.send('guest', 'workspaceInstall', { ticket: old.ticket })).code, 'FORBIDDEN')
  c.tick(1)
  assert.equal((await c.send('admin', 'workspaceInstall', { ticket: old.ticket })).code, 'FILE')
  const { ticket } = await preview()
  await c.admin('fileDiscard', { id: old.ticket.id, channel: 'preview' })
  const doc = [...c.docs().values()].find((v) => v.session === ticket.id)
  assert.ok(doc)
  doc.parts[0] += ' '
  assert.equal((await c.send('admin', 'workspaceInstall', { ticket })).code, 'FILE')
  assert.equal(c.docs().has('deployment'), false)
  await c.admin('workspaceInstall', { project: sample(180) })
  const { download } = await c.admin('workspaceExport', { parts: true })
  const next = { ticket: download, index: 1 }
  assert.equal((await c.send('secondAdmin', 'fileDownload', next)).code, 'FILE')
  assert.equal((await c.send('guest', 'fileDownload', next)).code, 'FILE')
  await c.enroll('new', '新成员')
  assert.equal((await c.send('admin', 'fileDownload', next)).code, 'STALE')
})
test('settling another service record changes only the tail shard and keeps newest-first display', async () => {
  const { save, expand, snapshot } = require('../cloudfunctions/volunkit/storage')
  const { emptyState } = require('../core/engine')
  const before = emptyState(config.team.key)
  const docs = new Map(),
    writes = []
  const tx = {
    collection: () => ({
      doc: (id) => ({
        get: async () => ({ data: docs.get(id) }),
        set: async ({ data }) => {
          docs.set(id, data)
          writes.push(id)
        },
      }),
    }),
  }
  const state = {
    ...before,
    records: Array.from({ length: 3000 }, (_, i) => ({
      number: 'R' + (3000 - i),
      minutes: 45,
      title: '课'.repeat(60),
    })),
  }
  const saved = await save(tx, appId, before, state)
  assert.equal(saved.records.count, 2)
  const loaded = await expand(tx, appId, snapshot(saved))
  assert.deepEqual(loaded.records, state.records)
  writes.length = 0
  loaded.records.unshift({ number: 'R3001', minutes: 30, title: '新课程' })
  const next = await save(tx, appId, saved, loaded, 'settle')
  assert.deepEqual(writes, ['project_records_1', 'deployment'])
  assert.deepEqual((await expand(tx, appId, snapshot(next))).records, loaded.records)
  // Older shards stored records in the original in-memory order.
  delete next.records.oldestFirst
  assert.deepEqual((await expand(tx, appId, snapshot(next))).records, loaded.records.slice().reverse())
})
