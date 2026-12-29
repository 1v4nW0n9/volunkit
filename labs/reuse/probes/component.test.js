const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { JSDOM } = require('jsdom')
const { measure } = require('./footprint')

test('TDesign and wxml2canvas templates and styles compile from the npm distributions', () => {
  const sizes = measure()
  const combined = sizes['tdesign-miniprogram button/button+date-time-picker/date-time-picker']
  assert.ok(combined.bytes > 0)
  assert.ok(combined.bytes < sizes['tdesign-miniprogram miniprogram_dist'].bytes)
  assert.ok(sizes['wxml2canvas-2d index'].bytes > 0)
  console.log('static component bytes', JSON.stringify(sizes))
})

test('simulate renders an isolated custom role badge and updates the gap', async (t) => {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://example.invalid/' })
  const globals = { window: dom.window, document: dom.window.document }
  for (const name of ['Element', 'Event', 'CustomEvent', 'HTMLElement', 'Node', 'MutationObserver'])
    globals[name] = dom.window[name]
  const old = Object.getOwnPropertyDescriptors(globalThis)
  Object.assign(globalThis, globals)
  t.after(() => {
    dom.window.close()
    for (const key of [...Object.keys(globals), 'wx', 'Component', 'Behavior', 'Touch']) {
      if (old[key]) Object.defineProperty(globalThis, key, old[key])
      else delete globalThis[key]
    }
  })
  const simulate = require('miniprogram-simulate')
  const id = simulate.load(path.resolve(__dirname, 'gate/index'), { compiler: 'simulate' })
  const badge = simulate.render(id, { role: '安全保障', missing: 1 })
  const parent = document.createElement('div')
  document.body.appendChild(parent)
  badge.attach(parent)
  const label = () => badge.querySelector('.hint').dom.textContent.trim()
  assert.match(label(), /安全保障.*还缺 1 人/)
  badge.setData({ missing: 0 })
  assert.match(label(), /安全保障.*已达标/)
  badge.detach()
})
