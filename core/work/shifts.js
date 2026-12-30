const { ensure, keys, integer, parseTime, oneOf } = require('../validate')
const { label, approvedMinutes } = require('../service')
const { inspect, groups, sum } = require('./inspect')
const { list, normalize } = require('./plan')

const startTime = (shift) => parseTime(shift.start)
const endTime = (shift) => startTime(shift) + shift.minutes * 60000
function definition(input) {
  keys(input, ['role', 'area', 'requires', 'start', 'minutes', 'minimum', 'maximum'], '班次')
  parseTime(input.start)
  const minimum = integer(input.minimum, '最低人数', 0, 500)
  return {
    role: label(input.role, '岗位', 24),
    area: label(input.area, '服务区域', 32, true),
    requires: label(input.requires, '必备资质', 48, true),
    start: input.start,
    minutes: integer(input.minutes, '时长', 1, 1440),
    minimum,
    maximum: integer(input.maximum, '人数上限', Math.max(1, minimum), 500),
  }
}
function candidate(shift, person, others) {
  if (person.start !== null && startTime(shift) < person.start) return '未到可用时间'
  if (person.end !== null && endTime(shift) > person.end) return '超过可用时间'
  const skills = shift.requires.split(/[\s，、,]+/).filter(Boolean)
  if (skills.some((k) => !person.skills.includes(normalize(k)))) return '缺少必备资质'
  if (
    others.some(
      (s) =>
        s.slots.some((p) => p.person === person.id) &&
        startTime(s) < endTime(shift) &&
        endTime(s) > startTime(shift),
    )
  )
    return '已有重叠班次'
  return ''
}
function verifyShifts(batch) {
  list(batch.shifts, 100, '班次')
  ensure(batch.plan.shifts || !batch.shifts.length, 'MODULE', '未启用班次')
  const people = new Map(inspect(batch, 'volunteers').ready.map((r) => [r.id, r]))
  const shifts = []
  for (const entry of batch.shifts) {
    keys(
      entry,
      ['id', 'role', 'area', 'requires', 'start', 'minutes', 'minimum', 'maximum', 'slots'],
      '班次',
    )
    const { id, slots, ...raw } = entry
    const shift = { id, ...definition(raw), slots: [] }
    ensure(id === shifts.length + 1, 'SHIFT', '班次编号不连续')
    shifts.push(shift)
    for (const slot of list(slots, shift.maximum, '排班人员')) {
      keys(slot, ['person', 'checkedAt', 'minutes', 'by', 'at'], '出勤')
      const person = people.get(slot.person)
      ensure(
        person && !candidate(shift, person, shifts),
        'SHIFT',
        '现有排班与人员、资质或可用时间不符，请先调整班次',
      )
      if (slot.checkedAt !== null) integer(slot.checkedAt, '签到时间', 1, 8640000000000000)
      if (slot.minutes !== null) {
        ensure(batch.plan.hours, 'MODULE', '本批不核定工时')
        integer(slot.at, '核定时间', slot.checkedAt, 8640000000000000)
        const actor = normalize(label(slot.by, '核定人', 64))
        ensure(actor !== normalize(person.values.name), 'FORBIDDEN', '不能自行核定')
        approvedMinutes({
          checkedAt: slot.checkedAt,
          approvedBy: actor,
          member: normalize(person.values.code),
          minutes: slot.minutes,
          maximum: shift.minutes,
        })
      } else ensure(slot.at === null && slot.by === '', 'SHIFT', '未核定记录不能有核定信息')
      shift.slots.push({ ...slot })
    }
  }
  return shifts
}
const slot = (person) => ({ person, checkedAt: null, minutes: null, by: '', at: null })
function choices(batch, shift) {
  return inspect(batch, 'volunteers').ready.filter((p) => !candidate(shift, p, batch.shifts))
}
// A deterministic, reviewable suggestion. Fill the most constrained shifts
// first, and prefer someone with less scheduled time when possible.
function suggest(batch) {
  const shifts = batch.shifts.map((s) => ({ ...s, slots: s.slots.slice() }))
  const candidates = shifts.map((shift) => ({ shift, people: choices(batch, shift) }))
  candidates.sort((a, b) => a.people.length - b.people.length)
  const assigned = new Map()
  function count(person, minutes) {
    assigned.set(person, (assigned.get(person) || 0) + minutes)
  }
  for (const s of shifts) for (const p of s.slots) count(p.person, s.minutes)
  const additions = []
  for (const { shift, people } of candidates) {
    people.sort((a, b) => (assigned.get(a.id) || 0) - (assigned.get(b.id) || 0))
    for (const person of people) {
      if (shift.slots.length >= shift.minimum) break
      if (candidate(shift, person, shifts)) continue
      shift.slots.push(slot(person.id))
      additions.push({ shift: shift.id, person: person.id })
      count(person.id, shift.minutes)
    }
  }
  return { shifts, additions }
}
function schedule(batch, cmd, ctx) {
  ensure(batch.plan.shifts, 'MODULE', '本批未启用排班')
  if (cmd.type === 'addShift') {
    const shift = { id: batch.shifts.length + 1, ...definition(cmd.shift), slots: [] }
    batch.shifts.push(shift)
    return '新增班次 ' + shift.id + ' · ' + shift.role
  }
  if (cmd.type === 'schedule') {
    const result = suggest(batch)
    ensure(result.additions.length, 'SHIFT', '当前没有符合条件的可补岗位')
    batch.shifts = result.shifts
    return '按可用时间和资质安排 ' + result.additions.length + ' 人次'
  }
  const shift = batch.shifts.find((s) => s.id === cmd.shiftId)
  ensure(shift, 'SHIFT', '找不到班次')
  if (cmd.type === 'editShift') {
    ensure(!shift.slots.some((p) => p.checkedAt), 'ATTENDANCE', '已有出勤，请保留原班次')
    const updated = definition(cmd.shift)
    ensure(updated.maximum >= shift.slots.length, 'FULL', '请先调整已安排人数')
    const old = shift.start + ' ' + shift.role
    Object.assign(shift, updated)
    return '调整班次 ' + shift.id + ' · ' + old + ' → ' + shift.start + ' ' + shift.role
  }
  const title = '班次 ' + shift.id + ' · 成员 ' + cmd.person + ' · '
  const found = shift.slots.find((p) => p.person === cmd.person)
  if (cmd.type === 'assignShift') {
    ensure(shift.slots.length < shift.maximum, 'FULL', '班次已满')
    ensure(
      choices(batch, shift).some((p) => p.id === cmd.person),
      'SHIFT',
      '成员、可用时间、资质或排班冲突',
    )
    shift.slots.push(slot(cmd.person))
    return title + '安排岗位'
  }
  ensure(found, 'SHIFT', '请先安排岗位')
  if (cmd.type === 'removeShift') {
    ensure(!found.checkedAt, 'ATTENDANCE', '已签到，不可移除')
    shift.slots = shift.slots.filter((s) => s !== found)
    return title + '移出班次'
  }
  if (cmd.type === 'checkin') {
    ensure(!found.checkedAt, 'DUPLICATE', '已签到')
    found.checkedAt = ctx.now
    return title + '登记签到'
  }
  if (cmd.type === 'correctAttendance') {
    ensure(found.checkedAt, 'ATTENDANCE', '尚未签到')
    ensure(
      batch.volunteers[cmd.person - 1].source !== 'activity',
      'ATTENDANCE',
      '原活动转入的记录请在来源端核实',
    )
    const reason = label(cmd.reason, '更正原因', 80)
    if (found.minutes !== null) {
      const old = found.minutes
      Object.assign(found, { minutes: null, at: null, by: '' })
      return title + '撤回核定 ' + old + ' 分钟，待重新核定 · ' + reason
    }
    found.checkedAt = null
    return title + '撤回签到 · ' + reason
  }
  oneOf(cmd.type, ['approve'], '排班操作')
  ensure(batch.plan.hours, 'MODULE', '本批不计工时')
  ensure(found.minutes === null, 'DUPLICATE', '已核定')
  found.minutes = approvedMinutes({
    checkedAt: found.checkedAt,
    approvedBy: ctx.actor,
    member: batch.volunteers[cmd.person - 1].values.name,
    minutes: cmd.minutes,
    maximum: shift.minutes,
  })
  found.at = ctx.now
  found.by = ctx.actor
  return title + '核定 ' + cmd.minutes + ' 分钟'
}

function ledger(batch) {
  const rows = inspect(batch, 'hours').ready.map((r) => ({
    code: r.values.code,
    member: r.values.member,
    minutes: r.minutes,
    by: r.values.reviewer,
    checkin: parseTime(r.values.checkin),
    source: '导入',
  }))
  for (const s of batch.shifts)
    for (const p of s.slots) {
      if (p.minutes === null) continue
      const person = batch.volunteers[p.person - 1].values
      rows.push({
        code: `S${s.id}-${p.person}`,
        member: person.code,
        minutes: p.minutes,
        by: p.by,
        checkin: p.checkedAt,
        source: s.role,
      })
    }
  const persons = groups(rows, (r) => normalize(r.member)).map(([, entries]) => ({
    name: entries[0].member,
    count: entries.length,
    minutes: sum(entries, 'minutes'),
  }))
  return { rows, persons, minutes: sum(rows, 'minutes') }
}
module.exports = { choices, suggest, verifyShifts, schedule, ledger }
