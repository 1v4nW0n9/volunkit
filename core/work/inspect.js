const { ensure, keys, parseTime, localTime, RuleError, singleLine } = require('../validate')
const { ledger, splitTotals } = require('./fulfillment')
const { parties, capacity, approvedMinutes } = require('../service')
const { forms, normalize, table, interval, formulaMark } = require('./plan')

function fields(input, plan, kind) {
  const names = Object.keys(table(plan, kind).fields)
  keys(input, names, '表格行')
  return Object.fromEntries(
    names.map((k) => {
      const v = input[k] ?? ''
      ensure(
        typeof v === 'string' && v.length <= (k === 'skills' ? 320 : 300),
        'LENGTH',
        '单元格过长，请检查列对应关系',
      )
      return [k, v]
    }),
  )
}
const collator =
  typeof Intl !== 'undefined' && Intl.Collator ? new Intl.Collator('zh-CN', { numeric: true }) : null
const byName = (a, b) => (collator ? collator.compare(a, b) : a.localeCompare(b))
function groups(rows, key) {
  const map = new Map()
  for (const row of rows) {
    const value = key(row)
    if (!map.has(value)) map.set(value, [])
    map.get(value).push(row)
  }
  return [...map.entries()].sort(([a], [b]) => byName(a, b))
}
const sum = (rows, key) => rows.reduce((n, r) => n + (r[key] || 0), 0)
const done = (rows) => rows.filter((r) => r.task.stage === 'done').length
function resources(rows) {
  return groups(rows, (r) => normalize(r.resource))
    .map(([, entries]) => ({
      name: entries[0].resource,
      lines: entries.length,
      units: sum(entries, 'units'),
    }))
    .sort((a, b) => b.units - a.units || byName(a.name, b.name))
}

function population(batch, kind) {
  const names = new Map()
  const shiftCodes = new Set(),
    attendance = new Set(),
    sessions = new Map()
  const session = (f) => normalize(f.member) + '/' + f.checkin.trim()
  if (kind === 'hours') {
    for (const s of batch.shifts)
      for (const slot of s.slots) {
        shiftCodes.add('S' + s.id + '-' + slot.person)
        if (slot.checkedAt)
          attendance.add(
            normalize(batch.volunteers[slot.person - 1].values.code) + '/' + localTime(slot.checkedAt),
          )
      }
  }
  for (const r of batch[kind]) {
    if (r.excluded) continue
    const code = normalize(r.values.code)
    if (code) names.set(code, (names.get(code) || 0) + 1)
    if (kind === 'hours') {
      const key = session(r.values)
      sessions.set(key, (sessions.get(key) || 0) + 1)
    }
  }
  const lines = batch[kind].map((row) => {
    const f = Object.fromEntries(Object.entries(row.values).map(([k, v]) => [k, v.trim()]))
    const errors = []
    const code = normalize(f.code)
    if (!code) errors.push('缺少编号')
    else if (names.get(code) > 1) errors.push('编号重复，请核对原始记录')
    if (
      Object.entries(f).some(([k, v]) => (k !== 'skills' && v.length > 48) || !singleLine(row.values[k]))
    )
      errors.push('字段过长、含换行或控制字符')
    if (Object.values(f).some((v) => v.includes(formulaMark)))
      errors.push('原表含公式、日期或错误，请填入核实后的值')
    const result = { ...row, values: f, errors }
    try {
      if (kind === 'volunteers') {
        if (!f.name) errors.push('缺少成员代号')
        Object.assign(result, interval(f.from, f.until))
        result.skills = f.skills
          .split(/[\s，、,]+/)
          .filter(Boolean)
          .map(normalize)
      } else if (kind === 'hours') {
        const key = session(f)
        if (shiftCodes.has(code) || attendance.has(key)) errors.push('与本批排班记录重合，请勿重复计时')
        if (f.member && f.checkin && sessions.get(key) > 1) errors.push('该成员在同一时间有多条工时记录')
        if (!f.member || !f.reviewer) errors.push('请提供成员和核定人代号')
        if (!f.checkin) errors.push('未签到，不计入工时')
        if (!/^[1-9]\d{0,3}$/.test(f.minutes)) errors.push('待核定或分钟数有误')
        if (!errors.length)
          result.minutes = approvedMinutes({
            checkedAt: parseTime(f.checkin),
            approvedBy: normalize(f.reviewer),
            member: normalize(f.member),
            minutes: Number(f.minutes),
            maximum: 1440,
          })
      } else {
        const plan = batch.plan
        Object.assign(result, forms[plan.form].demand(f, plan, errors))
        if (row.movements) result.split = ledger(result.units, row.movements).totals
        if (!errors.length)
          result.parties = parties(
            {
              requester: f.requester,
              beneficiary: f.beneficiary,
              notify: f.notify,
              confirmer: f.confirmer,
            },
            forms[plan.form].address ? '' : f.reference,
          )
      }
    } catch (error) {
      if (!(error instanceof RuleError)) throw error
      errors.push(error.message)
    }
    return result
  })
  return lines
}

function allocation(batch, lines) {
  const { plan } = batch
  const limits = new Map(),
    labels = new Map()
  function limit(key, n, title) {
    if (n) {
      limits.set(key, n)
      labels.set(key, title)
    }
  }
  limit('people', plan.limit, '全批')
  limit('children', plan.children, '儿童')
  const areas = new Map(),
    items = new Map(),
    roster = new Set(plan.roster.map(normalize))
  for (const { name, limit: n } of plan.areas) {
    areas.set(normalize(name), name)
    limit('area/' + normalize(name), n, plan.areaLabel)
  }
  for (const { name, limit: n } of plan.resources) {
    items.set(normalize(name), name)
    limit('resource/' + normalize(name), n, '资源')
  }
  const byId = new Map()
  for (const row of lines) {
    byId.set(row.id, row)
    if (row.excluded || row.errors.length) continue
    // Use the same keys for eligibility, accounting, handoff and worker grants.
    // Keep the submitted spelling in values for review.
    const area = normalize(row.area),
      item = normalize(row.resource)
    if (plan.areas.length && !areas.has(area)) row.errors.push(plan.areaLabel + '不在服务范围内')
    if (plan.resources.length && !items.has(item)) row.errors.push('资源未列入本批供应')
    if (!areas.has(area) && !plan.areas.length) areas.set(area, row.area)
    if (!items.has(item) && !plan.resources.length) items.set(item, row.resource)
    row.area = areas.get(area) ?? row.area
    row.resource = items.get(item) ?? row.resource
    const party = normalize(row.parties.beneficiary || row.account)
    row.priority = roster.has(party)
    if (roster.size && plan.strategy !== 'priority' && !row.priority)
      row.errors.push('服务对象不在名册内')
  }
  const pool = capacity(limits)
  const ordered = batch.order ? batch.order.map((id) => byId.get(id)) : lines
  for (const row of ordered) {
    if (row.excluded || row.errors.length) continue
    if (plan.strategy !== 'queue' && !batch.order) {
      row.wait = '待统一分配'
      continue
    }
    const account = 'account/' + normalize(row.account)
    limit(account, plan.perAccount, '同一服务对象')
    const claims = new Map([
      ['people', row.units],
      ['children', row.children || 0],
      [account, row.units],
      ['area/' + normalize(row.area), row.units],
      ['resource/' + normalize(row.resource), row.units],
    ])
    const missing = pool.reserve(claims)
    if (missing.length) row.wait = missing.map((key) => labels.get(key) + '限额不足').join('、')
  }
}
function inspect(batch, kind = 'demands') {
  const lines = population(batch, kind)
  if (kind === 'demands') allocation(batch, lines)
  const ready = [],
    issues = [],
    removed = [],
    waiting = []
  for (const r of lines) {
    if (r.excluded) removed.push(r)
    else if (r.errors.length) issues.push(r)
    else if (r.wait) waiting.push(r)
    else ready.push(r)
  }
  const report = { lines, ready, issues, removed, waiting }
  if (kind !== 'demands') return report
  ready.sort(
    (a, b) =>
      byName(a.area, b.area) ||
      byName(a.values.reference, b.values.reference) ||
      byName(a.values.code, b.values.code),
  )
  const areas = groups(ready, (r) => r.area).map(([name, rows]) => ({
    name,
    rows,
    resources: resources(rows),
    units: sum(rows, 'units'),
    done: done(rows),
    open: rows.filter((r) => r.task.stage === 'issue').length,
  }))
  return {
    ...report,
    areas,
    split: splitTotals(ready),
    resources: resources(ready),
    units: sum(ready, 'units'),
    children: sum(ready, 'children'),
    done: done(ready),
    accounts: new Set(ready.map((r) => normalize(r.account))).size,
    open: ready.filter((r) => r.task.stage === 'issue').length,
  }
}
// Restricted to one command. Only inspect the original batch or a completed
// replacement. Never carry derived rows between requests, roles or edits.
function reports() {
  const seen = new WeakMap()
  return (batch) => {
    if (!seen.has(batch)) seen.set(batch, inspect(batch))
    return seen.get(batch)
  }
}
module.exports = { fields, sum, done, resources, inspect, groups, reports }
