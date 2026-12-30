// Platform-free constraints shared by live WeChat activities and work batches.
const { ensure, keys, integer, oneOf, singleLine, noteText } = require('./validate')
const stages = ['pending', 'active', 'issue', 'done']
const partyKeys = ['requester', 'beneficiary', 'notify', 'confirmer']

function label(value, title, max = 48, optional = false) {
  ensure(
    singleLine(value) && value.trim().length <= max && (optional || value.trim()),
    'TEXT',
    `请检查${title}，限 ${max} 个字符，无换行`,
  )
  return value.trim()
}
function parties(input = {}, fallback = '') {
  keys(input, partyKeys, '服务关系')
  const result = {}
  for (const key of partyKeys) result[key] = label(input[key] ?? '', '服务关系代号', 48, true)
  result.requester ||= fallback
  result.beneficiary ||= fallback
  result.notify ||= result.beneficiary
  result.confirmer ||= result.beneficiary
  return result
}
function inWindow(now, from, until) {
  return (from === null || now >= from) && (until === null || now < until)
}

// A claim can consume multiple resources at once. Check every constraint
// before committing any debit, including a household's accumulated allowance.
function capacity(limits) {
  const used = new Map()
  const amount = (key) => used.get(key) || 0
  const remaining = (key) => (limits.get(key) == null ? null : limits.get(key) - amount(key))
  function reserve(claims) {
    const missing = []
    for (const [key, n] of claims) {
      integer(n, '资源数量', 0, 20000000)
      if (remaining(key) !== null && n > remaining(key)) missing.push(key)
    }
    if (!missing.length) for (const [key, n] of claims) used.set(key, amount(key) + n)
    return missing
  }
  return { amount, remaining, reserve }
}

function partySize(adults, children, household) {
  if (household) {
    integer(adults, '成人数', 1, 2000)
    integer(children, '儿童数')
  } else ensure(adults === 1 && children === 0, 'INVALID', '每个账号限约本人')
  return new Map([
    ['people', adults + children],
    ['children', children],
  ])
}
function approvedMinutes({ checkedAt, approvedBy, member, minutes, maximum }) {
  ensure(Number.isSafeInteger(checkedAt) && checkedAt > 0, 'ATTENDANCE', '必须先完成现场签到')
  ensure(approvedBy && approvedBy !== member, 'FORBIDDEN', '不能自行核定')
  return integer(minutes, '实际服务分钟', 1, maximum)
}

function newTask() {
  return { owner: '', stage: 'pending', delivery: null }
}
function receipt(input) {
  keys(input, ['by', 'at', 'note', 'confirmedBy', 'received'], '交付结果')
  return {
    by: label(input.by, '经手人', 64),
    at: integer(input.at, '交付时间', 1, 8640000000000000),
    note: noteText(input.note, '结果说明', 100, 'TEXT'),
    confirmedBy: label(input.confirmedBy, '确认人代号', 48, true),
    ...(input.received === undefined ? {} : { received: integer(input.received, '实收数量', 1, 9999) }),
  }
}
function readTask(input) {
  keys(input, ['owner', 'stage', 'delivery'], '任务')
  const stage = oneOf(input.stage, stages, '任务进度')
  const delivery = input.delivery === null ? null : receipt(input.delivery)
  ensure((stage === 'done' || stage === 'issue') === !!delivery, 'RESULT', '交付结果与进度不匹配')
  ensure(stage !== 'issue' || delivery.note, 'RESULT', '请填写异常说明')
  return { owner: label(input.owner, '任务负责人', 48, true), stage, delivery }
}
function progress(task, cmd, ctx) {
  ensure(task.stage !== 'done' || cmd.correct === true, 'CORRECTION', '请确认更正已完成的任务')
  const result = ['done', 'issue'].includes(cmd.stage)
  return readTask({
    owner: task.owner,
    stage: cmd.stage,
    delivery: result
      ? {
          by: ctx.actor,
          at: ctx.now,
          note: cmd.note ?? '',
          confirmedBy: cmd.stage === 'done' ? (cmd.confirmedBy ?? '') : '',
        }
      : null,
  })
}
module.exports = {
  stages,
  partyKeys,
  label,
  parties,
  inWindow,
  capacity,
  partySize,
  approvedMinutes,
  newTask,
  readTask,
  progress,
}
