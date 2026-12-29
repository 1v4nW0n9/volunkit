const { test, before, after } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { init } = require('../tools/init')
const { build, loadConfig, size } = require('../tools/build')
const { miniRuntime } = require('./native')
const { defaults } = require('./fixture')
const { request } = require('../core/request')
const { emptyState } = require('../core/engine')
const { copy } = require('../core/validate')
const { localSession } = require('../demo/local')

let scratch, local, cloud
const json = (file) => JSON.parse(fs.readFileSync(file, 'utf8'))
const write = (file, data) => fs.writeFileSync(file, JSON.stringify(data))
const dir = path.resolve(__dirname, '..', 'examples')
const cloudStub = { appId: 'wx' + '0'.repeat(16), envId: 'local-test-only' }
function configDir(name, config = defaults()) {
  const folder = path.join(scratch, name)
  fs.mkdirSync(folder, { recursive: true })
  write(path.join(folder, 'team.json'), config.team)
  write(path.join(folder, 'templates.json'), config.templates)
  return folder
}

before(() => {
  const base = path.resolve(__dirname, '..', '.local')
  fs.mkdirSync(base, { recursive: true })
  scratch = fs.mkdtempSync(path.join(base, 'build-test-'))
  local = build({ out: path.join(scratch, 'both'), dir })
  const settings = configDir('deployment')
  write(path.join(settings, 'cloud.json'), cloudStub)
  cloud = build({ out: path.join(scratch, 'both'), dir: settings, cloud: true })
})
after(() => {
  if (scratch) fs.rmSync(scratch, { recursive: true, force: true })
})

test('init is repeatable and never replaces an existing private team', () => {
  const base = path.join(scratch, 'init')
  fs.mkdirSync(base)
  fs.cpSync(dir, path.join(base, 'examples'), { recursive: true })
  init(base)
  const file = path.join(base, 'private', 'team.json')
  const team = json(file)
  team.brand.name = '我的自定义版本'
  write(file, team)
  init(base)
  assert.equal(loadConfig(path.join(base, 'private')).team.brand.name, team.brand.name)
})

test('a cloud build refuses absent environment settings, secrets, and invalid identifiers', () => {
  const privateDir = configDir('invalid-settings')
  const attempt = () => build({ dir: privateDir, out: path.join(scratch, 'invalid'), cloud: true })
  assert.throws(attempt, /cloud.json/)
  for (const settings of [
    { appId: 'touristappid', envId: 'abc' },
    { ...cloudStub, envId: '' },
    { ...cloudStub, secret: 'never' },
  ]) {
    write(path.join(privateDir, 'cloud.json'), settings)
    assert.throws(attempt)
  }
  assert.ok(!fs.existsSync(path.join(scratch, 'invalid', 'cloud')))
})

test('custom builds do not modify examples or carry old media into the next team', () => {
  const config = defaults()
  const original = loadConfig(dir)
  config.team.key = 'private-case'
  config.team.brand.name = '自定义名称'
  config.team.brand.logo =
    'data:image/png;base64,' +
    fs.readFileSync(path.join(local, 'miniprogram/assets/sprout.png')).toString('base64')
  const out = path.join(scratch, 'custom')
  const project = build({ out, dir: configDir('custom-config', config) })
  const mini = path.join(project, 'miniprogram')
  const file = path.join(mini, 'site.js')
  assert.match(fs.readFileSync(file, 'utf8'), /自定义名称/)
  assert.ok(fs.readdirSync(path.join(mini, 'assets')).some((f) => f.startsWith('image_')))
  build({ out, dir })
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /自定义名称|private-case/)
  assert.ok(!fs.readdirSync(path.join(mini, 'assets')).some((f) => f.startsWith('image_')))
  assert.deepEqual(loadConfig(dir), original)
})

test('four independent one-template projects are built with unchanged program logic', () => {
  const all = defaults()
  const code = fs.readFileSync(path.join(local, 'miniprogram/client.js'))
  for (const template of all.templates) {
    const config = { team: all.team, templates: [template] }
    const out = path.join(scratch, 'case-' + template.id)
    const project = build({ out, dir: configDir(template.id, config) })
    const site = require(path.join(project, 'miniprogram/site.js'))
    assert.deepEqual(fs.readFileSync(path.join(project, 'miniprogram/client.js')), code)
    const session = localSession(site.config, { get() {}, set() {} })
    const events = session.call({ type: 'view' }).view.events
    assert.equal(events.length, 1)
    assert.equal(events[0].template, template.name)
    assert.equal(events[0].signup, template.staff.signup)
    assert.equal(events[0].hourPolicy, template.settlement.hours)
    assert.deepEqual(events[0].audience, template.audience)
  }
})

test('cloud project excludes demo fixtures and bundles the matching backend policy', () => {
  const project = json(path.join(cloud, 'project.config.json'))
  const mini = path.join(cloud, project.miniprogramRoot)
  const backend = path.join(cloud, project.cloudfunctionRoot, 'volunkit')
  assert.equal(project.appid, cloudStub.appId)
  assert.ok(size(mini) < 2 * 1024 * 1024)
  assert.equal(require(path.join(mini, 'site.js')).demo, false)
  assert.deepEqual(
    json(path.join(backend, 'deployment.json')).config,
    require(path.join(mini, 'site.js')).config,
  )
  assert.ok(json(path.join(backend, 'package.json')).dependencies['wx-server-sdk'])
  for (const file of fs.readdirSync(cloud, { recursive: true })) {
    if (!/\.(js|json)$/.test(file)) continue
    assert.doesNotMatch(
      fs.readFileSync(path.join(cloud, file), 'utf8'),
      /demoContext|628316|林溪|localSession|青屿湿地/,
    )
  }
  assert.equal(json(path.join(local, 'project.config.json')).appid, 'touristappid')
  assert.ok(!fs.existsSync(path.join(local, 'cloudfunctions')))
})

test('compiled WeChat templates and page handlers complete the role handoff and approved minutes', async () => {
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  const home = await mini.open('home')
  assert.match(home.render().text, /漫步河口/)
  const id = home.page.data.view.events[0].id
  const p = await mini.open('event', { id })
  assert.match(p.render().text, /报名助教/)
  await p.tap('action', { action: 'enroll' })
  await p.choose('owner')
  assert.match(p.render().text, /确认人员达标/)
  await p.tap('action', { action: 'confirm' })
  await p.choose('publisher')
  assert.match(p.render().text, /启用邀请/)
  await p.tap('action', { action: 'confirm' })
  const invitation = p.page.onShareAppMessage()
  assert.equal(invitation.imageUrl, '/assets/estuary.png')
  assert.match(invitation.path, /^\/pages\/event\/index\?id=e1&token=demo-/)
  const token = invitation.path.split('token=')[1]
  await p.choose('guest', token)
  assert.equal(p.page.onShareAppMessage().path, '/pages/home/index')
  assert.equal(p.page.onShareAppMessage().imageUrl, '/assets/estuary.png')
  assert.match(p.render().text, /提交预约/)
  assert.doesNotMatch(p.render().text, /岗位名单|乔安|林溪/)
  await p.tap('book', {}, { value: { name: '小禾家', adults: '1', children: '2' } })
  assert.match(p.render().text, /我的预约/)
  await p.choose('owner')
  assert.match(p.render().text, /小禾家/)
  await p.tap('action', { action: 'start' })
  const code = p.page.data.event.checkin.code
  await p.choose('member')
  assert.doesNotMatch(p.render().text, /628316/)
  mini.answers.push(code)
  await p.tap('checkin')
  assert.match(p.render().text, /已完成现场签到/)
  await p.choose('owner')
  mini.answers.push('90')
  await p.tap('participant', { action: 'settle', id: 'member' })
  await home.choose('member')
  home.tap('tab', { key: 'profile' })
  assert.match(home.render().text, /1\.5.*90 分钟/)
  home.tap('tab', { key: 'inbox' })
  assert.match(home.render().text, /已核定 90 分钟/)
  assert.ok(!mini.dialogs.includes('提示'))
})

test('native application, membership review and event creation are wired to compiled WXML', async () => {
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  const home = await mini.open('home')
  await home.choose('guest')
  home.tap('tab', { key: 'profile' })
  mini.answers.push('申请人')
  await home.tap('apply')
  assert.match(home.render().text, /入队待审/)
  await home.choose('admin')
  const people = await mini.open('members')
  assert.match(people.render().text, /申请人/)
  people.tap('select', { id: 'guest' })
  assert.match(people.render().text, /确认在册并保存/)
  people.tap('toggle', { group: 'roles', index: 0 })
  people.tap('toggle', { group: 'certs', index: 0 })
  await people.tap('update', { status: 'active' })
  await home.choose('guest')
  const compose = await mini.open('compose')
  assert.match(compose.render().text, /选择模板/)
  compose.tap('template', {}, { value: '1' })
  compose.tap('date', {}, { value: '2090-10-10' })
  assert.match(compose.render().text, /巡护员最低人数/)
  await compose.tap(
    'submit',
    {},
    { value: { title: '周末服务', location: '南门', minimum: '2', minutes: '90', note: '注意安全' } },
  )
  assert.match(mini.urls.at(-1), /event\/index\?id=/)
  const id = mini.urls.at(-1).split('=')[1]
  const p = await mini.open('event', { id })
  await p.choose('admin')
  assert.match(p.render().text, /通过并发布/)
  await p.tap('review', { result: 'yes' })
  assert.equal(p.page.data.event.stage, 'published')
})

test('native cloud build carries an invitation but never sends an identity or grants local roles', async () => {
  const config = defaults()
  const ctx = { config, actorId: 'server-actor', admin: false, now: Date.now() }
  let sent
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init: (settings) => assert.equal(settings.env, cloudStub.envId),
    callFunction: async ({ name, data }) => {
      assert.equal(name, 'volunkit')
      sent = copy(data)
      return { result: request(emptyState(config.team.key), ctx, data).reply }
    },
  })
  const home = await mini.open('home')
  assert.doesNotMatch(home.render().text, /切换|本机演示|活动招募|管理权限/)
  const p = await mini.open('event', { id: 'missing', token: 'fake-token' })
  assert.match(p.render().text, /本场活动不可见/)
  assert.deepEqual(sent, { type: 'view', token: 'fake-token' })
  assert.equal(mini.app.api.select, undefined)
})

test('build refuses unrelated output, preserves developer settings and avoids cross-team carryover', () => {
  const out = path.join(scratch, 'do-not-delete')
  const project = path.join(out, 'local')
  fs.mkdirSync(project, { recursive: true })
  const existing = path.join(project, 'project.config.json')
  write(existing, { file: 'keep' })
  assert.throws(() => build({ dir, out }), /已有其他文件/)
  assert.deepEqual(json(existing), { file: 'keep' })
  assert.ok(!fs.existsSync(path.join(out, 'demo.html')))
  fs.renameSync(project, path.join(out, 'other-project'))
  const existingHTML = path.join(out, 'demo.html')
  fs.writeFileSync(existingHTML, 'unrelated')
  assert.throws(() => build({ dir, out }), /已有文件/)
  assert.equal(fs.readFileSync(existingHTML, 'utf8'), 'unrelated')
  fs.renameSync(existingHTML, path.join(out, 'other.html'))
  build({ dir, out })
  const settings = path.join(project, 'project.private.config.json')
  write(settings, { file: 'personal settings' })
  build({ dir, out })
  assert.deepEqual(json(settings), { file: 'personal settings' })
  const changed = defaults()
  changed.team.key = 'totally-different'
  assert.throws(() => build({ dir: configDir('other', changed), out }), /团队或 AppID 已更换/)
  assert.deepEqual(json(settings), { file: 'personal settings' })
})

test('custom template artwork is packed once, never duplicated inside a rule snapshot', () => {
  const config = defaults()
  const data =
    'data:image/png;base64,' +
    fs.readFileSync(path.join(local, 'miniprogram/assets/sprout.png')).toString('base64')
  config.team.brand.cover = data
  config.templates[0].art = data
  const out = path.join(scratch, 'artwork')
  const project = build({ dir: configDir('custom-artwork', config), out })
  const site = require(path.join(project, 'miniprogram/site.js'))
  const key = site.config.templates[0].art
  assert.match(key, /^image_[0-9a-f]{16}$/)
  assert.equal(site.config.team.brand.cover, key)
  assert.equal(
    fs.readdirSync(path.join(project, 'miniprogram/assets')).filter((f) => f.startsWith('image_'))
      .length,
    1,
  )
  let saved
  const session = localSession(site.config, {
    get() {},
    set(k, v) {
      saved = v
    },
  })
  assert.equal(session.call({ type: 'view' }).view.events[0].art, key)
  assert.ok(!JSON.stringify(saved).includes('data:image/'))
  config.templates[0].art = key
  assert.throws(() => loadConfig(configDir('unknown-image', config)), /模板插画/)
})

test('cloud client retries lost responses with the original ID and never retries a domain rejection', async () => {
  const config = defaults()
  const ctx = { config, actorId: 'server-actor', admin: false, now: Date.now() }
  let state = emptyState(config.team.key)
  const sent = []
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init() {},
    async callFunction({ data }) {
      sent.push(copy(data))
      if (sent.length > 2) return { result: { ok: false, code: 'STAGE', message: '请勿重复申请' } }
      const response = request(state, ctx, data)
      state = response.state
      if (sent.length === 1) throw new Error('lost reply')
      return { result: response.reply }
    },
  })
  const result = await mini.app.api.call({ type: 'apply', name: '星星' })
  assert.equal(result.replayed, true)
  assert.equal(state.members.length, 1)
  assert.equal(state.revision, 1)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].requestId, sent[1].requestId)
  assert.equal((await mini.app.api.call({ type: 'apply', name: '星星' })).code, 'STAGE')
  assert.equal(sent.length, 3)
  assert.notEqual(sent[0].requestId, sent[2].requestId)
})
