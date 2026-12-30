class RuleError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'RuleError'
    this.code = code
  }
}

function ensure(condition, code, message) {
  if (!condition) throw new RuleError(code, message)
}

function object(value, label) {
  ensure(value && typeof value === 'object' && !Array.isArray(value), 'INVALID', label + '应为对象')
}

function keys(value, fields, label) {
  object(value, label)
  for (const key of Object.keys(value)) {
    ensure(fields.includes(key), 'INVALID', label + ' 包含不支持的字段 ' + key)
  }
}

// Test the *original* input: trim() can hide a leading newline or a BOM.
const unsafeLine =
  // oxlint-disable-next-line no-control-regex -- deny control characters before trimming
  /\u034f|[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u180e\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff\ufff9-\ufffb]/
function singleLine(value) {
  return typeof value === 'string' && !unsafeLine.test(value)
}
// Only for displaying or transferring records accepted by older versions.
function legacyLine(value, fallback = '') {
  return value.replace(new RegExp(unsafeLine.source, 'g'), ' ').trim() || fallback
}
function noteText(value, label, max, code = 'INVALID') {
  ensure(typeof value === 'string', code, '请填写' + label)
  const clean = value.replace(/\r\n?/g, '\n')
  ensure(
    clean.trim().length <= max && clean.split('\n').every(singleLine),
    code,
    label + '过长或含不可见字符',
  )
  return clean.trim()
}
function text(value, label, max = 40, min = 1) {
  ensure(typeof value === 'string', 'INVALID', '请填写' + label)
  const clean = value.trim()
  ensure(
    clean.length >= min && clean.length <= max && singleLine(value),
    'INVALID',
    label + '应为 ' + min + ' 至 ' + max + ' 个字符，不能含换行或不可见字符',
  )
  return clean
}

function integer(value, label, min = 1, max = 1000) {
  ensure(
    Number.isSafeInteger(value) && value >= min && value <= max,
    'INVALID',
    label + '应为 ' + min + ' 至 ' + max + ' 的整数',
  )
  return value
}

function oneOf(value, allowed, label) {
  ensure(allowed.includes(value), 'INVALID', label + '的可选值为 ' + allowed.join('、'))
  return value
}

function identifier(value, label) {
  ensure(
    typeof value === 'string' &&
      /^[a-z][a-z0-9_-]{0,39}$/.test(value) &&
      !['constructor', 'prototype'].includes(value),
    'INVALID',
    label + '须以小写字母开头，只能包含小写字母、数字、短横线和下划线',
  )
}

function bool(value, label) {
  ensure(typeof value === 'boolean', 'INVALID', label + '需要布尔值')
}

function copy(value) {
  return JSON.parse(JSON.stringify(value))
}

// Date pickers in every deployment use the same local time, including on UTC servers.
const OFFSET = 8 * 60 * 60 * 1000
function localTime(ms) {
  return new Date(ms + OFFSET).toISOString().slice(0, 16).replace('T', ' ')
}
function parseTime(value) {
  ensure(
    typeof value === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(value),
    'INVALID',
    '请填写有效日期和时间',
  )
  const ms = Date.parse(value.replace(' ', 'T') + ':00+08:00')
  ensure(Number.isFinite(ms) && localTime(ms) === value, 'INVALID', '日期或时间无效')
  return ms
}

module.exports = {
  RuleError,
  ensure,
  object,
  keys,
  text,
  singleLine,
  legacyLine,
  noteText,
  integer,
  oneOf,
  identifier,
  bool,
  copy,
  localTime,
  parseTime,
}
