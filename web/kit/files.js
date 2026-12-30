const { html, button, dialog, download } = require('../base')
const { RuleError, ensure, localTime, legacyLine } = require('../../core/validate')
const { table, names, forms, status, sources, MAX_ROWS } = require('../../core/work/plan')
const { compareImport } = require('../../core/work/import')
const { inspect, groups, sum, resources } = require('../../core/work/inspect')
const { delimited, MAX_FILE, mappingFor, mapRows } = require('../../io/tables')
const { readExcel, writeExcel, type } = require('../../io/excel')
const { template, tableRows, sheets } = require('../../io/reports')
const { csv } = require('../../core/csv')
const { form, grid, select, textArea } = require('./parts')
const book = (name, bytes) => download('VolunKit-' + name + '.xlsx', bytes, type)

async function readFile(file) {
  ensure(file?.size && file.size <= MAX_FILE, 'SIZE', '请选择不超过 3 MB 的表格')
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (/\.xlsx$/i.test(file.name)) return readExcel(bytes)
  ensure(/\.(csv|tsv|txt)$/i.test(file.name), 'FILE', '支持 .xlsx、.csv、.tsv 或粘贴表格')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    throw new RuleError('UTF8', '请另存为 UTF-8 的 CSV，或直接复制粘贴表格')
  }
  return delimited(text)
}

function conflictTable(diff, spec) {
  const head = ['原表行', '编号', '已有行', '字段', '当前值', '表格值']
  const rows = diff.conflicts.flatMap((r) =>
    (r.differences.length ? r.differences : [{ before: sources[r.source], after: sources.sheet }]).map(
      (d) => [
        r.line,
        legacyLine(r.code),
        r.id + (r.excluded ? '（已排除）' : ''),
        d.key ? spec.fields[d.key] : '来源',
        legacyLine(d.before),
        legacyLine(d.after),
      ],
    ),
  )
  return { head, rows }
}
function importForm(batch, kind, preview, run) {
  const spec = table(batch.plan, kind)
  form(
    '导入' + names[kind],
    html`<div class="stack">
    <div class="note">${button('template', '下载 Excel 模板', 'mini light', 'download', kind)}
      <p class="small">第一行请保留表头。请把编号、门牌、时间列设为文本，避免自动转换。每次最多 3 MB，第一张工作表，含隐藏行。</p></div>
    <label class="field">选择 Excel 或 UTF-8 表格<input name="upload" type="file" accept=".xlsx,.csv,.tsv,.txt"></label>
    ${textArea('paste', '或粘贴含表头的数据', '', Object.values(spec.fields).slice(0, 5).join(' '), 5)}
    <small>当前已有 ${batch[kind].length} 条，最多再加入 ${MAX_ROWS - batch[kind].length} 条。确认前不会修改项目，未选列不会保存。请先去除不必要的个人信息。</small>
  </div>`,
    '下一步，核对列',
    async (f, target) => {
      ensure(!(f.upload.size && f.paste.trim()), 'FILE', '请选择上传或粘贴其中一种方式')
      const data = f.upload.size ? await readFile(f.upload) : delimited(f.paste)
      if (!dialog.open || !target.isConnected) return
      mapping(data, mappingFor(data, spec))
    },
    true,
  )
  dialog.querySelector('[data-action=template]').onclick = () =>
    book(names[kind] + '空表', template(batch.plan, kind))
  function mapping(data, matched) {
    const choices = [
      [-1, '不导入此列'],
      ...data.titles.map((title, i) => [i, `第 ${i + 1} 列 · ${title.slice(0, 48) || '无标题'}`]),
    ]
    form(
      '核对列 · ' + names[kind],
      html`<div class="stack">
      <small>${data.name} · ${data.rows.length} 行。* 必须对应，不确定的列请手动选择。</small>
      <div class="fields">${Object.entries(spec.fields).map(([field, title], i) => select('c' + i, title + (spec.required.includes(field) ? ' *' : ''), choices, matched[i]))}</div>
    </div>`,
      '预览校验结果',
      (f) => {
        const mappingValues = matched.map((_, i) => +f['c' + i])
        const rows = mapRows(data, spec, mappingValues)
        const cmd = { type: 'import', kind, rows }
        const diff = compareImport(batch, kind, rows)
        const conflicts = conflictTable(diff, spec)
        const candidate = preview(cmd)
        const report = inspect(candidate, kind)
        const newRows = report.lines.slice(batch[kind].length)
        const old = inspect(batch, kind)
        const activeIds = new Set(report.ready.map((r) => r.id))
        const moved = old.ready.filter((r) => !activeIds.has(r.id)).length
        const cols = Object.keys(spec.fields).filter((_, i) => mappingValues[i] >= 0)
        form(
          diff.additions.length ? '确认追加 ' + diff.additions.length + ' 条' : '无需追加',
          html`<div class="stack">
        <p>${diff.additions.length} 条新增 · ${diff.unchanged} 条内容相同已跳过 · ${diff.conflicts.length} 条冲突</p>
        ${
          !!diff.conflicts.length &&
          html`<div class="warning">冲突行不会覆盖原记录。如需更正，请返回名单逐条核实。以下最多展示 20 项差异。</div>
        ${grid(conflicts.head, conflicts.rows.slice(0, 20))}
        <div>${button('differences', '下载全部差异 CSV', 'mini light', 'download')}<small>含原始登记内容，请妥善保管。</small></div>`
        }
        <div class="note">追加后全表 ${report.ready.length} 条有效，${report.issues.length} 条待核对，${report.waiting.length} 条待分配或候补。</div>
        ${data.rows.length > rows.length && html`<p>所选列全空，跳过 ${data.rows.length - rows.length} 行。</p>`}
        ${moved > 0 && html`<div class="warning">原有 ${moved} 条将因重复或上限移出有效名单，请先核对。</div>`}
        ${newRows.length > 0 && html`<p class="small">新增前 ${Math.min(newRows.length, 4)} 条 · 超长内容仅在预览中截短</p>`}
        ${
          newRows.length > 0 &&
          grid(
            ['来源', '已选内容', '结果'],
            newRows.slice(0, 4).map((r) => [
              r.line,
              cols
                .map((k) => r.values[k].slice(0, 45))
                .filter(Boolean)
                .join(' · '),
              r.errors.join('、') || r.wait || '通过',
            ]),
          )
        }
      </div>`,
          newRows.length ? (diff.conflicts.length ? '只追加新增行' : '确认追加') : '关闭并保留原记录',
          () => (newRows.length ? run(cmd) : dialog.close()),
          true,
          button('remap', '返回改列', 'link'),
        )
        if (conflicts.rows.length)
          dialog.querySelector('[data-action=differences]').onclick = () =>
            download('VolunKit-导入差异.csv', csv([conflicts.head, ...conflicts.rows]), 'text/csv')
        dialog.querySelector('[data-action=remap]').onclick = () => mapping(data, mappingValues)
      },
      true,
    )
  }
}
function exportForm(project, batch) {
  const report = inspect(batch)
  form(
    '导出当前批次',
    html`<div class="stack"><div class="note">${batch.name} · ${report.ready.length} 条有效，${report.issues.length} 条待核对，${report.waiting.length} 条候补或待分配</div>
    ${select(
      'kind',
      '使用范围',
      [
        ['totals', '资源汇总 · Excel（不含人员明细）'],
        ['csv', '有效需求 · CSV'],
        ['all', '全批内部报表 · Excel'],
      ],
      'totals',
    )}
    <small>名单与内部报表含项目明细，仅交给获授权人员。CSV 在表格软件打开时可能转换编号。恢复完整进度请使用“保存项目”。</small>
  </div>`,
    '下载',
    (f) => {
      if (f.kind === 'csv')
        download('VolunKit-有效需求.csv', csv(tableRows(batch, 'demands', report.ready)), 'text/csv')
      else {
        const data = sheets(project, batch)
        book(
          f.kind === 'all' ? '内部报表' : '资源汇总',
          writeExcel(f.kind === 'all' ? data : data.slice(0, 2)),
        )
      }
      dialog.close()
    },
  )
}

function printPages(project, batch, rows, totals = false) {
  const { plan } = batch,
    form = forms[plan.form]
  const scope = groups(rows, (r) => r.area)
  ensure(rows.length, 'EMPTY', '当前筛选没有可打印的记录')
  const timestamp = localTime(Date.now())
  const title = (
    name,
  ) => html`<div class="flex between"><b>${project.team} · ${project.title}</b><small>第 ${project.revision} 版 · ${timestamp}</small></div>
    <h1>${batch.name} · ${name}</h1>`
  if (totals)
    return html`<section>${title('资源汇总')}${grid(
      ['资源', '有效记录', '数量'],
      resources(rows).map((r) => [r.name, r.lines, r.units + form.unit]),
    )}
    <h2>分组安排</h2>${grid(
      [plan.areaLabel, '资源', '数量'],
      scope.flatMap(([zone, list]) => resources(list).map((r) => [zone, r.name, r.units + form.unit])),
    )}</section>`
  return scope.map(
    ([area, orders]) => html`<section>${title(area)}
    <p>${orders.length} 条 · ${sum(orders, 'units')} ${form.unit} · ${resources(orders)
      .map((r) => r.name + ' × ' + r.units)
      .join('，')}</p>
    ${grid(
      ['编号', form.fields.reference, '资源', '数量', '经手岗', '交接与进度', '确认或异常'],
      orders.map((r) => [
        r.values.code,
        r.values.reference,
        r.resource,
        r.units,
        r.task.owner || ' ',
        [
          r.values.method,
          r.split
            ? `分批 · 已收 ${r.split.received} · 在途 ${r.split.inTransit} · 尚未实收 ${r.split.unreceived}`
            : status(plan, r.task.stage),
          r.task.delivery?.received && !r.split ? '实收 ' + r.task.delivery.received : '',
        ]
          .filter(Boolean)
          .join(' · '),
        html`<span class="signature">${r.task.stage === 'done' ? '✓' : ''}</span>`,
      ]),
    )}
    <p>负责人 __________ 交接时间 __________ 仅限本组使用，请在结束后收回。</p></section>`,
  )
}
function print(project, batch, rows, totals) {
  const markup = printPages(project, batch, rows, totals)
  const target = document.getElementById('printing')
  target.innerHTML = String(html`${markup}`)
  window.print()
}
module.exports = { importForm, exportForm, print }
