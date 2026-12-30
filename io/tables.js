const { ensure, integer } = require('../core/validate')
const { MAX_ROWS, normalize } = require('../core/work/plan')
const MAX_FILE = 3 * 1024 * 1024
const MAX_COLS = 120
const aliases = {
  code: [
    '编号',
    '明细号',
    '明细编号',
    '预约编号',
    '登记编号',
    '订单号',
    '订单编号',
    '单号',
    '序号',
    '需求编号',
    '服务编号',
    '记录编号',
  ],
  area: ['楼栋', '楼号', '栋号', '楼栋号', '楼座', '小组', '分组', '区域', '组别'],
  reference: [
    '房号',
    '房号（含单元）',
    '单元房号',
    '门牌',
    '室号',
    '门牌号',
    '家庭代号',
    '参加人代号',
    '预约称呼',
  ],
  resource: ['品名', '品种', '货品', '商品', '物资', '商品名称', '套餐名称'],
  quantity: ['数量', '件数', '订购数量', '商品数量'],
  method: ['领取方式', '配送方式', '取货方式'],
  requester: ['代订人代号'],
  beneficiary: ['受益人代号'],
  notify: ['通知人代号'],
  confirmer: ['签收人代号'],
  name: ['姓名', '成员', '志愿者', '称呼', '成员代号'],
  skills: ['资格', '证书'],
  member: ['成员', '姓名', '成员编号'],
  reviewer: ['核定人', '审批人'],
  minutes: ['服务分钟', '工时分钟'],
  adults: ['成人', '成人数量'],
  children: ['儿童', '儿童数量'],
}
const heading = (s) => normalize(s).replace(/\s/g, '')

function sheet(records, name = '') {
  const lines = records.filter((r) => r.cells.some((c) => c.trim()))
  ensure(lines.length >= 2 && lines.length <= MAX_ROWS + 1, 'ROWS', '请提供一行表头和 1 至 2000 行明细')
  const width = Math.max(...lines.map((r) => r.cells.length))
  ensure(width >= 2 && width <= MAX_COLS, 'COLS', '请检查表格，应有 2 至 120 列。支持逗号或制表符分隔')
  const [head, ...rows] = lines
  const titles = Array.from({ length: width }, (_, i) => (head.cells[i] || '').trim())
  return { name, titles, rows }
}
function mappingFor({ titles }, spec) {
  return Object.entries(spec.fields).map(([field, title]) => {
    const matches = new Set([title, ...(aliases[field] || [])].map(heading))
    const found = titles.map((v, j) => (matches.has(heading(v)) ? j : -1)).filter((j) => j !== -1)
    return found.length === 1 ? found[0] : -1
  })
}

// CSV and clipboard TSV share the same quoted field rules. Remember the
// physical start line even when a quoted field contains a line break.
function delimited(value) {
  ensure(
    typeof value === 'string' &&
      value.length <= MAX_FILE &&
      new TextEncoder().encode(value).length <= MAX_FILE,
    'SIZE',
    '表格或粘贴内容不能超过 3 MB',
  )
  const text = value.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')
  const header = text
    .trimStart()
    .split('\n', 1)[0]
    .replace(/"(?:[^"]|"")*"/g, '')
  const delimiter = header.includes('\t') ? '\t' : ','
  const records = []
  let cells = [],
    field = '',
    quoted = false,
    closed = false,
    line = 1,
    sourceRow = 1
  function cell() {
    ensure(cells.length < MAX_COLS, 'COLS', '每行最多 120 列')
    cells.push(field)
    field = ''
    closed = false
  }
  for (let i = 0; i <= text.length; i++) {
    const c = i === text.length ? '\n' : text[i]
    if (c === '\n') line++
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        field += '"'
        i++
      } else if (c === '"') {
        closed = true
        quoted = false
      } else field += c
      continue
    }
    if (c === '\n') {
      cell()
      if (cells.some((v) => v.trim())) records.push({ cells, sourceRow })
      ensure(records.length <= MAX_ROWS + 1, 'ROWS', '一批最多 2000 条明细')
      sourceRow = line
      cells = []
    } else if (c === delimiter) cell()
    else if (c === '"' && !field && !closed) quoted = true
    else {
      ensure(!closed, 'CSV', `第 ${sourceRow} 行引号后应为分隔符`)
      field += c
    }
  }
  ensure(!quoted, 'CSV', `第 ${sourceRow} 行有未闭合的引号`)
  return sheet(records, delimiter === '\t' ? '制表符表格' : 'CSV')
}

function mapRows(input, spec, mapping = mappingFor(input, spec)) {
  const fields = Object.keys(spec.fields),
    headers = Object.values(spec.fields)
  ensure(Array.isArray(mapping) && mapping.length === headers.length, 'MAPPING', '请核对列对应关系')
  const chosen = new Set()
  mapping.forEach((column, i) => {
    if (column === -1 && !spec.required.includes(fields[i])) return
    ensure(column !== -1, 'MAPPING', '请为“' + headers[i] + '”指定一列')
    integer(column, '表格列号', 0, input.titles.length - 1)
    ensure(!chosen.has(column), 'MAPPING', '同一列不能对应多个字段')
    chosen.add(column)
  })
  const rows = []
  for (const { sourceRow, cells, dates } of input.rows) {
    const values = mapping.map((i, j) =>
      dates?.[i] && ['from', 'until', 'checkin'].includes(fields[j]) ? dates[i] : (cells[i] ?? ''),
    )
    if (!values.some((v) => v.trim())) continue
    ensure(
      values.every((v) => v.length <= 300),
      'SIZE',
      `原表第 ${sourceRow} 行内容超过 300 个字符，请检查所选列`,
    )
    rows.push({ line: sourceRow, values: Object.fromEntries(fields.map((k, i) => [k, values[i]])) })
  }
  ensure(rows.length, 'EMPTY', '所选的列没有数据，请重新对应')
  return rows
}

module.exports = { MAX_FILE, MAX_COLS, sheet, delimited, mappingFor, mapRows }
