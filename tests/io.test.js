const { test } = require('node:test')
const assert = require('node:assert/strict')
const { unzipSync, strFromU8 } = require('fflate')
const { table, defaults, formulaMark } = require('../core/work/plan')
const { delimited, mapRows, mappingFor, sheet } = require('../io/tables')
const { csv } = require('../core/csv')
const { writeExcel } = require('../io/excel')
const { template, announcement, sheets } = require('../io/reports')
const { example } = require('../demo/projects')
const { NOW } = require('./fixture')

test('delimited files preserve field boundaries, Chinese text, identifiers and original physical lines', () => {
  const spec = table(defaults('materials'), 'demands')
  const rows = delimited(
    '\uFEFF单号,楼栋,房号,品名,份数,说明\r\n001,1栋,101,"米,""面""",2,"未映射的\n内容"\r\n\r\n002,商务楼,701,苹果,1,提醒',
  )
  const mapped = mapRows(rows, spec)
  assert.deepEqual(
    mapped.map((r) => r.line),
    [2, 5],
  )
  assert.equal(mapped[0].values.resource, '米,"面"')
  assert.equal(mapped[0].values.code, '001')
  assert.doesNotMatch(JSON.stringify(mapped), /未映射|提醒/)
  assert.equal(
    mapRows(delimited('成员编号\t成员代号\nM1\t海棠'), table(defaults('individual'), 'volunteers'))[0]
      .values.code,
    'M1',
  )
  for (const unsafe of ['=1', '  +1', '@name', '-2', '＝1', '\tcommand']) {
    assert.ok(csv([[unsafe]]).startsWith('\uFEFF"\''))
  }
  assert.equal(csv([['001', '米,面', '甲"乙']]), '\uFEFF"001","米,面","甲""乙"\r\n')
})
test('unmapped or ambiguous required headings never silently shift a column', () => {
  const spec = table(defaults('family'), 'demands')
  const data = delimited('预约编号,编号,家庭代号,成人,儿童\n001,B,家庭甲,1,2')
  const mapping = mappingFor(data, spec)
  assert.equal(mapping[0], -1)
  assert.throws(() => mapRows(data, spec), /指定一列/)
  mapping[0] = 1
  assert.equal(mapRows(data, spec, mapping)[0].values.code, 'B')
  mapping[0] = mapping[1]
  assert.throws(() => mapRows(data, spec, mapping), /同一列/)
  assert.throws(() => delimited('A,B\n1,"不完整'), /引号/)
  assert.throws(() => delimited('A,B\n' + Array(2002).join('1,2\n')), /2000/)
  assert.throws(() => delimited('A,'.repeat(121) + '\nx,y'), /120/)
  assert.throws(() => delimited('很'.repeat(1048577)), /3 MB/)
})
test('typed dates are consumed only by explicit time columns, and published reports stay inert', () => {
  const matrix = sheet([
    { sourceRow: 1, cells: ['记录编号', '成员代号', '签到时间', '核定分钟', '核定人代号'] },
    {
      sourceRow: 3,
      cells: ['007', formulaMark, formulaMark, '90', '审核员'],
      dates: { 1: '2026-03-01 09:00', 2: '2026-04-03 14:30' },
    },
  ])
  const values = mapRows(matrix, table(defaults('family'), 'hours'))[0].values
  assert.equal(values.checkin, '2026-04-03 14:30')
  assert.equal(values.member, formulaMark)
  const files = unzipSync(
    writeExcel([
      {
        name: '任务',
        rows: [
          ['编号', '录入值', '数量'],
          ['0001', '=1+2 & <x>', 3],
        ],
      },
    ]),
  )
  const xml = strFromU8(files['xl/worksheets/sheet1.xml'])
  assert.match(xml, /inlineStr/)
  assert.match(xml, /0001/)
  assert.match(xml, /=1\+2 &amp; &lt;x&gt;/)
  assert.doesNotMatch(xml, /<f[ >]|<hyperlink|<x>/)
  assert.match(xml, /<v>3<\/v>/)
})
test('the first two export sheets and announcements contain no individual records', () => {
  const p = example(
    require('../examples/projects.json')[2],
    require('../examples/team.json'),
    'project_id',
    { now: NOW, actor: '窗口' },
  )
  const b = p.batches[0]
  assert.doesNotMatch(JSON.stringify(sheets(p, b).slice(0, 2)), /亲属甲|邻里丙|D0|1-703|603/)
  assert.doesNotMatch(announcement(p, b, 'public'), /亲属甲|邻里丙|D0|1-703|603/)
  const blank = unzipSync(template(b.plan, 'demands'))
  const xml = strFromU8(blank['xl/worksheets/sheet1.xml'])
  assert.equal(xml.match(/<row /g).length, 1)
  assert.match(xml, /style="2"/)
})
