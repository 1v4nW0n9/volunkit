// Local format experiments only. No file uploads, credentials, database or production routes.
const ExcelJS = require('exceljs')
const { parse } = require('csv-parse/sync')
const { stringify } = require('csv-stringify/sync')
const { ensure, RuleError } = require('../../../core/validate')

const header = ['内部标识', '称呼', '分组']
const formula = /^[\s\u0000-\u001f]*[=\-+@＝－＋＠\t\r\n]/

function previewRoster(input, directory, groups) {
  ensure(typeof input === 'string' && Buffer.byteLength(input) <= 64 * 1024, 'SIZE', '文件过大')
  // An array preserves duplicate headers. No implicit column name mapping or type coercion.
  let parsed
  try {
    parsed = parse(input, { bom: true, max_record_size: 256 })
  } catch (error) {
    // CSV parse errors may contain the whole offending record, including names.
    if (!error.code?.startsWith('CSV_')) throw error
    throw new RuleError('CSV_FORMAT', '请检查 CSV 的引号、列数和记录长度')
  }
  const [columns, ...rows] = parsed
  ensure(
    columns?.length === header.length && columns.every((key, i) => key === header[i]),
    'HEADER',
    '请使用指定列',
  )
  ensure(rows.length > 0 && rows.length <= 200, 'COUNT', '每次预检 1 至 200 条')
  const ids = new Set()
  return rows.map(([id, name, group], i) => {
    const row = i + 2
    ensure(/^u[a-f0-9]{32}$/.test(id) && !ids.has(id), 'ID', `第 ${row} 条记录标识无效或重复`)
    ids.add(id)
    ensure(
      [name, group].every(
        (value) => value.trim() && !/[\u0000-\u001f\u007f]/.test(value) && !formula.test(value),
      ),
      'TEXT',
      `第 ${row} 条记录内容无效`,
    )
    const member = directory.get(id)
    ensure(
      member?.status === 'active' && member.name === name,
      'MEMBER',
      `第 ${row} 条记录须人工核对成员`,
    )
    ensure(groups.includes(group), 'GROUP', `第 ${row} 条记录分组无效`)
    return { row, id, group }
  })
}

function safeCsv(rows) {
  // csv-stringify checks the first character. Guard leading whitespace as well.
  return stringify(
    rows.map((row) =>
      row.map((value) => (typeof value === 'string' && formula.test(value) ? "'" + value : value)),
    ),
    { bom: true, quoted: true, escape_formulas: true, record_delimiter: 'windows' },
  )
}

function approvedRows(csv) {
  return parse(csv, { bom: true, columns: true }).map((row) => [
    row['编号'],
    row['成员'],
    row['活动'],
    Number(row['核定分钟']),
  ])
}

// The first two sheets describe one event. The last sheet covers the administrator's
// team-wide ledger. Never join these by title, name or clock time.
async function exportExample(event, reportCsv) {
  const workbook = new ExcelJS.Workbook()
  function sheet(title, headings, data, widths) {
    const page = workbook.addWorksheet(title, { views: [{ state: 'frozen', ySplit: 1 }] })
    page.columns = widths.map((width) => ({ width }))
    page.addRow(headings)
    page.addRows(data)
    const head = page.getRow(1)
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } }
    head.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF116654' } }
    head.height = 24
    return page
  }
  const { count, adults, children, people } = event.status.audience
  sheet(
    '本场汇总',
    ['活动', '有效家庭', '成人', '儿童', '总人数'],
    [[event.title, count, adults, children, people]],
    [34, 16, 12, 12, 12],
  )
  sheet(
    '本场有效预约',
    ['成人称呼', '成人', '儿童', '总人数'],
    event.reservations.map((row) => [row.name, row.adults, row.children, row.adults + row.children]),
    [26, 12, 12, 12],
  )
  sheet(
    '全队已核定工时',
    ['编号', '成员', '活动', '核定分钟'],
    approvedRows(reportCsv),
    [19, 20, 34, 16],
  )
  return workbook.xlsx.writeBuffer()
}

module.exports = { previewRoster, safeCsv, approvedRows, exportExample }
