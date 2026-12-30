const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { store, random } = require('../server/store')
const { webServer } = require('../server/http')
const { create } = require('../core/work/project')
const { defaults } = require('../core/work/plan')
const { inspect } = require('../core/work/inspect')
const { NOW } = require('./fixture')
const p = () =>
  create(
    {
      id: 'trial_project',
      title: '志愿团队',
      name: '周一',
      color: '#116654',
      team: '独立小队',
      teamKey: 'vk',
      plan: { ...defaults('individual'), limit: 1 },
    },
    { actor: '值班', now: NOW },
  )
const issue = (role, actor, area = '') => ({
  op: 'issue',
  data: { role, actor, batchId: 1, hours: 2, area },
})
const submit = (requestId) => ({
  op: 'apply',
  requestId,
  data: { type: 'submit', values: { reference: '家甲', area: '一组' } },
})
test('independent team server persists data, rejects stale writes and scopes temporary links', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-web-'))
  const file = path.join(dir, 'test.sqlite')
  const admin = random()
  let now = NOW
  const open = () => store(file, admin, () => now)
  let db = open()
  t.after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true })
  })
  const owner = (cmd) => db.operate(admin, cmd)
  const deny = (fn, code) => assert.throws(fn, (e) => e.code === code)
  deny(() => db.operate(random(), { op: 'view' }), 'AUTH')
  deny(() => owner({ op: 'install', data: { ...p(), sample: true } }), 'SAMPLE')
  owner({ op: 'install', data: p() })
  deny(() => owner({ op: 'install', data: p() }), 'EXISTS')
  const intake = owner(issue('intake', '报名表')).result.secret
  const send = (cmd) => db.operate(intake, cmd)
  deny(() => send(issue('desk', '新增')), 'ACCESS')
  const first = send(submit('unique-request'))
  assert.equal(first.result.waiting, false)
  assert.equal(send(submit('unique-request')).result.replayed, true)
  const changed = submit('unique-request')
  changed.data.values.reference = '家乙'
  deny(() => send(changed), 'REPLAY')
  assert.equal(send(submit('alternate-request')).result.waiting, true)
  assert.doesNotMatch(JSON.stringify(first.view), /家甲|audit|roster|volunteers/)
  const worker = owner(issue('worker', '林长', '一组')).result.secret
  const personal = issue('desk', '轮值')
  Object.assign(personal.data, { member: true, days: 1 })
  const desk = db.operate(owner(personal).result.secret, { op: 'activate' }).result.session
  const claim = { op: 'apply', revision: 3, data: { type: 'claim', id: 1 }, requestId: 'claim-one' }
  deny(() => db.operate(desk, { ...claim, data: { type: 'configure' } }), 'ACCESS')
  deny(
    () => db.operate(worker, { ...claim, data: { type: 'progress', id: 1, stage: 'done' } }),
    'ACCESS',
  )
  assert.equal(db.operate(worker, claim).view.rows[0].reference, '家甲')
  deny(() => db.operate(worker, { ...claim, requestId: 'claim-again' }), 'STALE')
  db.close()
  assert.equal(fs.readFileSync(file).includes(worker), false)
  db = open()
  const view = owner({ op: 'view' }).view
  assert.equal(inspect(view.project.batches[0]).ready.length, 1)
  assert.equal(view.project.revision, 4)
  assert.equal(db.operate(worker, claim).result.replayed, true)
  const id = view.links.find((l) => l.role === 'worker').id
  owner({ op: 'revoke', data: { id } })
  deny(() => db.operate(worker, claim), 'AUTH')
  now += 24 * 3600000
  deny(() => send({ op: 'view' }), 'AUTH')
  assert.deepEqual(owner({ op: 'view' }).view.links, [])
})

test('HTTP service rejects untrusted host and origin, keeps credentials out of responses, serializes last slot', async (t) => {
  const key = random()
  const db = store(':memory:', key, () => NOW)
  assert.throws(() => webServer(db, 'x', 'http://example.org'))
  const server = webServer(db, '<p>测试入口</p>', 'https://test.invalid')
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.close()
    db.close()
  })
  const port = server.address().port
  const call = (auth, body, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = require('node:http')
        .request(
          {
            port,
            host: '127.0.0.1',
            path: '/api',
            method: 'POST',
            headers: {
              host: 'test.invalid',
              origin: 'https://test.invalid',
              authorization: 'Bearer ' + auth,
              'content-type': 'application/json',
              ...headers,
            },
          },
          (res) => {
            const parts = []
            res
              .on('data', (part) => parts.push(part))
              .on('end', () =>
                resolve({
                  status: res.statusCode,
                  headers: res.headers,
                  ...JSON.parse(Buffer.concat(parts)),
                }),
              )
          },
        )
        .on('error', reject)
      req.end(JSON.stringify(body))
    })
  assert.equal((await call('', { op: 'view' })).status, 401)
  assert.equal((await call(key, { op: 'view' }, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await call(key, { op: 'view' }, { host: 'example.com' })).status, 403)
  const response = await call(key, { op: 'install', data: p() })
  assert.equal(response.status, 200)
  assert.equal(response.headers['cache-control'], 'no-store')
  assert.equal(JSON.stringify(response).includes(key), false)
  const invite = (await call(key, issue('intake', '入口'))).result.secret
  // Simulate 24 people submitting at the same instant, each retried once.
  const entries = Array.from({ length: 24 }, (_, id) => {
    const entry = submit('request-' + id)
    entry.data.values.reference = '家庭' + id
    return entry
  })
  const replies = await Promise.all([...entries, ...entries].map((body) => call(invite, body)))
  assert.ok(replies.every((reply) => reply.status === 200))
  const committed = replies.filter((x) => !x.result.replayed)
  assert.equal(committed.length, entries.length)
  assert.equal(committed.filter((x) => x.result.waiting === false).length, 1)
  assert.equal(committed.filter((x) => x.result.waiting === true).length, entries.length - 1)
  assert.equal(new Set(replies.map((x) => x.result.code)).size, entries.length)
  const report = inspect((await call(key, { op: 'view' })).view.project.batches[0])
  assert.equal(report.ready.length, 1)
  assert.equal(report.waiting.length, entries.length - 1)
})

test('the immediate preview can only read the public launcher and never accepts writes', async (t) => {
  const server = require('../tools/preview').preview()
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const url = 'http://127.0.0.1:' + server.address().port
  const result = await fetch(url)
  assert.equal(result.status, 200)
  const expected = fs.readFileSync(path.resolve(__dirname, '../start/VolunKit.html'))
  assert.ok(expected.equals(Buffer.from(await result.arrayBuffer())))
  assert.equal((await fetch(url + '/VolunKit.html', { method: 'HEAD' })).status, 200)
  for (const name of ['private/web/admin.txt', 'server.cjs', 'package.json', 'dist/demo.html', 'api'])
    assert.equal((await fetch(url + '/' + name)).status, 404)
  assert.equal((await fetch(url, { method: 'POST' })).status, 404)
})
test('intake budgets survive restart, count rejected attempts, exempt retries and isolate links', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-rate-'))
  const file = path.join(dir, 'private.sqlite'),
    admin = random()
  let now = NOW
  const open = () => store(file, admin, () => now)
  let db = open()
  t.after(() => {
    db.close()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  const owner = (body) => db.operate(admin, body)
  owner({ op: 'install', data: p() })
  const first = issue('intake', '公开甲')
  first.data.intakeLimit = 2
  const a = owner(first).result.secret,
    b = owner(issue('intake', '公开乙')).result.secret
  const request = submit('first-entry')
  const code = db.operate(a, request).result.code
  for (let i = 0; i < 59; i++) {
    const invalid = submit('invalid-' + i)
    invalid.data.values.reference = ''
    assert.throws(() => db.operate(a, invalid), { code: 'REVIEW' })
  }
  db.close()
  db = open()
  assert.throws(() => db.operate(a, submit('second-entry')), { code: 'RATE' })
  assert.ok(db.operate(b, submit('second-entry')).result.code)
  assert.equal(db.operate(a, request).result.code, code)
  now += 60001
  assert.ok(db.operate(a, submit('second-entry')).result.code)
  assert.throws(() => db.operate(a, submit('third-entry')), { code: 'INTAKE_LIMIT' })
  assert.ok(db.operate(a, request).result.replayed)
  const { project } = owner({ op: 'view' }).view
  assert.equal(project.revision, 4)
  assert.throws(
    () => db.operate(b, { op: 'apply', requestId: 'purge-admin', data: { type: 'purge', ids: [1] } }),
    { code: 'ACCESS' },
  )
  const purged = owner({
    op: 'apply',
    revision: 4,
    requestId: 'admin-purge',
    data: { type: 'purge', ids: [1], batchId: 1 },
  }).view.project
  assert.equal(purged.batches[0].demands[0].id, 2)
  assert.throws(() => db.operate(a, submit('fourth-entry')), { code: 'INTAKE_LIMIT' })
  assert.throws(() => owner(issue('desk', '值班')), { code: 'ACCESS' })
})
test('invalid, oversized, interrupted and timed out bodies never enter a transaction and diagnostics are bounded', async (t) => {
  const http = require('node:http')
  const { once } = require('node:events')
  const key = random()
  const seen = [],
    logs = []
  const db = {
    role: () => 'worker',
    operate: (_, body) => {
      seen.push(body.op)
      if (body.op === 'view') throw Object.assign(new TypeError(key), { code: 'ERR_SQLITE_ERROR' })
      throw Object.assign(new Error(key), { name: key, code: key })
    },
  }
  const server = webServer(db, '', 'https://test.invalid', {
    bodyTimeout: 120,
    log: (item) => logs.push(item),
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  assert.ok(server.requestTimeout > 120000)
  const send = (write, headers = {}) =>
    new Promise((resolve, reject) => {
      const req = http.request(
        {
          port: server.address().port,
          host: '127.0.0.1',
          path: '/api',
          method: 'POST',
          headers: {
            host: 'test.invalid',
            authorization: 'Bearer ' + key,
            'content-type': 'application/json',
            ...headers,
          },
        },
        (res) => {
          let content = ''
          res
            .setEncoding('utf8')
            .on('data', (part) => (content += part))
            .on('end', () => resolve({ status: res.statusCode, ...JSON.parse(content) }))
        },
      )
      req.setTimeout(3000, () => req.destroy(new Error('response timeout')))
      req.on('error', reject)
      write(req)
    })
  assert.equal((await send((r) => r.end('{}'), { 'content-type': 'text/plain' })).status, 415)
  assert.equal((await send((r) => r.end('{'))).status, 400)
  assert.equal((await send((r) => r.end(Buffer.from([0x22, 0xff, 0x22])))).status, 400)
  const extra = 'a'.repeat(17000)
  assert.equal((await send((r) => r.end(extra))).status, 413)
  assert.equal(
    (
      await send((r) => {
        r.write('[')
        r.end(extra)
      })
    ).status,
    413,
  )
  assert.equal((await send((r) => r.write('{'))).status, 408)
  const accepted = once(server, 'request')
  let pending
  const stop = send((r) => {
    pending = r
    r.write('{"op":"apply"}')
  }).catch((e) => e.code)
  const [incoming] = await accepted
  const closed = once(incoming, 'aborted')
  pending.destroy()
  await closed
  assert.equal(await stop, 'ECONNRESET')
  assert.deepEqual(seen, [])
  assert.deepEqual(logs, [])
  for (const op of ['view', key]) {
    const response = await send((r) => r.end(JSON.stringify({ op })))
    assert.equal(response.status, 500)
    assert.equal(JSON.stringify(response).includes(key), false)
  }
  assert.deepEqual(logs, [
    { name: 'TypeError', operation: 'view', code: 'ERR_SQLITE_ERROR' },
    { name: 'Error', operation: 'unknown', code: 'SERVER' },
  ])
})
