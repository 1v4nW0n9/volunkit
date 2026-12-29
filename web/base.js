const site = JSON.parse(document.getElementById('site').textContent)
const app = document.getElementById('app')
const dialog = document.getElementById('dialog')
const notice = document.getElementById('notice')

// Dynamic text and attribute values are escaped, including labels from imported
// configuration files. Only other tagged templates can inject markup.
class Markup {
  constructor(value) {
    this.value = value
  }
  toString() {
    return this.value
  }
}
function safe(value) {
  if (value instanceof Markup) return value.value
  if (Array.isArray(value)) return value.map(safe).join('')
  if (value === null || value === undefined || value === false) return ''
  return String(value).replace(
    /[&<>"']/g,
    (x) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[x],
  )
}
function html(strings, ...values) {
  return new Markup(strings.reduce((s, v, i) => s + v + safe(values[i]), ''))
}

const icons = {
  calendar:
    'M5 5h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM7 3v4m10-4v4M3 10h18M7 14h2m4 0h3m-9 3h2',
  bell: 'M18 9a6 6 0 1 0-12 0c0 5-2 7-3 8h18c-1-1-3-3-3-8Zm-8 11a2.5 2.5 0 0 0 4 0',
  user: 'M16 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM4 21a8 7 0 0 1 16 0',
  users: 'M14 8a4 4 0 1 1-8 0 4 4 0 0 1 8 0ZM2 21a8 7 0 0 1 16 0M17 5a3 3 0 0 1 0 6m1 4q4 1 4 6',
  location: 'M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 1 1 16 0Zm-5 0a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z',
  clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  back: 'M20 12H4m6-6-6 6 6 6',
  right: 'm9 6 6 6-6 6',
  down: 'm6 9 6 6 6-6',
  plus: 'M5 12h14M12 5v14',
  minus: 'M5 12h14',
  check: 'm4 12 5 5L20 6',
  close: 'm6 6 12 12M6 18 18 6',
  switch: 'M4 7h16l-4-4M20 17H4l4 4',
  reset: 'M4 10a8.2 8.2 0 1 1 0 5m0-5V4m0 6h6',
  book: 'M12 6Q8 3 2 5v14q6-2 10 1 4-3 10-1V5q-5-2-10 1Zm0 0v14',
  lock: 'M6 10h12q2 0 2 2v7q0 2-2 2H6q-2 0-2-2v-7q0-2 2-2Zm1 0V7a5 5 0 0 1 10 0v3m-5 4v3',
  ticket: 'M3 5h18v5a2 2 0 0 0 0 4v5H3v-5a2 2 0 0 0 0-4Zm12 0v3m0 3v2m0 3v3',
  copy: 'M9 8h10q2 0 2 2v10q0 1-2 1H9q-1 0-1-2V9q0-1 1-1Zm-5 8H3V3h13v1',
  note: 'M6 3h9l5 5v11q0 2-2 2H6a2 2 0 0 1-2-2V5q0-2 2-2Zm8 0v6h6M8 13h8m-8 4h6',
  download: 'M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5',
  upload: 'M4 16v4h16v-4M12 15V3m-5 5 5-5 5 5',
  sprout: 'M12 21v-6Q12 4 22 4q-1 12-10 10M12 18Q3 18 2 9q10-1 10 9',
  sliders: 'M3 6h9m4 0h5M3 12h4m4 0h10M3 18h10m4 0h4M12 4v4m-5 2v4m10 2v4',
  image: 'M5 3h14q2 0 2 2v14q0 2-2 2H5q-2 0-2-2V5q0-2 2-2Zm-1 14 5-5 3 3 4-5 5 6M7 8h.1',
  code: 'm8 6-6 6 6 6m8-12 6 6-6 6M14 3l-4 18',
  edit: 'm4 16 12-12a2.8 2.8 0 0 1 4 4L8 20l-5 1Zm10-10 4 4',
  alert: 'M12 3 2 20h20Zm0 6v5m0 3h.1',
  heart: 'M12 21 3 12C-2 5 8 0 12 7c4-7 14-2 9 5Z',
  help: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM9.5 9.5a2.5 2.5 0 1 1 4 2Q12 12 12 14m0 3h.1',
}
function icon(name, size = 18) {
  return html`<svg aria-hidden="true" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"><path d="${icons[name]}"/></svg>`
}
function button(action, label, kind = 'primary', ico, extra = '') {
  return html`<button type="button" class="button ${kind}" data-action="${action}" data-value="${extra}">${ico && icon(ico)}${label}</button>`
}
function modal(title, body, wide = false) {
  dialog.className = wide ? 'wide' : ''
  dialog.innerHTML = html`<div class="modal-head flex between"><h2 id="modal-title">${title}</h2><button class="icon close" aria-label="关闭" type="button" data-action="dismiss">${icon('close', 22)}</button></div><div class="modal-content">${body}<div class="error" role="alert"></div></div>`
  if (!dialog.open) dialog.showModal()
  const focus = dialog.querySelector('[autofocus]')
  if (focus) focus.focus()
}
let timer
function toast(message) {
  notice.textContent = message
  notice.classList.add('visible')
  clearTimeout(timer)
  timer = setTimeout(() => notice.classList.remove('visible'), 2800)
}
function error(message) {
  if (dialog.open) {
    const div = dialog.querySelector('.error')
    div.textContent = message
    div.scrollIntoView({ block: 'nearest' })
  } else toast(message)
}
function download(name, data, type = 'application/json') {
  const url = URL.createObjectURL(new Blob([data], { type: type + ';charset=utf-8' }))
  const link = document.createElement('a')
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 2000)
}
async function clipboard(value) {
  try {
    await navigator.clipboard.writeText(value)
    toast('已复制到剪贴板')
  } catch {
    modal(
      '复制文案',
      html`<textarea rows="7" readonly autofocus aria-label="待复制文案">${value}</textarea>`,
    )
    dialog.querySelector('textarea').select()
  }
}
function confirm(title, description, label, run, danger = false) {
  modal(
    title,
    html`<p>${description}</p><div class="actions">${button('dismiss', '返回', 'light')}${button('confirm-action', label, danger ? 'danger' : 'primary')}</div>`,
  )
  dialog.querySelector('[data-action="confirm-action"]').onclick = run
}
dialog.addEventListener('click', (event) => {
  if (event.target.closest('[data-action="dismiss"]')) dialog.close()
  if (event.target === dialog) {
    const r = dialog.getBoundingClientRect()
    if (
      event.clientX < r.left ||
      event.clientY < r.top ||
      event.clientX > r.right ||
      event.clientY > r.bottom
    )
      dialog.close()
  }
})
module.exports = {
  app,
  site,
  dialog,
  html,
  icon,
  button,
  modal,
  toast,
  error,
  download,
  clipboard,
  confirm,
}
