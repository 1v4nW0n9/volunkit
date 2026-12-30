const { ensure, keys, integer, oneOf } = require('../validate')
const { label, progress } = require('../service')
const { forms, normalize, list, MAX_AUDIT } = require('./plan')

const actions = { pledge: '承诺', withdraw: '撤回未发', ship: '发出', receive: '实收' }
const operations = Object.keys(actions)
const quantified = (plan) => !!forms[plan.form].fields.quantity

// Movement IDs are project revisions. A receipt refers to exactly one
// shipment, so a short delivery cannot be offset by an unrelated sender.
function ledger(units, entries = []) {
  const target = integer(units, '需求数量', 1, 9999)
  const accounts = new Map(),
    shipments = new Map()
  let pledged = 0,
    sent = 0,
    received = 0,
    last = 1
  for (const entry of list(entries, MAX_AUDIT, '分批记录')) {
    keys(entry, ['type', 'quantity', 'from', 'to', 'shipment', 'by', 'at', 'revision'], '交接记录')
    const type = oneOf(entry.type, operations, '分批操作')
    const from = label(entry.from, '承诺方')
    const to = label(entry.to, '接收方', 48, true)
    const n = integer(entry.quantity, '交接数量', 1, target)
    last = integer(entry.revision, '交接版本', last + 1, MAX_AUDIT)
    integer(entry.at, '交接时间', 1, 8640000000000000)
    ensure(
      label(entry.by, '登记人') === entry.by && from === entry.from && to === entry.to,
      'HANDOVER',
      '交接代号格式有误',
    )
    const person = accounts.get(from) || { pledged: 0, sent: 0, received: 0 }
    accounts.set(from, person)
    if (type !== 'receive') ensure(entry.shipment === 0, 'HANDOVER', '只有实收可以引用发货记录')
    if (type === 'pledge' || type === 'withdraw') ensure(!to, 'HANDOVER', '请在发出时指定接收方')
    if (type === 'pledge') {
      ensure(n <= target - pledged, 'FULL', '承诺数量超过待认领缺口')
      pledged += n
      person.pledged += n
    } else if (type === 'withdraw') {
      ensure(n <= person.pledged - person.sent, 'BALANCE', '只能撤回本人尚未发出的承诺')
      pledged -= n
      person.pledged -= n
    } else if (type === 'ship') {
      ensure(n <= person.pledged - person.sent, 'BALANCE', '发出数量超过本人尚未发出的承诺')
      ensure(to && normalize(from) !== normalize(to), 'HANDOVER', '请指定不同的接收方')
      shipments.set(last, { shipment: last, from, to, quantity: n, remaining: n })
      sent += n
      person.sent += n
    } else {
      const parcel = shipments.get(entry.shipment)
      ensure(parcel && parcel.from === from && parcel.to === to, 'HANDOVER', '发出记录或接收方不匹配')
      ensure(n <= parcel.remaining, 'BALANCE', '实收超过这批仍在途的数量')
      parcel.remaining -= n
      received += n
      person.received += n
    }
  }
  const totals = {
    target,
    pledged,
    unclaimed: target - pledged,
    unshipped: pledged - sent,
    sent,
    inTransit: sent - received,
    received,
    unreceived: target - received,
  }
  return { totals, accounts, shipments }
}
function describeMovement(id, item) {
  return `需求 ${id} · ${item.from}${item.to ? ' → ' + item.to : ''} · ${actions[item.type]} ${item.quantity}${item.shipment ? ' · 发出 #' + item.shipment : ''}`
}
// Include only lines with a recorded pledge history. Old whole-order
// receipts do not tell us how much was shipped or how much is outstanding.
function splitTotals(rows) {
  let total
  for (const row of rows)
    if (row.split) {
      if (!total) total = { ...row.split }
      else for (const key of Object.keys(total)) total[key] += row.split[key]
    }
  return total
}
function deliveryFor(totals, entry) {
  if (totals.unreceived) return { owner: '', stage: 'active', delivery: null }
  return {
    owner: '',
    stage: 'done',
    delivery: {
      by: entry.by,
      at: entry.at,
      note: '分批全部收齐',
      confirmedBy: entry.to,
      received: totals.received,
    },
  }
}
function move(row, cmd, revision, ctx, units) {
  const type = oneOf(cmd.type, operations, '分批操作')
  const receive = type === 'receive'
  keys(
    cmd,
    [
      'type',
      'batchId',
      'id',
      'quantity',
      ...(receive ? ['shipment', 'confirmedBy'] : ['from']),
      ...(type === 'ship' ? ['to'] : []),
    ],
    '分批办理',
  )
  const by = label(ctx.actor, '经手人')
  const parcel = receive
    ? row.movements?.find((item) => item.type === 'ship' && item.revision === cmd.shipment)
    : null
  ensure(!receive || parcel, 'HANDOVER', '请选择本条需求的发出记录')
  const from = receive ? parcel.from : label(cmd.from ?? by, '承诺方')
  ensure(
    row.movements ||
      (type === 'pledge' && (!row.task.owner || row.task.owner === from) && !row.task.delivery),
    'HANDOVER',
    '请先核实原分工和异常，由原负责人开始分批承诺',
  )
  const entry = {
    type,
    quantity: cmd.quantity,
    from,
    to: receive
      ? label(cmd.confirmedBy ?? by, '实际接收方')
      : type === 'ship'
        ? label(cmd.to, '接收方')
        : '',
    shipment: receive ? cmd.shipment : 0,
    by,
    at: ctx.now,
    revision,
  }
  const movements = [...(row.movements || []), entry]
  const { totals } = ledger(units, movements)
  row.movements = movements
  row.version = revision
  row.task = deliveryFor(totals, entry)
  return describeMovement(row.id, entry)
}
function recordResult(plan, item, cmd, ctx) {
  ensure(!item.movements, 'HANDOVER', '分批需求请按发出记录登记实收')
  const task = progress(item.task, cmd, ctx)
  if (quantified(plan) && cmd.stage === 'done') {
    ensure(
      cmd.received === item.units,
      'QUANTITY',
      '整单完成须核实并填写全部实收数量。部分交付请使用分批办理',
    )
    ensure(!task.delivery.note, 'QUANTITY', '整单收齐请只填实收数量与确认人。有差异请登记异常或分批办理')
    ensure(task.delivery.confirmedBy, 'HANDOVER', '请记录整单实际确认人代号')
    task.delivery.received = cmd.received
  } else ensure(cmd.received === undefined, 'QUANTITY', '此操作不登记实收数量')
  return task
}
function restoreMovements(row, plan, entries) {
  if (row.task.delivery?.received !== undefined)
    ensure(
      quantified(plan) &&
        row.task.stage === 'done' &&
        row.task.delivery.received === Number(row.values.quantity),
      'QUANTITY',
      '交付数量与需求不一致',
    )
  if (entries === undefined) {
    const delivery = row.task.delivery
    if (delivery?.received !== undefined)
      ensure(delivery.confirmedBy && !delivery.note, 'HANDOVER', '整单实收缺少确认人或含未核实的说明')
    return
  }
  ensure(
    quantified(plan) && !row.excluded && Array.isArray(entries) && entries.length,
    'HANDOVER',
    '该记录不能包含分批交接',
  )
  const { totals } = ledger(Number(row.values.quantity), entries)
  const last = entries[entries.length - 1]
  const expected = deliveryFor(totals, last)
  const task = row.task
  const matches = !expected.delivery
    ? task.delivery === null
    : task.delivery &&
      Object.keys(expected.delivery).every((k) => expected.delivery[k] === task.delivery[k])
  ensure(
    last.revision <= row.version && !task.owner && task.stage === expected.stage && matches,
    'HANDOVER',
    '任务状态与分批记录不符',
  )
  row.movements = entries.map((e) => ({ ...e }))
}
function verifyMovements(batch, audit) {
  for (const row of batch.demands)
    for (const item of row.movements || []) {
      const log = audit[item.revision - 1]
      ensure(
        log?.batchId === batch.id &&
          log.by === item.by &&
          log.at === item.at &&
          log.message === describeMovement(row.id, item),
        'HANDOVER',
        '分批记录缺少对应的操作凭据',
      )
    }
}
function involved(row, actor) {
  return row.task.owner === actor || row.movements?.some((m) => m.from === actor || m.to === actor)
}
function summaryFor(row, actor) {
  const { totals, accounts, shipments } = ledger(row.units, row.movements)
  const account = accounts.get(actor)
  const available = account ? account.pledged - account.sent : 0
  const incoming = Array.from(shipments.values()).filter((s) => s.to === actor && s.remaining)
  return { ...totals, available, incoming: incoming.slice(0, 20), participant: !!account?.pledged }
}
module.exports = {
  operations,
  actions,
  quantified,
  ledger,
  move,
  recordResult,
  restoreMovements,
  verifyMovements,
  involved,
  summaryFor,
  splitTotals,
}
