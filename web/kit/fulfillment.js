const { html, dialog, modal } = require('../base')
const { form, number, select, field, grid } = require('./parts')
const { ledger, actions } = require('../../core/work/fulfillment')
const { localTime } = require('../../core/validate')

function balance(totals) {
  return html`<small>已承诺 ${totals.pledged} · 待认领 ${totals.unclaimed} · 认领待发 ${totals.unshipped} · 在途 ${totals.inTransit} · 已收 ${totals.received} · 尚未实收 ${totals.unreceived}</small>`
}
function movementForm(row, ui, run) {
  const admin = ui.role === 'admin'
  const own = admin ? ledger(row.units, row.movements) : null
  const totals = own?.totals || row.split || ledger(row.units).totals
  const available = admin ? totals.unshipped : row.split?.available
  const shipments = admin
    ? [...own.shipments.values()].filter((s) => s.remaining)
    : row.split?.incoming || []
  const choices = Object.entries(actions).filter(([k]) =>
    k === 'pledge' ? totals.unclaimed : k === 'receive' ? shipments.length : available,
  )
  const records = row.movements || []
  const description = html`<div class="note"><b>${row.resource} × ${row.units} · ${row.values?.code || row.code || '#' + row.id}</b>${balance(totals)}</div>
 ${
   records.length > 0 &&
   html`<details><summary>最近交接记录 · 共 ${records.length} 笔</summary>
 ${grid(
   ['版本', '操作', '交接双方', '数量', '经手记录'],
   records
     .slice(-20)
     .reverse()
     .map((e) => [
       '#' + e.revision,
       actions[e.type] + (e.shipment ? ' #' + e.shipment : ''),
       e.from + (e.to ? ' → ' + e.to : ''),
       e.quantity,
       e.by + ' · ' + localTime(e.at),
     ]),
 )}<small>完整记录请导出全批内部报表。</small></details>`
 }`
  if (!choices.length) return modal('分批明细', description, true)
  const owner = row.task?.owner
  const senders = admin
    ? [...own.accounts]
        .filter(([, p]) => p.pledged > p.sent)
        .map(([name, p]) => [name, name + ' · 待发 ' + (p.pledged - p.sent)])
    : []
  form(
    '分批办理',
    html`<div class="stack">${description}
 ${!row.split && html`<small>首次承诺后改为分批办理，保留原需求，不能整单改派或重置。实际收齐后系统自动完成。</small>`}
 ${select('action', '操作', choices, choices[0][0])}
 ${
   admin
     ? html`${owner ? html`<small>原负责人 · ${owner}</small>` : field('party', '承诺方代号', '', { required: true })}
 ${select('sender', '从哪一方的承诺中扣减', senders)}`
     : html`<small>本人代号 ${ui.actor} · 本人待发 ${available || 0}</small>`
 }
 ${field('to', '接收方代号', '', { required: true, placeholder: '与对方的执行人代号一致' })}
 ${select(
   'shipment',
   '核对发出记录',
   shipments.map((s) => [
     s.shipment,
     '#' + s.shipment + ' · ' + s.from + ' → ' + s.to + ' · 在途 ' + s.remaining,
   ]),
 )}
 ${admin && field('confirmedBy', '实际接收方代号', '', { required: true, placeholder: '请向接收方核实后填写' })}
 ${number('quantity', '本次数量', '', 1, row.units)}
 <small>按本次实际数量登记。撤回仅释放未发出的承诺，实收只冲减所选批次的在途数量。</small>
 </div>`,
    '记录本次操作',
    (f) => {
      const cmd = { id: row.id, type: f.action, quantity: +f.quantity }
      if (f.action === 'receive') {
        cmd.shipment = +f.shipment
        if (admin) cmd.confirmedBy = f.confirmedBy
      } else {
        if (admin) cmd.from = f.action === 'pledge' ? owner || f.party : f.sender
        if (f.action === 'ship') cmd.to = f.to
      }
      return run(cmd)
    },
    true,
  )
  const fields = dialog.querySelector('form').elements
  fields.action.onchange = () => {
    const action = fields.action.value
    for (const [name, show] of Object.entries({
      party: action === 'pledge',
      sender: action === 'withdraw' || action === 'ship',
      to: action === 'ship',
      shipment: action === 'receive',
      confirmedBy: action === 'receive',
    })) {
      const control = fields.namedItem(name)
      if (!control) continue
      control.disabled = !show
      control.closest('label').hidden = !show
    }
  }
  fields.action.onchange()
}
module.exports = { balance, movementForm }
