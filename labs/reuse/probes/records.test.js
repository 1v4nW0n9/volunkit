const test = require('node:test')
const assert = require('node:assert/strict')
const ExcelJS = require('exceljs')
const { parse } = require('csv-parse/sync')
const { stringify } = require('csv-stringify/sync')
const { fixture } = require('../../../tests/fixture')
const { previewRoster, safeCsv, approvedRows, exportExample } = require('./records')

async function roundTrip(f) {
  // Read only bytes created in this process, never third-party XLSX uploads.
  const bytes = await exportExample(f.event('owner'), f.send('admin', 'report').csv)
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(bytes)
  assert.deepEqual(
    book.worksheets.map((s) => s.name),
    ['本场汇总', '本场有效预约', '全队已核定工时'],
  )
  for (const sheet of book.worksheets) {
    sheet.eachRow((row) =>
      row.eachCell((cell) => {
        assert.notEqual(cell.type, ExcelJS.ValueType.Formula)
        assert.notEqual(cell.type, ExcelJS.ValueType.Hyperlink)
      }),
    )
  }
  return book.worksheets.map((sheet) =>
    sheet
      .getSheetValues()
      .slice(2)
      .map((row) => row.slice(1)),
  )
}

test('ExcelJS and Node CSV round-trip actual VolunKit projections without conflating households and approved minutes', async () => {
  const f = fixture(),
    token = f.open()
  const name = '=1+2'
  f.reserve(token, 'guest', { name, adults: 1, children: 2 })
  f.reserve(token, 'second', { name: '已取消', adults: 2, children: 1 })
  assert.equal(f.event().status.audience.count, 2)
  f.act('second', 'release')
  f.act('owner', 'start')
  f.act('member', 'checkin', { code: '628316' })
  const title = f.event().title
  const [totals, families, before] = await roundTrip(f)
  assert.deepEqual(totals, [[title, 1, 1, 2, 3]])
  assert.deepEqual(families, [[name, 1, 2, 3]])
  assert.deepEqual(before, [])
  f.throws(() => f.act('owner', 'settle', { userId: 'member', minutes: 105 }), 'STAGE')
  f.kickoff()
  assert.deepEqual((await roundTrip(f))[2], [])
  f.act('owner', 'settle', { userId: 'member', minutes: 105 })
  const [afterTotals, afterFamilies, minutes] = await roundTrip(f)
  assert.deepEqual(afterTotals, totals)
  assert.deepEqual(afterFamilies, families)
  assert.deepEqual(minutes, approvedRows(f.send('admin', 'report').csv))
  assert.equal(minutes.length, 1)
  assert.deepEqual(minutes[0].slice(1), ['林溪', title, 105])
  assert.ok(!JSON.stringify(minutes).includes(token))
  assert.ok(!JSON.stringify(minutes).includes('628316'))
})

test('Chinese text, embedded quotes and line breaks survive CSV, including guarded whitespace and full-width formula prefixes', () => {
  const raw = ['名字,分组', '白鹭"小组"', '换行\n内容', '\t+1', '  =2', '-1', '@A1', '  ＋3']
  const encoded = safeCsv([raw])
  assert.ok(encoded.startsWith('\uFEFF'))
  const [row] = parse(encoded, { bom: true })
  assert.deepEqual(
    row,
    raw.map((value, i) => (i < 3 ? value : "'" + value)),
  )
  const [plain] = parse(stringify([['  =2']], { escape_formulas: true }))
  assert.equal(plain[0], '  =2', 'the pinned library alone does not guard this case')
})

test('roster preflight requires exact IDs even for namesakes and never writes to the directory', () => {
  const id = 'u' + 'a'.repeat(32),
    other = 'u' + 'b'.repeat(32),
    inactive = 'u' + 'c'.repeat(32)
  const directory = new Map([
    [id, { name: '小禾', status: 'active' }],
    [other, { name: '小禾', status: 'active' }],
    [inactive, { name: '小禾', status: 'declined' }],
  ])
  const original = structuredClone(directory)
  const header = '内部标识,称呼,分组\r\n'
  const first = id + ',小禾,第一组'
  const check = (csv) => previewRoster(csv, directory, ['第一组', '第二组'])
  assert.deepEqual(check('\uFEFF' + header + first + '\r\n' + other + ',小禾,第二组'), [
    { row: 2, id, group: '第一组' },
    { row: 3, id: other, group: '第二组' },
  ])
  for (const invalid of [
    '',
    header,
    '称呼,称呼,分组\n' + first,
    '内部标识,称呼,权限\n' + first,
    header + first + '\n' + first,
    header + first + ',管理员',
    header + 'u' + 'e'.repeat(32) + ',小禾,第一组',
    header + inactive + ',小禾,第一组',
    header + id + ',不匹配,第一组',
    header + id + ',小禾,第三组',
    header + id + ',  =1,第一组',
    header + id + ',小禾,"第一组',
    header + id + ',小禾,' + '长'.repeat(260),
    header + Array(201).fill(first).join('\n'),
    '大'.repeat(22000),
  ])
    assert.throws(() => check(invalid))
  assert.deepEqual(directory, original)
  assert.throws(
    () => check(header + first + ',额外列'),
    (error) =>
      error.code === 'CSV_FORMAT' &&
      !JSON.stringify(error).includes(id) &&
      !error.message.includes('小禾'),
  )
})
