// Manual regeneration only, from this repository's complete, public history.
// Install no historical dependencies and never read a live team or database.
const { execFileSync } = require('node:child_process')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createHash } = require('node:crypto')
const { gzipSync } = require('node:zlib')
const root = path.join(__dirname, '..')
const target = path.join(root, 'tests/fixtures/compat')
const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-history-'))
function source(ref) {
  const dir = path.join(temp, ref)
  fs.mkdirSync(dir)
  const archive = execFileSync('git', ['archive', ref, 'core', 'server', 'modules'], {
    cwd: root,
    maxBuffer: 8 * 1024 * 1024,
  })
  execFileSync('tar', ['-xf', '-', '-C', dir], { input: archive })
  return (name) => require(path.join(dir, name))
}
try {
  const old = source('30596dfa5ab78904d6c923b6a85009b807c8273444c71fda941f27114fff1f97')
  const firstTransfers = source('78d3a5a3ceffc38ac098a000f02ba8df20352e44a8eeb4b314c09c98ffafa84b')
  const { create, change } = old('core/work/project')
  const ctx = { now: 1810000000000, actor: '虚构窗口' }
  let p = create(
    {
      id: 'golden_03',
      teamKey: 'trial',
      team: '演练团队',
      color: '#116654',
      title: '旧版兼容演练',
      name: '模拟配送',
      plan: old('core/work/plan').defaults('materials'),
    },
    ctx,
  )
  function act(data) {
    p = change(p, { ...data, batchId: 1 }, ctx)
  }
  act({
    type: 'add',
    source: 'desk',
    kind: 'demands',
    values: { code: 'D01', area: '模拟组', reference: '模拟户', resource: '演练包', quantity: '2' },
  })
  act({
    type: 'add',
    source: 'desk',
    kind: 'demands',
    values: { code: 'D02', area: '模拟楼', reference: '演练01', resource: '演练包', quantity: '2' },
  })
  act({
    type: 'add',
    source: 'desk',
    kind: 'volunteers',
    values: { code: 'V01', name: '模拟队员', skills: '分装' },
  })
  act({
    type: 'addShift',
    shift: {
      role: '分装',
      area: '模拟组',
      requires: '分装',
      start: '2027-05-01 09:00',
      minutes: 90,
      minimum: 1,
      maximum: 1,
    },
  })
  act({ type: 'schedule' })
  act({ type: 'checkin', shiftId: 1, person: 1 })
  act({ type: 'approve', shiftId: 1, person: 1, minutes: 60 })
  const { store, random } = old('server/store')
  const filename = path.join(temp, 'v03.sqlite')
  const admin = random()
  const db = store(filename, admin, () => ctx.now)
  try {
    db.operate(admin, { op: 'install', data: p })
  } finally {
    db.close()
  }
  const transfer = firstTransfers('core/work/transfer')
  const hop = transfer.checkpoint(p, [], {
    id: 'sample_only_0001',
    at: ctx.now,
    from: 'offline',
    to: 'web',
  })
  const file = transfer.seal(transfer.outgoing(p, [], hop), (str) =>
    createHash('sha256').update(str).digest('hex'),
  )
  fs.mkdirSync(target, { recursive: true })
  const write = (name, body) => fs.writeFileSync(path.join(target, name), body)
  write('project-03.json', JSON.stringify(p) + '\n')
  write('web-03.gz', gzipSync(fs.readFileSync(filename)))
  write('transfer-04.json', JSON.stringify(file) + '\n')
} finally {
  fs.rmSync(temp, { recursive: true, force: true })
}
