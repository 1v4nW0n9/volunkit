const { zipSync, unzipSync, strToU8 } = require('fflate')
const { ensure, RuleError } = require('../core/validate')
const { formulaMark, MAX_ROWS } = require('../core/work/plan')
const { sheet, MAX_FILE, MAX_COLS } = require('./tables')
const type = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const XMLNS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const PKG = 'http://schemas.openxmlformats.org/package/2006/relationships'
const MAX_XML = 24 * 1024 * 1024
const bad = '无法读取 XLSX，请将明细另存为未加密的 .xlsx 或粘贴为值'
const children = (el, tag) => Array.from(el?.children ?? []).filter((n) => n.localName === tag)
const child = (el, tag) => children(el, tag)[0]
const attr = (el, name) => el?.getAttribute(name)

function archive(bytes) {
  ensure(bytes.length <= MAX_FILE, 'SIZE', 'XLSX 文件不能超过 3 MB')
  let size = 0
  const names = new Set()
  const files = unzipSync(bytes, {
    filter(file) {
      const { name, originalSize, compression } = file
      size += Math.max(originalSize, file.size)
      ensure(
        !names.has(name) && names.size < 300 && size <= MAX_XML,
        'SIZE',
        '工作簿过大或包含重名文件，请只保留明细表',
      )
      names.add(name)
      ensure(!/vbaProject\.bin$/i.test(name), 'MACRO', '请另存为不含宏的 .xlsx')
      ensure(compression !== 0 || originalSize === file.size, 'XLSX', bad)
      return /^xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[\w.-]+\.xml)$/.test(
        name,
      )
    },
  })
  return function xml(path, tag, optional = false) {
    if (optional && !files[path]) return null
    ensure(files[path], 'XLSX', bad)
    const source = new TextDecoder('utf-8', { fatal: true }).decode(files[path])
    ensure(!/<!DOCTYPE|<!ENTITY/i.test(source), 'XML', '不支持含文档类型或实体声明的工作簿')
    const doc = new DOMParser().parseFromString(source, 'application/xml')
    ensure(
      doc.documentElement.localName === tag && !doc.getElementsByTagNameNS('*', 'parsererror').length,
      'XLSX',
      bad,
    )
    return doc.documentElement
  }
}

// Only standard, local worksheet relationships are accepted. Nothing in an
// imported workbook becomes a URL, executable formula or HTML fragment.
function firstSheet(xml) {
  const book = xml('xl/workbook.xml', 'workbook')
  const first = child(child(book, 'sheets'), 'sheet')
  const date1904 = ['1', 'true'].includes(attr(child(book, 'workbookPr'), 'date1904'))
  const id = first?.getAttributeNS(REL, 'id') || attr(first, 'r:id')
  const rels = xml('xl/_rels/workbook.xml.rels', 'Relationships')
  const rel = children(rels, 'Relationship').find((r) => attr(r, 'Id') === id)
  const target = attr(rel, 'Target')
  ensure(
    id &&
      rel &&
      attr(rel, 'TargetMode') !== 'External' &&
      /^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target),
    'XLSX',
    bad,
  )
  ensure(
    !['hidden', 'veryHidden'].includes(attr(first, 'state')),
    'HIDDEN',
    '第一张表已隐藏，请先将要导入的明细移到最前并取消隐藏',
  )
  const path = target.startsWith('/') ? target.slice(1) : 'xl/' + target
  return { name: attr(first, 'name'), data: child(xml(path, 'worksheet'), 'sheetData'), date1904 }
}

function textRuns(el) {
  const parts = [...children(el, 't'), ...children(el, 'r').map((r) => child(r, 't'))]
  return parts
    .map((n) => n?.textContent ?? '')
    .join('')
    .replace(/_x([0-9a-f]{4})_/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
}

function formats(xml) {
  const doc = xml('xl/styles.xml', 'styleSheet', true)
  const custom = new Map(
    children(child(doc, 'numFmts'), 'numFmt').map((el) => [
      attr(el, 'numFmtId'),
      attr(el, 'formatCode'),
    ]),
  )
  return children(child(doc, 'cellXfs'), 'xf').map((el) => {
    const id = attr(el, 'numFmtId')
    const fmt = custom.get(id) || ''
    if (/^0{2,24}$/.test(fmt)) return fmt.length
    if (
      (id >= 14 && id <= 22) ||
      (id >= 27 && id <= 36) ||
      (id >= 45 && id <= 47) ||
      (id >= 50 && id <= 58) ||
      /[ymdhs]/i.test(fmt.replace(/"[^"]*"/g, ''))
    )
      return -1
    return 0
  })
}
function value(cell, strings, styles, date1904) {
  const t = attr(cell, 't')
  if (child(cell, 'f') || ['e', 'd', 'b'].includes(t)) return formulaMark
  if (t === 'inlineStr') return textRuns(child(cell, 'is'))
  const v = child(cell, 'v')?.textContent ?? ''
  if (t === 's') {
    ensure(/^\d+$/.test(v) && Number(v) < strings.length, 'XLSX', bad)
    return strings[Number(v)]
  }
  if (!v || t === 'str') return v
  const style = styles[Number(attr(cell, 's') ?? 0)] || 0
  if (!Number.isFinite(Number(v))) return formulaMark
  if (style < 0) {
    // Keep Excel wall time, never apply the browser's timezone. Only a mapped
    // date column may consume this value; a date-formatted door stays flagged.
    const serial = Number(v)
    if (serial < 1 || serial > 2957000 || (!date1904 && Math.floor(serial) === 60)) return formulaMark
    const epoch = date1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, serial < 60 ? 31 : 30)
    return {
      date: new Date(epoch + Math.round(serial * 86400000)).toISOString().slice(0, 16).replace('T', ' '),
    }
  }
  return style && /^\d+$/.test(v) ? v.padStart(style, '0') : v
}
function readExcel(bytes) {
  try {
    const xml = archive(bytes)
    const { name, data, date1904 } = firstSheet(xml)
    const strings = children(xml('xl/sharedStrings.xml', 'sst', true), 'si').map(textRuns)
    const styles = formats(xml)
    const records = []
    let previous = 0,
      total = 0
    const rows = children(data, 'row')
    ensure(rows.length <= MAX_ROWS + 1, 'ROWS', '请只保留表头和不超过 2000 行明细，移除多余空行格式')
    for (const row of rows) {
      const sourceRow = Number(attr(row, 'r') ?? previous + 1)
      ensure(Number.isInteger(sourceRow) && sourceRow > previous && sourceRow <= 1048576, 'XLSX', bad)
      previous = sourceRow
      const cells = [],
        dates = {}
      for (const cell of children(row, 'c')) {
        const ref = attr(cell, 'r')
        let index = cells.length
        if (ref) {
          const m = ref.match(/^([A-Z]{1,3})(\d+)$/)
          ensure(m && Number(m[2]) === sourceRow, 'XLSX', bad)
          index = [...m[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1
        }
        ensure(
          index >= cells.length && index < MAX_COLS,
          'COLS',
          '每行最多 120 列，且单元格不能重复或错位',
        )
        const content = value(cell, strings, styles, date1904)
        if (typeof content === 'object') dates[index] = content.date
        cells[index] = typeof content === 'object' ? formulaMark : content
        total += cells[index].length
        ensure(total <= MAX_XML, 'SIZE', '展开后的表格内容过大，请拆分批次')
      }
      records.push({ sourceRow, cells, dates })
    }
    return sheet(records, name)
  } catch (error) {
    if (error instanceof RuleError) throw error
    throw new RuleError('XLSX', bad)
  }
}

function letters(index) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26))
    name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}
const escape = (s) =>
  String(s ?? '')
    .replace(/_x(?=[\da-f]{4}_)/gi, '_x005F_x')
    // oxlint-disable-next-line no-control-regex -- replace illegal XML controls
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, '�')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\r/g, '&#13;')
function worksheet(rows) {
  const widths = rows[0].map((_, i) => {
    const lengths = rows
      .slice(0, 200)
      // oxlint-disable-next-line no-control-regex -- use the full ASCII range in the width estimate
      .map((r) => String(r[i] ?? '').replace(/[^\x00-\xff]/g, 'aa').length)
    const w = Math.min(48, Math.max(12, ...lengths) + 4)
    return `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"${rows.length === 1 ? ' style="2"' : ''}/>`
  })
  const data = rows.map((row, i) => {
    const cells = row.map((v, j) => {
      const ref = letters(j) + (i + 1)
      if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"><v>${v}</v></c>`
      return `<c r="${ref}" t="inlineStr" s="${i === 0 ? 1 : 2}"><is><t xml:space="preserve">${escape(v)}</t></is></c>`
    })
    return `<row r="${i + 1}" ht="${i === 0 ? 26 : 24}" customHeight="1">${cells.join('')}</row>`
  })
  const range = `A1:${letters(rows[0].length - 1)}${rows.length}`
  return `<worksheet xmlns="${XMLNS}"><dimension ref="${range}"/>
    <sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>
    <cols>${widths.join('')}</cols><sheetData>${data.join('')}</sheetData><autoFilter ref="${range}"/></worksheet>`
}
const stylesXml = `<styleSheet xmlns="${XMLNS}">
<fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/></font><font><b/><color rgb="FFFFFFFF"/><sz val="11"/><name val="Microsoft YaHei"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF116654"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center"/></xf>
<xf numFmtId="49" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

// No macros, formulas, HTML or external references. All user-supplied values,
// including strings starting with "=" and identifiers like "002", stay text.
function writeExcel(sheets) {
  /** @type {Record<string, Uint8Array>} */
  const files = {}
  const add = (name, body) => {
    files[name] = strToU8('<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' + body)
  }
  const relationships = (entries) =>
    `<Relationships xmlns="${PKG}">${entries.map(([kind, path], i) => `<Relationship Id="rId${i + 1}" Type="${REL}/${kind}" Target="${path}"/>`).join('')}</Relationships>`
  const links = []
  const parts = [
    ['workbook.xml', 'sheet.main'],
    ['styles.xml', 'styles'],
  ]
  const names = sheets.map(({ name, rows }, i) => {
    const path = `worksheets/sheet${i + 1}.xml`
    add('xl/' + path, worksheet(rows))
    links.push(['worksheet', path])
    parts.push([path, 'worksheet'])
    return `<sheet name="${escape(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
  })
  add('_rels/.rels', relationships([['officeDocument', 'xl/workbook.xml']]))
  add('xl/_rels/workbook.xml.rels', relationships([...links, ['styles', 'styles.xml']]))
  add(
    'xl/workbook.xml',
    `<workbook xmlns="${XMLNS}" xmlns:r="${REL}"><sheets>${names.join('')}</sheets></workbook>`,
  )
  add('xl/styles.xml', stylesXml)
  add(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${parts.map(([path, kind]) => `<Override PartName="/xl/${path}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${kind}+xml"/>`).join('')}</Types>`,
  )
  return zipSync(files, { level: 5, mtime: new Date(2020, 0, 1) })
}
module.exports = { type, readExcel, writeExcel }
