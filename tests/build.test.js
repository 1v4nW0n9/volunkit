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

test('the offline review can rebuild itself but leaves unrelated files intact', () => {
  const { writeReview } = require('../labs/reuse/build')
  const dist = path.join(scratch, 'review')
  const html = path.join(dist, 'reuse.html')
  writeReview(dist)
  const first = fs.readFileSync(html, 'utf8')
  assert.ok(first.includes('Copyright (c) 2026 VolunKit contributors'))
  assert.ok(!first.includes('{{script}}'))
  writeReview(dist)
  assert.equal(fs.readFileSync(html, 'utf8'), first)
  fs.writeFileSync(html, 'unrelated')
  assert.throws(() => writeReview(dist), /请先移走/)
  assert.equal(fs.readFileSync(html, 'utf8'), 'unrelated')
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
  for (const id of ['a', 'b']) {
    mini.answers.push(require('../core/validate').localTime(Date.now()), '现场签到表')
    await p.tap('backfill', { id })
  }
  assert.ok(p.page.data.event.can.begin)
  await p.tap('action', { action: 'begin' })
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
  assert.deepEqual(sent, { type: 'view', token: 'fake-token', screen: { kind: 'event', id: 'missing' } })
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

test('packaged cloud client and function interoperate through the SDK boundary without local fixtures', async () => {
  // The host simulates authenticated WeChat calls and one transactional document.
  // Load both bundles as generated, including the actual server entry point.
  const vm = require('node:vm')
  const { accountId } = require('../cloudfunctions/volunkit/service')
  const folder = path.join(cloud, 'cloudfunctions', 'volunkit')
  const deployment = json(path.join(folder, 'deployment.json'))
  const { appId } = deployment
  let actor = 'visitor',
    data = null,
    now = Date.parse('2027-04-04T06:00:00+08:00')
  const temporary = new Map()
  const db = {
    collection(name) {
      assert.equal(name, 'volunkit')
      return {
        where: (match) => ({
          remove: async () => {
            for (const [id, d] of temporary)
              if (Object.entries(match).every(([k, v]) => d[k] === v)) temporary.delete(id)
          },
        }),
        doc(id) {
          if (id.startsWith('temp_'))
            return {
              get: async () => ({ data: copy(temporary.get(id) || null) }),
              set: async (input) => temporary.set(id, copy(input.data)),
            }
          assert.equal(id, 'deployment')
          return {
            get: async () => ({ data: copy(data) }),
            set: async (input) => {
              data = copy(input.data)
            },
          }
        },
      }
    },
    runTransaction: (work) => work(db),
  }
  const sdk = {
    DYNAMIC_CURRENT_ENV: 'active-test-environment',
    init(options) {
      assert.equal(options.env, this.DYNAMIC_CURRENT_ENV)
    },
    database(options) {
      assert.equal(options.throwOnNotFound, false)
      return db
    },
    getWXContext: () => ({ APPID: appId, OPENID: actor }),
  }
  const server = {}
  vm.runInNewContext(fs.readFileSync(path.join(folder, 'index.js'), 'utf8'), {
    exports: server,
    Buffer,
    Date: class extends Date {
      static now() {
        return now
      }
    },
    process: { env: { VOLUNKIT_ADMINS: ' , ' + accountId(appId, 'operator') + ' , ' } },
    require(name) {
      if (name === 'wx-server-sdk') return sdk
      if (name === 'node:crypto') return require('node:crypto')
      if (name === './deployment.json') return deployment
      throw new Error('unexpected cloud dependency ' + name)
    },
  })
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init: (settings) => assert.equal(settings.env, cloudStub.envId),
    callFunction: async ({ data }) => ({
      result: copy(await server.main({ ...data, userInfo: { openId: 'operator' } })),
    }),
  })
  const call = (openid, type, fields = {}) => {
    actor = openid
    return mini.app.api.call({ type, ...fields })
  }
  const visitor = await call('visitor', 'view')
  assert.equal(visitor.view.me.admin, false)
  assert.equal(visitor.view.events.length, 0)
  assert.equal(data, null)
  for (const [id, roles] of [
    ['host', ['owner']],
    ['sender', ['publisher']],
    ['helper', []],
  ]) {
    const apply = await call(id, 'apply', { name: id })
    const update = await call('operator', 'member', {
      userId: apply.view.me.id,
      status: 'active',
      roles,
      qualifications: { trained: null },
    })
    assert.equal(update.ok, true)
    assert.equal(update.view.me.admin, true)
  }
  const { eventId } = await call('host', 'create', {
    templateId: 'family_tour',
    templateVersion: 1,
    title: '体验活动',
    location: '南门',
    start: '2027-04-05 09:00',
    overrides: { minimum: 1, children: 1, people: 2 },
  })
  assert.ok(eventId)
  assert.equal((await call('operator', 'review', { eventId, accept: true })).ok, true)
  assert.equal((await call('helper', 'enroll', { eventId })).ok, true)
  assert.equal((await call('host', 'confirm', { eventId })).ok, true)
  const { view } = await call('sender', 'confirm', { eventId })
  const token = view.events[0].shareToken
  assert.match(token, /^[a-f0-9]{48}$/)
  const reserved = await call('visitor', 'book', {
    eventId,
    token,
    adults: 1,
    children: 1,
    name: '测试家庭',
  })
  assert.equal(reserved.view.events[0].status.opening, 'full')
  assert.equal(reserved.view.events[0].roster, undefined)
  assert.equal(reserved.view.events[0].shareToken, undefined)
  assert.equal((await call('guest2', 'view')).view.events.length, 0)
  now = Date.parse('2027-04-05T08:45:00+08:00')
  const start = await call('host', 'start', { eventId })
  const code = start.view.events[0].checkin.code
  assert.match(code, /^[1-9][0-9]{5}$/)
  const checked = await call('helper', 'checkin', { eventId, code })
  assert.equal(checked.ok, true)
  assert.equal(checked.view.totalMinutes, 0)
  now += 90 * 60000
  assert.ok((await call('host', 'begin', { eventId })).ok)
  assert.equal(
    (await call('host', 'settle', { eventId, userId: checked.view.me.id, minutes: 90 })).ok,
    true,
  )
  assert.equal((await call('host', 'close', { eventId })).ok, true)
  assert.equal((await call('helper', 'view')).view.totalMinutes, 90)
  assert.equal(data.state.records.length, 1)
  assert.equal((await call('visitor', 'report')).code, 'FORBIDDEN')
  assert.match((await call('operator', 'report')).csv, /体验活动/)
  const snapshot = (await call('host', 'projectExport', { eventId })).project
  assert.equal(snapshot.batches[0].shifts[0].slots[0].minutes, 90)
  assert.ok(!JSON.stringify(snapshot).includes(token))
  assert.equal((await call('guest2', 'workspaceInstall', { project: snapshot })).code, 'FORBIDDEN')
  assert.equal((await call('operator', 'workspaceInstall', { project: snapshot })).ok, true)
  const adminPage = await mini.open('project')
  assert.match(adminPage.render().text, /体验活动/)
  const index = adminPage.page.data.workspace.members.findIndex((m) => m.id === checked.view.me.id)
  await adminPage.tap('pickMember', {}, { value: String(index) })
  await adminPage.tap('pickArea', {}, { value: '0' })
  mini.answers.push('午班甲')
  await adminPage.tap('grant')
  assert.match(adminPage.render().text, /午班甲/)
  assert.equal((await call('visitor', 'workspaceView')).code, 'FORBIDDEN')
  actor = 'helper'
  const worker = await mini.open('project')
  assert.match(worker.render().text, /认领任务/)
  assert.doesNotMatch(worker.render().text, /测试家庭/)
  await worker.tap('task', { id: 1, stage: 'claim' })
  assert.match(worker.render().text, /测试家庭/)
  mini.answers.push('等候入场')
  await worker.tap('task', { id: 1, stage: 'issue' })
  assert.match(worker.render().text, /等候入场/)
  await worker.tap('task', { id: 1, stage: 'done' })
  assert.match(worker.render().text, /已确认/)
  const backup = await call('operator', 'workspaceExport')
  assert.equal(backup.project.batches[0].demands[0].task.delivery.by, '午班甲')
  assert.equal(data.state.records.length, 1)
  assert.equal((await call('helper', 'view')).view.totalMinutes, 90)
  await call('operator', 'workspaceRevoke', {
    userId: checked.view.me.id,
    accessVersion: adminPage.page.data.workspace.accessVersion,
  })
  assert.equal((await call('helper', 'workspaceView')).code, 'FORBIDDEN')

  actor = 'operator'
  await adminPage.tap('refresh')
  const replacement = adminPage.page.data.workspace.members.find((m) => m.id !== checked.view.me.id)
  const target = adminPage.page.data.workspace.members.indexOf(replacement)
  await adminPage.tap('pickMember', {}, { value: String(target) })
  await adminPage.tap('pickArea', {}, { value: '0' })
  mini.answers.push('午班甲')
  mini.confirmations.push(true, false)
  await adminPage.tap('grant')
  assert.equal(mini.dialogs.at(-1), '接续已有代号')
  assert.match(mini.prompts.at(-1), /1 条/)
  assert.equal(
    data.state.workspace.grants.some((g) => g.userId === replacement.id),
    false,
  )
  mini.answers.push('午班甲')
  await adminPage.tap('grant')
  assert.ok(data.state.workspace.grants.some((g) => g.userId === replacement.id && g.enabled))
  await adminPage.tap('revoke', { id: replacement.id })
  assert.equal(
    data.state.workspace.grants.some((g) => g.userId === replacement.id && g.enabled),
    false,
  )
  await adminPage.tap('showJobs')
  assert.match(adminPage.render().text, /没有待交班的任务/)
  await adminPage.tap('pickMember', {}, { value: String(index) })
  await adminPage.tap('pickPermission', {}, { value: '3' })
  await adminPage.tap('duration', {}, { value: '12' })
  mini.answers.push('午班甲')
  await adminPage.tap('grant')
  assert.match(adminPage.render().text, /进度观察员/)
  actor = 'helper'
  const observer = await mini.open('project')
  assert.match(observer.render().text, /仅看汇总/)
  assert.doesNotMatch(observer.render().text, /测试家庭|认领任务/)
  actor = 'operator'
  await adminPage.tap('pause', { to: 'offline' })
  assert.match(adminPage.render().text, /已暂停写入/)
  assert.equal((await call('helper', 'workspaceView')).code, 'FORBIDDEN')
  const outward = (await call('operator', 'workspaceTransfer')).project
  assert.equal(adminPage.page.data.workspace.checksum, outward.sha256)
  const { sha256 } = require('../cloudfunctions/volunkit/storage')
  const travel = require('../core/work/transfer')
  const payload = travel.read(outward, sha256)
  const back = travel.checkpoint(payload.project, payload.history, {
    id: 'offline-boundary-0001',
    at: now,
    from: 'offline',
    to: 'wechat',
  })
  const file = travel.seal(travel.outgoing(payload.project, payload.history, back), sha256)
  await adminPage.page.install(file)
  assert.ok(adminPage.page.pendingFile.ticket.digest)
  assert.equal(adminPage.page.pendingFile.project, undefined)
  assert.equal(temporary.size, 1)
  assert.match(adminPage.render().text, /原项目第/)
  assert.match(adminPage.render().text, /文件校验通过/)
  assert.match(adminPage.render().text, /offline-boundary-0001/)
  await adminPage.tap('receive')
  assert.equal(temporary.size, 0)
  assert.match(adminPage.render().text, /撤回迁入/)
  assert.deepEqual(copy(adminPage.page.data.workspace.grants), [])
  await adminPage.tap('undo')
  assert.match(adminPage.render().text, /已暂停写入/)
  await adminPage.tap('resume')
  assert.doesNotMatch(adminPage.render().text, /已暂停写入/)
  assert.equal((await call('helper', 'workspaceView')).code, 'FORBIDDEN')
})
test('mini program backs off only on BUSY or transport errors and reuses the mutation ID', async () => {
  const sent = []
  let ready = false
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init() {},
    async callFunction({ data }) {
      sent.push(copy(data))
      return { result: ready && sent.length === 2 ? { ok: true } : { ok: false, code: 'BUSY' } }
    },
  })
  assert.equal((await mini.app.api.call({ type: 'read' })).code, 'BUSY')
  assert.equal(sent.length, 3)
  assert.equal(new Set(sent.map((x) => x.requestId)).size, 1)
  sent.length = 0
  ready = true
  assert.equal((await mini.app.api.call({ type: 'read' })).ok, true)
  assert.equal(sent.length, 2)
  assert.equal(sent[0].requestId, sent[1].requestId)
})
test('native administrator can transfer to another qualified owner and archive without losing detail access', async () => {
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  const home = await mini.open('home')
  const id = home.page.data.events[0].id
  await home.choose('admin')
  const people = await mini.open('members')
  people.tap('select', { id: 'newcomer' })
  people.tap('toggle', { group: 'roles', index: 0 })
  await people.tap('update', { status: 'active' })
  const screen = await mini.open('event', { id })
  assert.match(screen.render().text, /选择接任负责人/)
  mini.answers.push('移交值班')
  await screen.tap('takeover', {}, { value: '0' })
  assert.match(screen.render().text, /最近移交.*应急接管.*经办人.*移交值班/)
  await screen.choose('newcomer')
  assert.ok(screen.page.data.event.own)
  mini.answers.push('天气原因')
  await screen.tap('cancel')
  await home.tap('refresh')
  assert.ok(!home.page.data.view.events.some((e) => e.id === id))
  await home.tap('filterList', { key: 'archive' })
  assert.equal(home.page.data.events[0].id, id)
  assert.match(home.render().text, /已取消/)
})
test('compiled WeChat project page records a shipment and reveals the receipt button only to its recipient', async () => {
  const { defaults } = require('../core/work/plan')
  const { create, change } = require('../core/work/project')
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  const { api } = mini.app
  const team = mini.app.site.config.team
  const who = { now: Date.now(), actor: '协调员' }
  const p = create(
    {
      id: 'mini_parcel',
      teamKey: team.key,
      team: team.brand.team,
      color: team.theme.primary,
      title: '交接',
      name: '资源',
      plan: defaults('resources'),
    },
    who,
  )
  const project = change(
    p,
    {
      type: 'add',
      batchId: 1,
      source: 'desk',
      kind: 'demands',
      values: { code: 'R01', reference: '需求代号甲', resource: '水', area: '一组', quantity: '100' },
    },
    who,
  )
  api.select('admin')
  let w = (await api.call({ type: 'workspaceInstall', project })).workspace
  for (const [userId, actor] of [
    ['member', '甲'],
    ['owner', '乙'],
  ]) {
    w = (
      await api.call({
        type: 'workspaceGrant',
        role: 'worker',
        batchId: 1,
        actor,
        userId,
        area: '一组',
        accessVersion: w.accessVersion,
      })
    ).workspace
  }
  api.select('member')
  const sender = await mini.open('project')
  assert.match(sender.render().text, /分批承诺/)
  mini.answers.push('60')
  await sender.tap('movement', { type: 'pledge', id: 1 })
  assert.match(sender.render().text, /本人待发 60/)
  mini.answers.push('乙', '40')
  await sender.tap('movement', { type: 'ship', id: 1 })
  assert.match(sender.render().text, /在途 40/)
  assert.doesNotMatch(sender.render().text, /核收 #/)
  api.select('owner')
  const receiver = await mini.open('project')
  assert.match(receiver.render().text, /核收 #4/)
  assert.doesNotMatch(receiver.render().text, /需求代号甲/)
  mini.answers.push('35')
  await receiver.tap('movement', { type: 'receive', id: 1, shipment: 4 })
  assert.match(receiver.render().text, /在途 5 · 已收 35/)
})
test('compiled WeChat home lets an administrator file and inspect a cancelled activity without showing it after a role switch', async () => {
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  const home = await mini.open('home')
  const id = home.page.data.view.events[0].id
  const page = await mini.open('event', { id })
  await page.choose('owner')
  mini.answers.push('天气突变')
  await page.tap('cancel')
  await home.choose('admin')
  await home.tap('tab', { key: 'profile' })
  assert.match(home.render().text, /活动归档与恢复/)
  await home.tap('archiveList', { mode: 'recent' })
  assert.match(home.render().text, /只读归档/)
  await home.tap('archiveAction', { action: 'save', index: 0 })
  assert.match(home.render().text, /只读查阅/)
  assert.equal(home.page.data.view.historyCount, 0)
  await home.tap('archiveAction', { action: 'view', index: 0 })
  assert.match(home.render().text, /导出活动交接快照/)
  await home.choose('member')
  assert.equal(home.page.data.catalog, null)
  assert.equal(home.page.data.archive, null)
  assert.doesNotMatch(home.render().text, /只读查阅|导出活动交接快照|活动归档与恢复/)
  await home.choose('admin')
  await home.tap('archiveList', { mode: 'stored' })
  mini.answers.push('核对原始名单')
  await home.tap('archiveAction', { action: 'restore', index: 0 })
  assert.equal(home.page.data.view.historyCount, 1)
  assert.match(home.render().text, /只读归档/)
})
test('compiled WeChat owner can reconcile a paper-only event using the same clock and records as the cloud handler', async () => {
  const { team, prepare, helpers } = require('./pilot')
  const { who } = require('./cloud-simulator')
  const { localTime } = require('../core/validate')
  const c = await team()
  const id = await prepare(c)
  const start = localTime(c.now() + 3600000)
  c.tick(26)
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init() {},
    callFunction: async ({ data }) => ({ result: await c.send('leader', data.type, copy(data)) }),
  })
  const p = await mini.open('event', { id })
  assert.match(p.render().text, /事后核对纸质签到表/)
  mini.answers.push('现场记录')
  await p.tap('paper', { action: 'openPaper' })
  for (const user of helpers) {
    mini.answers.push(start, '签到表')
    await p.tap('backfill', { id: who(user) })
  }
  assert.match(p.render().text, /补录实际开场/)
  mini.answers.push(start, '活动现场记录')
  await p.tap('paper', { action: 'beginPaper' })
  assert.match(p.render().text, /事后核对/)
  assert.doesNotMatch(p.render().text, /刷新签到码/)
  assert.equal(p.page.data.event.began, start)
  await p.tap('action', { action: 'close' })
  assert.equal(p.page.data.event.stage, 'closed')
})
test('compiled mini program pages show independent event, directory, inbox and service result pages with full counts', async () => {
  const { fixture } = require('./fixture')
  const f = fixture()
  f.open()
  f.act('owner', 'start')
  f.kickoff()
  f.act('owner', 'settle', { userId: 'member', minutes: 90 })
  const state = f.state()
  const activity = state.events.find((e) => e.id === f.family)
  const rows = Array.from({ length: 24 }, (_, i) => i)
  const member = state.members.find((m) => m.id === 'member')
  const record = state.records[0]
  state.events = rows.map((i) => ({ ...copy(activity), id: 'event' + i, title: '第' + i + '场' }))
  state.members = rows.map((i) => ({
    ...copy(member),
    id: i ? 'm' + i : 'member',
    name: '第' + i + '人',
  }))
  state.records = rows.map((i) => ({ ...record, title: '服务' + i, number: 'N' + i }))
  state.messages = rows.map((i) => ({
    id: 'msg' + i,
    to: 'member',
    eventId: 'event' + i,
    at: f.now(),
    title: '通知' + i,
    body: '模拟',
    read: false,
  }))
  let admin = false
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init: () => {},
    callFunction: async ({ data }) => {
      const ctx = { config: f.config, actorId: 'member', admin, now: f.now() }
      const result = request(state, ctx, data)
      return { result: result.reply }
    },
  })
  const home = await mini.open('home')
  assert.match(home.render().text, /第0场.*1 \/ 2 · 共 24 条/)
  await home.tap('turnPage', { list: 'events', page: 1 })
  assert.match(home.render().text, /第20场.*2 \/ 2 · 共 24 条/)
  await home.tap('tab', { key: 'inbox' })
  assert.match(home.render().text, /24 未读.*通知0/)
  await home.tap('turnPage', { list: 'messages', page: 1 })
  assert.match(home.render().text, /通知23/)
  await home.tap('tab', { key: 'profile' })
  assert.match(home.render().text, /36 服务小时.*24 核定记录.*服务0/)
  await home.tap('turnPage', { list: 'records', page: 1 })
  assert.match(home.render().text, /服务23/)
  assert.equal(home.page.data.view.paging.events.page, 1)
  assert.equal(home.page.data.view.paging.messages.page, 1)
  admin = true
  const people = await mini.open('members')
  assert.match(people.render().text, /团队成员 · 24.*第0人/)
  await people.tap('turnPage', { page: 1 })
  assert.match(people.render().text, /第23人/)
  assert.doesNotMatch(people.render().text, /第0人/)
  const detail = await mini.open('event', { id: 'event21' })
  assert.equal(detail.page.data.view.events.length, 1)
  assert.equal(detail.page.data.event.title, '第21场')
  assert.match(detail.render().text, /第21场/)
  assert.ok(!mini.dialogs.includes('提示'))
})
test('编译后的小程序从首次建队到任免、发布规则和交接都只使用当前账号', async () => {
  const { cloud: simulate, who } = require('./cloud-simulator')
  const db = simulate([], { bootstrap: who('jia'), adminIds: [] })
  let actor = 'jia'
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init() {},
    async callFunction({ data }) {
      return { result: await db.send(actor, data.type, copy(data)) }
    },
  })
  const home = await mini.open('home')
  home.tap('tab', { key: 'profile' })
  assert.match(home.render().text, /组织运营 · 初始化/)
  home.tap('operations')
  assert.equal(mini.urls.at(-1), '/pages/operations/index')
  const p = await mini.open('operations')
  await p.tap('initialize')
  assert.match(p.render().text, /首次建队登记/)
  await p.tap('register', {}, { value: { name: '甲', roles: ['owner'] } })
  assert.doesNotMatch(p.render().text, /首次建队登记/)
  await p.tap('tab', { id: 'terms' })
  p.tap('importPanel')
  assert.match(p.render().text, /核验依据编号/)
  p.tap('certificate', { index: 0 }, { value: true })
  p.tap('expiry', { index: 0 }, { value: '2090-12-01' })
  await p.tap('verified', {}, { value: { name: '丁', userId: who('ding'), basis: '岗位培训册 12' } })
  const d = (await db.ok('ding', 'view')).view.me
  assert.equal(d.qualifications.trained, Date.parse('2090-12-01T23:59:59+08:00'))
  assert.equal(d.admin, false)
  await db.ok('yi', 'apply', { name: '乙' })
  const members = await mini.open('members')
  const target = { id: who('yi') }
  members.tap('select', target)
  await members.tap('update', { status: 'active' })
  members.tap('select', target)
  assert.match(members.render().text, /任命业务管理员/)
  mini.confirmations.push(true, false)
  await members.tap('manage', { action: 'opsAppoint' })
  assert.equal((await db.ok('yi', 'view')).view.me.admin, false)
  await members.tap('manage', { action: 'opsAppoint' })
  assert.match(mini.prompts.at(-1), new RegExp(who('yi')))
  assert.equal((await db.ok('yi', 'view')).view.me.admin, true)
  members.tap('select', target)
  await members.tap('update', { status: 'suspended' })
  assert.match(mini.prompts.at(-1), /撤销.*管理任职/)
  await p.tap('refresh')
  await p.tap('tab', { id: 'policy' })
  p.tap('editPost', { index: 1 })
  assert.match(p.render().text, /任职方式/)
  p.tap('mode', { key: 'mode', index: 1 }, { value: '2' })
  await p.tap('previewPolicy')
  assert.match(p.render().text, /有效业务管理员 2/)
  assert.match(p.render().text, /现行规则.*模板声明.*团队默认.*拟生效/)
  assert.match(p.render().text, /请确认放宽审批/)
  mini.confirmations.push(false)
  await p.tap('savePolicy')
  assert.equal(p.page.data.org.policyVersion, 1)
  await p.tap('savePolicy')
  assert.equal(p.page.data.org.policyVersion, 2)
  const compose = await mini.open('compose')
  compose.tap('template', {}, { value: '1' })
  assert.match(compose.render().text, /业务管理员.*免审.*发布招募/)
  compose.tap('date', {}, { value: '2090-08-11' })
  await compose.tap(
    'submit',
    {},
    { value: { title: '巡护', location: '北门', minimum: '2', minutes: '90' } },
  )
  const event = await mini.open('event', { id: mini.urls.at(-1).split('=')[1] })
  assert.match(event.render().text, /按当时规则免审/)
  const { eventId } = await db.ok('jia', 'create', {
    title: '待审批的亲子导赏',
    location: '林间小路',
    start: '2090-10-12 10:00',
    opsVersion: p.page.data.org.version,
    templateId: 'family_tour',
    templateVersion: 1,
  })
  actor = 'yi'
  const stale = await mini.open('event', { id: eventId })
  assert.match(stale.render().text, /通过并发布/)
  actor = 'jia'
  await members.tap('refresh')
  members.tap('select', target)
  await members.tap('manage', { action: 'opsRevoke' })
  actor = 'yi'
  await stale.tap('review', { result: 'yes' })
  assert.match(stale.render().text, /有效的复核岗位/)
  assert.equal(stale.page.data.event, null)
  actor = 'jia'
  members.tap('select', target)
  await members.tap('manage', { action: 'opsOffer' })
  actor = 'yi'
  const receiver = await mini.open('operations')
  assert.match(receiver.render().text, /核对并接收/)
  await receiver.tap('transfer', { type: 'opsAccept' })
  assert.equal(receiver.page.data.org.me.superAdmin, true)
  await receiver.tap('tab', { id: 'log' })
  assert.match(receiver.render().text, /接收移交.*变更前.*变更后/)
  actor = 'jia'
  await p.tap('refresh')
  assert.equal(p.page.data.org.me.admin, false)
  assert.equal(p.page.data.edit, null)
  assert.doesNotMatch(p.render().text, /发布规则|选择成员任免/)
})

test('编译后的组织运营页面按资质申请岗位，分派、接单和独立核定工时', async () => {
  const mini = miniRuntime(path.join(local, 'miniprogram'))
  mini.app.api.select('admin')
  const p = await mini.open('operations')
  await p.tap('initialize')
  await p.tap('tab', { id: 'policy' })
  p.tap('addPost')
  const field = (key, value) => p.tap('postField', { index: 3, key }, { value })
  field('name', '物资维护')
  field('requires', ['trained'])
  field('route', '1')
  field('termDays', '30')
  field('minimum', '1')
  await p.tap('previewPolicy')
  assert.match(p.render().text, /新增物资维护/)
  await p.tap('savePolicy')
  mini.app.api.select('member')
  const member = await mini.open('operations')
  assert.match(member.render().text, /物资维护.*申请任职/)
  await member.tap('position', { action: 'opsApply', id: 'duty_1' })
  assert.match(member.render().text, /撤回申请/)
  mini.app.api.select('admin')
  await p.tap('refresh')
  await p.tap('tab', { id: 'terms' })
  assert.match(p.render().text, /待我复核 · 1/)
  await p.tap('decide', { index: 0, accept: 'yes' })
  const index = p.page.data.org.terms.rows.findIndex((a) => a.position === 'duty_1')
  mini.answers.push('核点现场物资')
  await p.tap('assign', { index })
  mini.app.api.select('member')
  await member.tap('refresh')
  await member.tap('tab', { id: 'tasks' })
  assert.match(member.render().text, /核点现场物资.*接单/)
  await member.tap('task', { index: 0, type: 'opsStartTask' })
  mini.answers.push('盘点 8 箱', '45')
  await member.tap('task', { index: 0, type: 'opsSubmit' })
  assert.match(member.render().text, /待核定.*45 分钟/)
  mini.app.api.select('admin')
  await p.tap('refresh')
  await p.tap('tab', { id: 'tasks' })
  assert.match(p.render().text, /核定工作/)
  await p.tap('task', { index: 0, type: 'opsVerify', decision: 'yes' })
  assert.equal(mini.app.api.select('member').totalMinutes, 45)
})

test('编译后的小程序拒绝刷新前的复核操作，负责人到期后保留退回路径，续任提醒可以取消', async () => {
  const { cloud: simulate, who } = require('./cloud-simulator')
  const { NOW } = require('./fixture')
  const { localTime } = require('../core/validate')
  const { defaults: rules } = require('../core/organization/policy')
  const config = defaults()
  config.team.operations = rules(config.team)
  config.team.operations.positions[1].termDays = 1
  const db = simulate([], { bootstrap: who('jia'), adminIds: [], config })
  let actor = 'bing'
  const state = () => db.docs().get('deployment')?.state
  const op = (type, fields = {}) =>
    db.ok('jia', type, { confirmed: true, opsVersion: state()?.organization.version || 0, ...fields })
  await op('opsInitialize')
  await op('opsRegister', { name: '甲', roles: [] })
  await op('opsImport', {
    rows: [{ userId: who('bing'), name: '丙', basis: '模拟名册', qualifications: {} }],
  })
  await op('opsAppoint', { position: 'owner', userId: who('bing') })
  const mini = miniRuntime(path.join(cloud, 'miniprogram'), {
    init() {},
    async callFunction({ data }) {
      return { result: await db.send(actor, data.type, copy(data)) }
    },
  })
  const compose = await mini.open('compose')
  const date = localTime(NOW + 3 * 86400000).slice(0, 10)
  compose.tap('date', {}, { value: date })
  const value = {
    title: '模拟导赏',
    location: '南门',
    minimum: '1',
    minutes: '90',
    people: '16',
    children: '8',
  }
  mini.confirmations.push(false)
  await compose.tap('submit', {}, { value })
  assert.match(mini.prompts.at(-1), /任期.*续任/)
  assert.equal(state().events.length, 0)
  await compose.tap('submit', {}, { value })
  const id = state().events[0].id
  actor = 'jia'
  const page = await mini.open('event', { id })
  assert.match(page.render().text, /通过并发布/)
  const old = page.page.sender()
  await page.tap('refresh')
  await old('review', { accept: true })
  assert.match(mini.prompts.at(-1), /页面已变化/)
  const another = await mini.open('event', { id })
  mini.answers.push('请明确集合地点')
  await page.tap('review', { result: 'no' })
  actor = 'bing'
  const edit = await mini.open('compose', { id })
  await edit.tap('submit', {}, { value: { ...value, location: '东门' } })
  assert.equal(state().events[0].location, '东门')
  actor = 'jia'
  await another.tap('review', { result: 'yes' })
  assert.match(another.render().text, /申请内容或负责人已变化/)
  assert.equal(state().events[0].stage, 'pending')
  await page.tap('refresh')
  assert.match(page.render().text, /曾退回.*南门.*请明确集合地点/)
  db.tick(24)
  await page.tap('refresh')
  assert.doesNotMatch(page.render().text, /通过并发布/)
  assert.match(page.render().text, /不符合本场岗位.*退回修改/)
  mini.answers.push('请协调其他合格负责人')
  await page.tap('review', { result: 'no' })
  assert.equal(state().events[0].stage, 'returned')
})
