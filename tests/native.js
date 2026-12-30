const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const { compile } = require('../tools/compile')

// Execute the generated CommonJS files and render WCC's virtual tree, without
// a WeChat account. This does not emulate device APIs or check CSS rendering.
function miniRuntime(root, cloud) {
  const { wxml, pages } = compile(root)
  const data = new Map(),
    answers = [],
    dialogs = [],
    confirmations = [],
    prompts = [],
    urls = [],
    notices = []
  const wx = {
    cloud,
    hideShareMenu() {},
    stopPullDownRefresh() {},
    pageScrollTo() {},
    getStorageSync: (k) => data.get(k),
    setStorageSync: (k, v) => data.set(k, v),
    showModal(options) {
      dialogs.push(options.title)
      prompts.push(options.content)
      const content = options.editable ? answers.shift() : ''
      if (options.editable)
        assert.notEqual(content, undefined, 'missing test value for ' + options.title)
      if (options.success)
        options.success({ confirm: options.editable || (confirmations.shift() ?? true), content })
    },
    showToast: (options) => notices.push(options.title),
    redirectTo: (options) => urls.push(options.url),
    navigateTo: (options) => urls.push(options.url),
    navigateBack: () => urls.pop(),
    reLaunch: (options) => urls.push(options.url),
    setClipboardData: (options) => notices.push(options.data),
  }
  let app, pageDefinition
  const env = vm.createContext({
    wx,
    console,
    window: {},
    setTimeout,
    clearTimeout,
    App: (value) => {
      app = value
    },
    Page: (value) => {
      pageDefinition = value
    },
    getApp: () => app,
    getCurrentPages: () => [{}],
  })
  const cache = new Map()
  function load(filepath) {
    const file = path.resolve(root, filepath) + '.js'
    if (cache.has(file)) return cache.get(file)
    const source = fs.readFileSync(file, 'utf8')
    const module = { exports: {} }
    const factory = vm.runInContext('(function(module,exports,require){' + source + '\n})', env, {
      filename: filepath,
    })
    factory(module, module.exports, (p) => load(path.resolve(path.dirname(file), p)))
    cache.set(file, module.exports)
    return module.exports
  }
  load('app')
  app.onLaunch()
  const make = vm.runInContext('(function(){var $gwx;' + wxml + '\nreturn $gwx})()', env)
  const definitions = {}
  for (const route of pages) {
    load(route)
    definitions[route] = pageDefinition
  }

  async function open(name, query = {}) {
    const route = 'pages/' + name + '/index'
    const definition = definitions[route]
    const template = make(route + '.wxml')
    const page = {
      ...definition,
      data: structuredClone(definition.data),
      setData(values) {
        for (const [key, value] of Object.entries(values)) {
          const fields = key.replace(/\[(\d+)\]/g, '.$1').split('.')
          const final = fields.pop()
          fields.reduce((v, p) => v[p], this.data)[final] = value
        }
      },
    }
    if (page.onLoad) page.onLoad(query)
    await page.onShow()
    const render = () => {
      const tree = template(page.data)
      const strings = [],
        buttons = []
      function walk(node) {
        if (typeof node === 'string') {
          strings.push(node)
          return
        }
        if (!node || typeof node !== 'object') return
        for (const [attr, value] of Object.entries(node.attr || {})) {
          if (attr.startsWith('bind'))
            assert.equal(typeof page[value], 'function', 'unknown handler ' + value + ' on ' + route)
        }
        if (node.tag === 'wx-button') buttons.push(node.attr)
        for (const child of node.children || []) walk(child)
      }
      walk(tree)
      return { text: strings.join(' '), buttons }
    }
    const choose = (id, token) => app.choose(page, id, token)
    const tap = (fn, dataset = {}, detail = {}) => page[fn]({ currentTarget: { dataset }, detail })
    return { page, render, choose, tap }
  }
  return { app, open, answers, dialogs, confirmations, prompts, urls, notices }
}
module.exports = { miniRuntime }
