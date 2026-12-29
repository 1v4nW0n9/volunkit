const { html, icon, button, modal, dialog, error } = require('../base')
const { RuleError } = require('../../core/validate')
function select(name, caption, choices, value, extra = '') {
  return html`<label class="field ${extra}">${caption}<select name="${name}">${choices.map((c) => {
    const [key, title] = Array.isArray(c) ? c : [c, c]
    return html`<option value="${key}" ${String(key) === String(value) && html`selected`}>${title}</option>`
  })}</select></label>`
}
function field(
  name,
  title,
  value = '',
  {
    type = 'text',
    limit = 48,
    placeholder = '',
    min = 0,
    max = 20000000,
    full = false,
    required = false,
  } = {},
) {
  return html`<label class="field ${full ? 'full' : ''}">${title}
    <input name="${name}" type="${type}" value="${value}" maxlength="${limit}" min="${min}" max="${max}"
    autocomplete="off" placeholder="${placeholder}" ${required && html`required`}></label>`
}
const number = (name, title, value, min = 0, max = 20000000) =>
  field(name, title, value, { type: 'number', min, max, required: true })
const date = (key, title, value = '') =>
  field(key, title, value.replace(' ', 'T'), { type: 'datetime-local' })
const textArea = (name, title, value = '', placeholder = '', rows = 3) =>
  html`<label class="field full">${title}<textarea name="${name}" rows="${rows}" autocomplete="off" placeholder="${placeholder}">${value}</textarea></label>`
const check = (key, title, checked = false) =>
  html`<label class="check"><input name="${key}" type="checkbox" ${checked && html`checked`}><span>${title}</span></label>`
const line = (key, title, value, ico = 'right') =>
  html`<button type="button" class="link" data-action="${key}" data-value="${value}">${title}${ico && icon(ico, 15)}</button>`
function form(title, body, submit, handler, wide = false, extra = '') {
  modal(
    title,
    html`<form id="sheet-form" autocomplete="off">${body}
    <div class="actions">${extra}${button('dismiss', '取消', 'light')}<button type="submit" class="button primary">${submit}</button></div>
  </form>`,
    wide,
  )
  dialog.scrollTop = 0
  dialog.querySelector('form').onsubmit = async (e) => {
    e.preventDefault()
    const target = e.currentTarget
    const btn = target.querySelector('[type=submit]')
    const data = Object.fromEntries(new FormData(target))
    btn.disabled = true
    try {
      await handler(data, target)
    } catch (err) {
      failure(err)
    } finally {
      btn.disabled = false
    }
  }
}
function failure(err) {
  if (err instanceof RuleError) error(err.message)
  else {
    console.error(err.name)
    error('未能完成操作，请先核对输入或刷新确认当前状态')
  }
}
function grid(titles, rows, empty = '暂时没有记录') {
  if (!rows.length) return html`<div class="empty">${empty}</div>`
  return html`<div class="grid-table"><table><thead><tr>${titles.map((t) => html`<th scope="col">${t}</th>`)}</tr></thead>
  <tbody>${rows.map((row) => html`<tr>${row.map((v, i) => html`<td data-col="${titles[i]}">${v}</td>`)}</tr>`)}</tbody></table></div>`
}
function page(items, index, map, size = 24) {
  const max = Math.max(0, Math.ceil(items.length / size) - 1)
  const current = Math.min(index, max)
  return html`${map(items.slice(current * size, (current + 1) * size))}
    ${
      max > 0 &&
      html`<div class="flex between pager">${current ? button('page', '上一页', 'mini light', 'back', current - 1) : html`<span></span>`}
    <small>第 ${current + 1} / ${max + 1} 页 · 共 ${items.length} 条</small>
    ${current < max ? button('page', '下一页', 'mini light', 'arrow', current + 1) : html`<span></span>`}</div>`
    }`
}
const block = (title, body, action = '') =>
  html`<section class="panel box"><div class="flex between wrap box-head"><h2>${title}</h2>${action}</div>${body}</section>`
const pill = (text, warm = false) => html`<span class="badge ${warm ? 'warm' : ''}">${text}</span>`
module.exports = {
  select,
  field,
  number,
  date,
  textArea,
  check,
  line,
  form,
  failure,
  grid,
  page,
  block,
  pill,
}
