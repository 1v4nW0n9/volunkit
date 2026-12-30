const test = require('node:test')
const assert = require('node:assert/strict')
const { create, change } = require('../core/work/project')
const { defaults } = require('../core/work/plan')
const { inspect } = require('../core/work/inspect')
const { scopedChange, scopedView } = require('../core/work/access')
const { restore } = require('../core/work/portable')
const { loads } = require('../core/work/dispatch')
const { NOW, fixture } = require('./fixture')
const { copy } = require('../core/validate')
const team = require('../examples/team.json')

const ctx = { actor: '值班员', now: NOW }
const act = (p, type, data = {}, actor = ctx.actor) =>
  change(p, { type, batchId: 1, id: 1, ...data }, { ...ctx, actor })
const batch = (p) => p.batches[0]
const raw = (p) => batch(p).demands[0]
const report = (p) => inspect(batch(p))
const row = (p) => report(p).ready[0]
const deny = (fn, code) => assert.throws(fn, { code })
function setup(form = 'materials') {
  const base = create(
    {
      id: 'supply_test',
      name: '第一批',
      team: team.brand.team,
      teamKey: team.key,
      color: team.theme.primary,
      title: '演练',
      plan: defaults(form),
    },
    ctx,
  )
  return act(base, 'import', {
    kind: 'demands',
    rows: [
      {
        values: {
          code: 'R01',
          reference: '9-701',
          area: '7栋',
          resource: '水',
          quantity: '100',
          notify: '通知甲',
          confirmer: '服务对象乙',
        },
      },
    ],
  })
}
function partial() {
  const p = act(setup(), 'pledge', { quantity: 60 }, '甲')
  const both = act(p, 'pledge', { quantity: 40 }, '乙')
  const sent = act(both, 'ship', { quantity: 40, to: '接收人' }, '甲')
  const received = act(sent, 'receive', { quantity: 35, shipment: sent.revision }, '接收人')
  return { p, both, sent, received }
}
test('100 requested, 60+40 pledged, 40 shipped, 35 actually received, 20 released and eventually filled', () => {
  const { p, both, sent, received } = partial()
  assert.equal(row(p).split.unclaimed, 40)
  assert.equal(row(both).split.unclaimed, 0)
  assert.equal(row(sent).split.received, 0)
  const totals = {
    target: 100,
    pledged: 100,
    unclaimed: 0,
    unshipped: 60,
    sent: 40,
    inTransit: 5,
    received: 35,
    unreceived: 65,
  }
  assert.deepEqual(row(received).split, totals)
  assert.equal(report(received).done, 0)
  const released = act(received, 'withdraw', { quantity: 20 }, '甲')
  assert.deepEqual(row(released).split, { ...totals, pledged: 80, unclaimed: 20, unshipped: 40 })
  assert.deepEqual(row(received).split, totals)
  assert.deepEqual(restore(copy(released)), released)
  let next = act(released, 'pledge', { quantity: 20 }, '丙')
  next = act(next, 'receive', { quantity: 5, shipment: sent.revision }, '接收人')
  for (const [from, n] of [
    ['乙', 40],
    ['丙', 20],
  ]) {
    next = act(next, 'ship', { quantity: n, from, to: '接收人' })
    next = act(next, 'receive', { quantity: n, shipment: next.revision, confirmedBy: '接收人' })
  }
  assert.equal(report(next).done, 1)
  assert.equal(row(next).task.delivery.received, 100)
  assert.equal(row(next).split.unreceived, 0)
  assert.deepEqual(restore(copy(next)), next)
  assert.deepEqual(raw(next).movements.at(-1), {
    type: 'receive',
    from: '丙',
    to: '接收人',
    quantity: 20,
    by: ctx.actor,
    at: NOW,
    shipment: next.revision - 1,
    revision: next.revision,
  })
  assert.equal(report(next).units, 100)
})
test('no overbooking, negative reversal, unshipped delivery, pooled receipt, changed history or bypass of a split job', () => {
  const { both, sent, received: p } = partial()
  deny(() => act(both, 'pledge', { quantity: 1 }, '丙'), 'FULL')
  deny(() => act(p, 'withdraw', { quantity: 21 }, '甲'), 'BALANCE')
  deny(() => act(p, 'ship', { quantity: 21, to: '接收人' }, '甲'), 'BALANCE')
  deny(() => act(p, 'ship', { quantity: 20, to: '甲' }, '甲'), 'HANDOVER')
  for (const n of [0, -5, 2.1, '5', 101])
    deny(() => act(p, 'withdraw', { quantity: n }, '甲'), 'INVALID')
  const other = act(p, 'ship', { quantity: 10, to: '接收人' }, '乙')
  deny(() => act(other, 'receive', { shipment: sent.revision, quantity: 6 }, '接收人'), 'BALANCE')
  deny(() => act(p, 'receive', { shipment: sent.revision, quantity: 5 }, '乙'), 'HANDOVER')
  deny(() => act(p, 'receive', { shipment: both.revision, quantity: 5 }, '接收人'), 'HANDOVER')
  deny(() => act(p, 'progress', { stage: 'done', received: 100, correct: true }), 'HANDOVER')
  deny(() => act(p, 'claim'), 'HANDOVER')
  deny(() => act(p, 'assign', { owner: '乙' }), 'HANDOVER')
  deny(
    () =>
      act(p, 'edit', { kind: 'demands', values: { ...raw(p).values, quantity: '101' }, correct: true }),
    'HANDOVER',
  )
  deny(() => act(p, 'exclude', { kind: 'demands', reason: '换人' }), 'HANDOVER')
  deny(() => act(p, 'assignArea', { area: '7号楼', owner: '乙' }), 'TASK')
  assert.deepEqual(loads(report(p), [], 1, NOW), [])
  const fake = copy(p)
  raw(fake).movements.at(-1).quantity = 36
  deny(() => restore(fake), 'HANDOVER')
  raw(fake).movements.at(-1).quantity = 41
  deny(() => restore(fake), 'BALANCE')
  const invalid = copy(p)
  raw(invalid).task.stage = 'pending'
  deny(() => restore(invalid), 'HANDOVER')
})
test('whole quantities require an explicit count, with legacy records readable and no fabricated measured receipt', () => {
  for (const form of ['materials', 'resources']) {
    const p = setup(form)
    deny(() => act(p, 'progress', { stage: 'done', note: '仅收35箱' }), 'QUANTITY')
    deny(() => act(p, 'progress', { stage: 'done', received: 35 }), 'QUANTITY')
    deny(() => act(p, 'progress', { stage: 'done', received: 100, note: '仅收35箱' }), 'QUANTITY')
    deny(() => act(p, 'progress', { stage: 'done', received: 100 }), 'HANDOVER')
    const done = act(p, 'progress', { stage: 'done', received: 100, confirmedBy: '家属' })
    assert.equal(raw(restore(copy(done))).task.delivery.received, 100)
    const invalid = copy(done)
    raw(invalid).task.delivery.confirmedBy = ''
    deny(() => restore(invalid), 'HANDOVER')
    raw(invalid).task.delivery.confirmedBy = '家属'
    raw(invalid).task.delivery.note = '仅收35箱'
    deny(() => restore(invalid), 'HANDOVER')
    const old = copy(done)
    delete raw(old).task.delivery.received
    assert.equal(raw(restore(old)).task.delivery.received, undefined)
    raw(old).task.delivery.received = 35
    deny(() => restore(old), 'QUANTITY')
    deny(() => act(done, 'pledge', { quantity: 1 }), 'HANDOVER')
  }
})
test('worker scope shows a claimant or a designated recipient only their own share and never accepts a forged identity', () => {
  const grant = (actor, area = '7号楼') => ({
    role: 'worker',
    batchId: 1,
    projectId: 'supply_test',
    actor,
    area,
  })
  const view = (p, actor) => scopedView(p, grant(actor), NOW).rows
  const send = (p, actor, data, area) =>
    scopedChange(p, grant(actor, area), { ...data, id: 1 }, ctx).project
  const pledge = { type: 'pledge', quantity: 60 }
  const receive = { type: 'receive', quantity: 30, shipment: 4 }
  const p = setup()
  deny(() => send(p, '甲', pledge, '1号楼'), 'ACCESS')
  deny(() => send(p, '甲', { ...pledge, from: '乙' }), 'INVALID')
  assert.doesNotMatch(JSON.stringify(view(p, '甲')), /9-701|通知甲|服务对象乙/)
  const committed = send(p, '甲', pledge)
  assert.match(JSON.stringify(view(committed, '甲')), /9-701/)
  assert.doesNotMatch(JSON.stringify(view(committed, '乙')), /9-701|通知甲|服务对象乙/)
  const sent = send(committed, '甲', { type: 'ship', quantity: 40, to: '接收人' })
  assert.equal(view(sent, '甲')[0].split.available, 20)
  assert.equal(view(sent, '接收人')[0].split.incoming[0].remaining, 40)
  assert.doesNotMatch(JSON.stringify(view(sent, '接收人')), /9-701|通知甲|服务对象乙/)
  assert.doesNotMatch(JSON.stringify(view(sent, '乙')), /接收人|甲/)
  deny(() => send(sent, '乙', receive), 'ACCESS')
  deny(() => send(sent, '甲', { ...receive, confirmedBy: '接收人' }), 'INVALID')
  const got = send(sent, '接收人', receive)
  assert.equal(row(got).split.inTransit, 10)
  const released = send(committed, '甲', { type: 'withdraw', quantity: 60 })
  assert.doesNotMatch(JSON.stringify(view(released, '甲')), /9-701|通知甲|服务对象乙/)
})
test('WeChat retries of a partial receipt cannot book it twice and past participant names require explicit binding', () => {
  const f = fixture()
  const p = setup()
  f.send('admin', 'workspaceInstall', { project: p })
  const grant = (userId, actor, bind = false) =>
    f.send('admin', 'workspaceGrant', {
      userId,
      actor,
      role: 'worker',
      batchId: 1,
      area: '7号楼',
      accessVersion: f.state().workspace.accessVersion,
      revision: f.state().workspace.project.revision,
      bind,
    })
  grant('member', '甲')
  grant('owner', '领收人')
  const cmd = (actor, operation) => ({
    epoch: f.state().workspace.grants.find((g) => g.userId === actor).epoch,
    revision: f.state().workspace.project.revision,
    operation: { id: 1, ...operation },
  })
  const call = (who, input, key) => f.send(who, 'workspaceAct', input, key)
  call('member', cmd('member', { type: 'pledge', quantity: 60 }))
  call('member', cmd('member', { type: 'ship', quantity: 40, to: '领收人' }))
  const receipt = cmd('owner', { type: 'receive', shipment: 4, quantity: 35 })
  call('owner', receipt, 'receive001')
  assert.equal(call('owner', receipt, 'receive001').replayed, true)
  assert.equal(row(f.state().workspace.project).split.received, 35)
  f.send('admin', 'workspaceRevoke', {
    userId: 'member',
    accessVersion: f.state().workspace.accessVersion,
  })
  deny(() => grant('publisher', '甲'), 'BIND')
  grant('publisher', '甲', true)
  const port = restore(f.state().workspace.project)
  assert.equal(row(port).split.inTransit, 5)
})
test('a later migration cannot erase an outstanding shipment and state a new balance', () => {
  const { checkpoint, receive, outgoing } = require('../core/work/transfer')
  const { received: p } = partial()
  const pending = checkpoint(p, [], { id: 'offline-to-web-0001', at: NOW, from: 'offline', to: 'web' })
  const moved = receive(outgoing(p, [], pending), 'web')
  const updated = act(moved.project, 'withdraw', { quantity: 20 }, '甲')
  const back = checkpoint(updated, moved.travel.trail, {
    id: 'web-to-offline-0001',
    at: NOW,
    from: 'web',
    to: 'offline',
  })
  const file = outgoing(updated, moved.travel.trail, back)
  const returned = receive(file, 'offline', p, { pending, trail: [] })
  assert.equal(row(returned.project).split.inTransit, 5)
  const { manifest } = require('../core/work/transfer')
  const observer = scopedView(p, { role: 'observer', actor: '观察', batchId: 1, projectId: p.id }, NOW)
  assert.deepEqual(observer.totals.split, report(p).split)
  assert.equal(observer.totals.split.received, 35)
  assert.doesNotMatch(JSON.stringify(observer), /9-701|R01|接收人|甲|乙/)
  const figures = manifest(returned.project)
  assert.equal(figures.batches[0].split.unclaimed, 20)
  assert.equal(figures.totals.split.inTransit, 5)
  assert.equal(figures.totals.split.unreceived, 65)
  const reordered = copy(file)
  const entries = raw(reordered.project).movements
  entries[0] = Object.fromEntries(Object.entries(entries[0]).reverse())
  assert.equal(
    receive(reordered, 'offline', p, { pending, trail: [] }).project.revision,
    updated.revision,
  )
  const forged = copy(file)
  delete raw(forged.project).movements
  deny(() => receive(forged, 'offline', p, { pending, trail: [] }), 'BRANCH')
})
