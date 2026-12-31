const { ensure, keys, integer } = require('../validate')
const { label, inWindow } = require('../service')
const { list, normalize, timestamp } = require('./plan')

const steps = ['leader', 'publisher']
const confirmation = { leader: '领队确认排班', publisher: '转发人启用登记' }

// Slots have already passed verifyShifts (availability, qualifications and
// overlaps). A surplus on one shift cannot compensate a shortage elsewhere.
function staffing(batch) {
  let minimum = 0,
    assigned = 0,
    missing = 0
  for (const shift of batch.shifts) {
    minimum += shift.minimum
    assigned += shift.slots.length
    missing += Math.max(0, shift.minimum - shift.slots.length)
  }
  return { minimum, assigned, missing, ready: minimum > 0 && missing === 0 }
}
function registration(batch, now) {
  const plan = batch.plan
  const { minimum, assigned, missing, ready } = staffing(batch)
  const linked = !!plan.opening
  const count = batch.approvals?.length || 0
  const pending = plan.opening === 'dual' && ready ? steps[count] || '' : ''
  const from = timestamp(plan.from),
    until = timestamp(plan.until)
  const ended = !!batch.order || (until !== null && now >= until)
  let reason = ''
  if (ended) reason = '登记已截止'
  else if (linked && !minimum) reason = '请先设置有最低人数的班次'
  else if (linked && missing) reason = '岗位尚未配齐，暂停新登记'
  else if (pending) reason = '等待' + confirmation[pending]
  else if (!inWindow(now, from, until)) reason = '尚未到登记时间'
  return {
    open: !reason,
    reason,
    minimum,
    assigned,
    missing,
    confirmed: count,
    next: ended ? '' : pending,
  }
}
function requireOpen(batch, now) {
  const { open, reason } = registration(batch, now)
  ensure(open, 'WINDOW', reason)
}
function confirmOpening(batch, cmd, ctx, revision) {
  keys(cmd, ['type', 'batchId', 'step'], '开放确认')
  const { next, reason } = registration(batch, ctx.now)
  ensure(next && cmd.step === next, 'OPENING', reason || '本批无需再次确认')
  const by = label(ctx.actor, '确认人')
  ensure(
    !batch.approvals?.some((a) => normalize(a.by) === normalize(by)),
    'FORBIDDEN',
    '请由不同成员分别确认和启用',
  )
  batch.approvals ??= []
  batch.approvals.push({ step: next, by, at: ctx.now, revision })
  return confirmation[next]
}
function resetOpening(batch, cmd) {
  // The two people confirm the same schedule. Replacing a person can
  // leave staffing above the minimum and still change what was reviewed.
  const changed = [
    'configure',
    'addShift',
    'editShift',
    'assignShift',
    'removeShift',
    'schedule',
  ].includes(cmd.type)
  if (!batch.approvals || (!changed && staffing(batch).ready)) return ''
  delete batch.approvals
  return '，需重新确认开放'
}
function restoreOpening(batch, raw, audit) {
  const items = list(raw, 2, '开放确认')
  ensure(
    batch.plan.opening === 'dual' && items.length && staffing(batch).ready,
    'OPENING',
    '当前规则或岗位不符合开放条件',
  )
  let previous = 1
  const seen = new Set()
  batch.approvals = items.map((item, i) => {
    keys(item, ['step', 'by', 'at', 'revision'], '开放确认')
    const revision = integer(item.revision, '确认版本', previous + 1, audit.length)
    const by = label(item.by, '确认人'),
      step = steps[i]
    const record = audit[revision - 1]
    ensure(
      !seen.has(normalize(by)) &&
        item.step === step &&
        item.at === record.at &&
        by === record.by &&
        record.batchId === batch.id &&
        record.message === confirmation[step],
      'OPENING',
      '请核对开放确认顺序、经手人和操作记录',
    )
    previous = revision
    seen.add(normalize(by))
    return { step, by, at: item.at, revision }
  })
}
module.exports = {
  registration,
  requireOpen,
  confirmOpening,
  resetOpening,
  restoreOpening,
  steps,
  confirmation,
}
