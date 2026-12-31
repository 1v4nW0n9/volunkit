const { ensure, keys, integer, parseTime, oneOf, localTime } = require('../validate')
const { label, approvedMinutes } = require('../service')
const { inspect, groups, sum } = require('./inspect')
const { list, normalize } = require('./plan')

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
// Each person has a sorted set of non-overlapping half-open intervals.
// During validation insert only after the check, including within a single shift.
function prepare(shift) {
  const start = parseTime(shift.start)
  const skills = shift.requires
    .split(/[\s，、,]+/)
    .filter(Boolean)
    .map(normalize)
  return { start, end: start + shift.minutes * 60000, skills, shift }
}
function position(times, start) {
  let left = 0,
    right = times.length
  while (left < right) {
    const mid = (left + right) >>> 1
    if (times[mid].start < start) left = mid + 1
    else right = mid
  }
  return left
}
function reserve(index, person, interval) {
  const entry = index.get(person) || { times: [], minutes: 0 }
  entry.times.splice(position(entry.times, interval.start), 0, interval)
  entry.minutes += interval.shift.minutes
  index.set(person, entry)
}
function scheduleIndex(intervals) {
  const index = new Map()
  for (const interval of intervals)
    for (const slot of interval.shift.slots) reserve(index, slot.person, interval)
  return index
}
function available(interval, person, index) {
  const { start, end, skills } = interval
  if (person.start !== null && start < person.start) return false
  if (person.end !== null && end > person.end) return false
  if (skills.some((k) => !person.skills.includes(k))) return false
  const times = index.get(person.id)?.times
  if (!times) return true
  const i = position(times, start)
  return (i === 0 || times[i - 1].end <= start) && (i === times.length || times[i].start >= end)
}
function attendanceWindow(shift, at) {
  const starts = parseTime(shift.start)
  return at >= starts - 30 * 60000 && at < starts + shift.minutes * 60000
}
function attendanceDetails(shift, checkedAt, details) {
  keys(details, ['method', 'by', 'recordedAt', 'reason'], '签到依据')
  const method = oneOf(details.method, ['live', 'paper'], '签到方式')
  ensure(checkedAt && attendanceWindow(shift, checkedAt), 'WINDOW', '签到时间超出班次时段')
  const recordedAt = integer(details.recordedAt, '签到录入时间', checkedAt, 8640000000000000)
  if (method === 'live')
    ensure(
      recordedAt === checkedAt && details.reason === '',
      'ATTENDANCE',
      '现场签到不得回填时间或补录原因',
    )
  return {
    method,
    by: label(details.by, '签到登记人', 64),
    recordedAt,
    reason: method === 'paper' ? label(details.reason, '补录原因', 80) : '',
  }
}
// Use the same identity checks before committing and when restoring a file.
// Either the volunteer code or their displayed name may be the operator alias.
function reviewedMinutes(person, by, checkedAt, minutes, maximum) {
  const actor = normalize(label(by, '核定人', 64))
  ensure(actor !== normalize(person.name), 'FORBIDDEN', '不能自行核定')
  return approvedMinutes({
    checkedAt,
    approvedBy: actor,
    member: normalize(person.code),
    minutes,
    maximum,
  })
}
function verifyShifts(batch) {
  list(batch.shifts, 100, '班次')
  ensure(batch.plan.shifts || !batch.shifts.length, 'MODULE', '未启用班次')
  const people = new Map(inspect(batch, 'volunteers').ready.map((r) => [r.id, r]))
  const shifts = [],
    index = new Map()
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
    const interval = prepare(shift)
    for (const slot of list(slots, shift.maximum, '排班人员')) {
      keys(slot, ['person', 'checkedAt', 'minutes', 'by', 'at', 'attendance'], '出勤')
      const person = people.get(slot.person)
      ensure(
        person && available(interval, person, index),
        'SHIFT',
        '现有排班与人员、资质或可用时间不符，请先调整班次',
      )
      if (slot.checkedAt !== null) integer(slot.checkedAt, '签到时间', 1, 8640000000000000)
      // Pre-0.4 files have no recording metadata. Do not invent a paper trail.
      const attendance =
        slot.attendance === undefined ? null : attendanceDetails(shift, slot.checkedAt, slot.attendance)
      if (slot.minutes !== null) {
        ensure(batch.plan.hours, 'MODULE', '本批不核定工时')
        integer(
          slot.at,
          '核定时间',
          attendance ? Math.max(interval.start, attendance.recordedAt) : slot.checkedAt,
          8640000000000000,
        )
        reviewedMinutes(person.values, slot.by, slot.checkedAt, slot.minutes, shift.minutes)
      } else ensure(slot.at === null && slot.by === '', 'SHIFT', '未核定记录不能有核定信息')
      reserve(index, person.id, interval)
      const { person: id, checkedAt, minutes, by, at } = slot
      shift.slots.push({ person: id, checkedAt, minutes, by, at, ...(attendance ? { attendance } : {}) })
    }
  }
  return shifts
}
const slot = (person) => ({ person, checkedAt: null, minutes: null, by: '', at: null })
function choices(batch, shift) {
  const index = scheduleIndex(batch.shifts.map(prepare))
  const interval = prepare(shift)
  return inspect(batch, 'volunteers').ready.filter((p) => available(interval, p, index))
}
// Fill the most constrained shifts first, preferring less scheduled time.
// One index per operation, never shared across edits or changes of eligibility.
function suggest(batch) {
  const shifts = batch.shifts.map((s) => ({ ...s, slots: s.slots.slice() }))
  const intervals = shifts.map(prepare)
  const index = scheduleIndex(intervals)
  const ready = inspect(batch, 'volunteers').ready
  const candidates = intervals
    .filter(({ shift }) => shift.slots.length < shift.minimum)
    .map((interval) => ({
      interval,
      people: ready.filter((person) => available(interval, person, index)),
    }))
  candidates.sort((a, b) => a.people.length - b.people.length)
  const minutes = (p) => index.get(p.id)?.minutes || 0
  const additions = []
  for (const { interval, people } of candidates) {
    const { shift } = interval
    people.sort((a, b) => minutes(a) - minutes(b))
    for (const person of people) {
      if (shift.slots.length >= shift.minimum) break
      if (!available(interval, person, index)) continue
      shift.slots.push(slot(person.id))
      additions.push({ shift: shift.id, person: person.id })
      reserve(index, person.id, interval)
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
  if (cmd.type === 'checkin' || cmd.type === 'backfill') {
    const paper = cmd.type === 'backfill'
    keys(cmd, ['type', 'shiftId', 'batchId', 'person', ...(paper ? ['actual', 'reason'] : [])], '签到')
    ensure(!found.checkedAt, 'DUPLICATE', '已签到')
    ensure(
      batch.volunteers[cmd.person - 1].source !== 'activity',
      'ATTENDANCE',
      '请在原活动登记签到，避免重复计时',
    )
    const actual = paper ? parseTime(cmd.actual) : ctx.now
    ensure(
      actual <= ctx.now && attendanceWindow(shift, actual),
      'WINDOW',
      '签到限开班前 30 分钟至班次结束前，不能预填未来时间。已结束请核对纸质记录后补录',
    )
    found.checkedAt = actual
    found.attendance = attendanceDetails(shift, actual, {
      method: paper ? 'paper' : 'live',
      recordedAt: ctx.now,
      by: ctx.actor,
      reason: paper ? cmd.reason : '',
    })
    return (
      title + (paper ? '补录签到 ' + localTime(actual) + ' · ' + found.attendance.reason : '登记签到')
    )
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
    delete found.attendance
    return title + '撤回签到 · ' + reason
  }
  oneOf(cmd.type, ['approve'], '排班操作')
  ensure(batch.plan.hours, 'MODULE', '本批不计工时')
  ensure(found.minutes === null, 'DUPLICATE', '已核定')
  ensure(found.checkedAt, 'ATTENDANCE', '必须先签到')
  ensure(
    batch.volunteers[cmd.person - 1].source !== 'activity',
    'ATTENDANCE',
    '请在原活动核定工时，避免重复计时',
  )
  ensure(
    ctx.now >= parseTime(shift.start) &&
      ctx.now >= (found.attendance?.recordedAt || found.checkedAt) &&
      attendanceWindow(shift, found.checkedAt),
    'WINDOW',
    '请在开班和签到后核定，历史签到时间异常时请先更正',
  )
  found.minutes = reviewedMinutes(
    batch.volunteers[cmd.person - 1].values,
    ctx.actor,
    found.checkedAt,
    cmd.minutes,
    shift.minutes,
  )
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
module.exports = { attendanceWindow, choices, suggest, verifyShifts, schedule, ledger }
