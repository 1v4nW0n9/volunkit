const fs = require('node:fs')
const path = require('node:path')
const { test, expect } = require('@playwright/test')
const axe = require('axe-core')
const asset = (file) => path.join(process.env.VOLUNKIT_UI_BUILD, file)

const action = (p, name, value) =>
  p.locator('[data-action="' + name + '"]' + (value === undefined ? '' : '[data-value="' + value + '"]'))
async function click(p, name, value) {
  await action(p, name, value).click({ timeout: 3000 })
}
async function role(p, id) {
  await click(p, 'roles')
  await click(p, 'choose', id)
  await expect(p.locator('dialog')).not.toBeVisible()
}
const submit = (p) => p.locator('dialog [type=submit]').click({ timeout: 3000 })
async function noOverflow(p) {
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1)
}
async function capture(p, name) {
  if (process.env.VOLUNKIT_SHOTS_DIR) {
    await p.screenshot({
      path: path.join(process.env.VOLUNKIT_SHOTS_DIR, name + '.png'),
      animations: 'disabled',
    })
  }
}
async function saved(p, actionName) {
  const download = p.waitForEvent('download', { timeout: 3000 })
  await click(p, actionName)
  const file = await download
  return fs.readFileSync(await file.path(), 'utf8')
}
const errors = new WeakMap()
test.beforeEach(async ({ page }) => {
  const failures = []
  errors.set(page, failures)
  page.on('pageerror', (error) => failures.push(error.message))
  page.on('console', (message) => {
    if (message.type() === 'error') failures.push(message.text().slice(0, 200))
  })
  // No network access is needed. Serve only the freshly built standalone files.
  await page.route('**/*', async (route) => {
    const url = new URL(route.request().url())
    if (
      url.origin === 'http://127.0.0.1:4173' &&
      ['/demo.html', '/configurator.html'].includes(url.pathname)
    ) {
      return route.fulfill({
        path: asset(url.pathname.slice(1)),
        contentType: 'text/html; charset=utf-8',
      })
    }
    failures.push('unplanned request: ' + url.origin)
    await route.abort()
  })
})
test.afterEach(async ({ page }) => expect(errors.get(page)).toEqual([]))

async function openFamily(page) {
  await click(page, 'enroll')
  await expect(page.locator('.staff-block')).toContainText('已达标')
  await role(page, 'owner')
  await click(page, 'confirm')
  await role(page, 'publisher')
  await click(page, 'confirm')
  await click(page, 'invite')
  await click(page, 'tryInvitation')
  await expect(page.locator('.event-card')).toHaveCount(1)
  await expect(page.locator('.staff-block')).toHaveCount(0)
}

test('volunteer, owner, publisher, family, shortage, reconfirm, check-in and immutable card', async ({
  page,
}) => {
  await page.goto('/demo.html')
  await expect(page.locator('.event-card')).toHaveCount(4)
  await capture(page, 'schedule')
  await openFamily(page)
  await click(page, 'book')
  await page.getByLabel('预约称呼').fill('林家')
  await page.getByLabel('儿童数', { exact: true }).fill('9')
  await submit(page)
  await expect(page.locator('dialog .error')).toContainText('儿童名额不足')
  await page.getByLabel('儿童数', { exact: true }).fill('2')
  await submit(page)
  await expect(page.locator('.booking-block')).toContainText('林家')
  await page.reload()
  await expect(page.locator('.booking-block')).toContainText('2 位儿童')
  await role(page, 'member')
  await click(page, 'withdraw')
  await click(page, 'confirm-action')
  await expect(page.locator('.warning')).toContainText('暂停新增预约')
  await role(page, 'owner')
  await expect(action(page, 'urgent')).toBeVisible()
  await expect(page.locator('.detail')).toContainText('林家')
  await capture(page, 'shortage')
  await click(page, 'tab', 'inbox')
  await expect(page.locator('main')).toContainText('已取消助教报名')
  await click(page, 'read')
  await expect(page.locator('.counter')).toHaveCount(0)
  await role(page, 'member')
  await click(page, 'enroll')
  await role(page, 'owner')
  await click(page, 'confirm')
  await role(page, 'publisher')
  await click(page, 'confirm')
  await role(page, 'owner')
  await click(page, 'start')
  await click(page, 'confirm-action')
  const code = await page.locator('.code').innerText()
  await role(page, 'member')
  await click(page, 'checkin')
  await page.locator('input[name=code]').fill('123456')
  await submit(page)
  await expect(page.locator('dialog .error')).toContainText('签到码不正确')
  await page.locator('input[name=code]').fill(code)
  await submit(page)
  await role(page, 'owner')
  for (const id of ['a', 'b']) {
    await click(page, 'backfill', id)
    await page.locator('dialog input[name=reason]').fill('现场签到表')
    await submit(page)
  }
  await click(page, 'begin')
  await click(page, 'confirm-action')
  await click(page, 'settle', 'member')
  await page.locator('input[name=minutes]').fill('90')
  await submit(page)
  await expect(action(page, 'settle', 'member')).toHaveCount(0)
  await click(page, 'close')
  await click(page, 'confirm-action')
  await role(page, 'member')
  await click(page, 'tab', 'profile')
  await expect(page.locator('.record')).toContainText('1.5 小时')
  await capture(page, 'card')
  await role(page, 'admin')
  await click(page, 'tab', 'profile')
  await click(page, 'report')
  const csv = await saved(page, 'confirm-action')
  expect(csv).toContain('"林溪"')
  expect(csv).toContain('"90"')
  await click(page, 'reset')
  await click(page, 'confirm-action')
  await expect(page.locator('.staff-block')).toContainText('还差 1 人')
})

test('apply for membership, grant a qualification, apply for a role and complete training', async ({
  page,
}) => {
  await page.goto('/demo.html')
  await role(page, 'guest')
  await expect(page.locator('.event-card')).toHaveCount(0)
  await click(page, 'tab', 'profile')
  await click(page, 'apply')
  await page.getByLabel('成员称呼').fill('测试成员')
  await submit(page)
  await role(page, 'admin')
  await click(page, 'tab', 'profile')
  await click(page, 'members')
  await click(page, 'manage', 'guest')
  await page.locator('[name=qual-trained]').check()
  await submit(page)
  await role(page, 'guest')
  await expect(action(page, 'enroll')).toBeVisible()
  await role(page, 'newcomer')
  await expect(page.locator('.warning')).toContainText('缺少有效资质')
  await page.locator('.event-card').filter({ hasText: '内部培训' }).click()
  await click(page, 'enroll')
  await role(page, 'owner')
  await click(page, 'accept', 'newcomer')
  await click(page, 'start')
  await click(page, 'confirm-action')
  await role(page, 'newcomer')
  await click(page, 'checkin')
  await page.locator('[name=code]').fill('628316')
  await submit(page)
  await role(page, 'owner')
  await expect(action(page, 'grant', 'newcomer')).toHaveCount(0)
  await click(page, 'begin')
  await click(page, 'confirm-action')
  await click(page, 'grant', 'newcomer')
  await click(page, 'confirm-action')
  await role(page, 'newcomer')
  await click(page, 'tab', 'profile')
  await expect(page.locator('.personal')).toContainText('基础培训')
  await expect(page.locator('.record')).toHaveCount(0)
})

test('owner submits, admin returns, owner amends and admin publishes with template overrides', async ({
  page,
}) => {
  await page.goto('/demo.html')
  await role(page, 'owner')
  await click(page, 'create')
  await page.locator('[name=title]').fill('社区讲座')
  await page.locator('[name=location]').fill('会议室')
  await page.locator('[name=template]').selectOption('lecture')
  await page.locator('[name=people]').fill('15')
  await submit(page)
  await expect(page.locator('.detail')).toContainText('待审批')
  await role(page, 'admin')
  await click(page, 'rejectEvent')
  await page.locator('[name=reason]').fill('请确认地点')
  await submit(page)
  await role(page, 'owner')
  await expect(page.locator('.detail')).toContainText('请确认地点')
  await click(page, 'resubmit')
  await page.locator('[name=location]').fill('社区会议室')
  await submit(page)
  await role(page, 'admin')
  await expect(page.locator('.detail')).toContainText('第 2 轮')
  await expect(page.locator('.detail')).toContainText('曾退回')
  await click(page, 'acceptEvent')
  await role(page, 'member')
  await expect(page.locator('.detail')).not.toContainText('请确认地点')
  await expect(page.locator('.detail')).toContainText('社区会议室')
  await expect(page.locator('.booking-block')).toContainText('15')
  await click(page, 'enroll')
  await expect(page.locator('.detail')).toContainText('报名待审')
})

test('template editor simulates a real booking, requalification and two approvals', async ({ page }) => {
  await page.goto('/configurator.html')
  await capture(page, 'editor')
  await click(page, 'templates')
  await expect(page.locator('.simulation')).toContainText('待领队确认')
  await capture(page, 'templates')
  await click(page, 'trial-approve')
  await click(page, 'trial-approve')
  await page.locator('[data-count=children]').fill('9')
  await click(page, 'trial-book')
  await expect(page.locator('#preview')).toContainText('儿童名额不足')
  await page.locator('[data-count=children]').fill('2')
  await click(page, 'trial-book')
  await expect(page.locator('#preview')).toContainText('还可预约 6 位儿童')
  await click(page, 'trial-revoke')
  await expect(page.locator('#preview')).toContainText('已保留原预约')
  await click(page, 'trial-add')
  await expect(page.locator('#preview')).toContainText('待领队确认')
  await click(page, 'trial-approve')
  await click(page, 'trial-approve')
  await click(page, 'trial-release')
  await expect(page.locator('#preview')).toContainText('还可预约 8 位儿童')
  await page.locator('[data-path="templates.0.staff.minimum"]').fill('0')
  await expect(page.locator('#validation')).toContainText('最低人数')
  await page.locator('[data-path="templates.0.staff.minimum"]').fill('5')
  await click(page, 'duplicate')
  await expect(page.locator('.choices button')).toHaveCount(5)
  await click(page, 'remove')
  await click(page, 'confirm-action')
  await expect(page.locator('.choices button')).toHaveCount(4)
  for (const [index, name] of ['亲子导赏', '志愿巡护', '成人讲座', '内部培训'].entries()) {
    await click(page, 'template', String(index))
    await expect(page.locator('.simulation h3')).toHaveText(name)
  }
})

test('export, import and open a branded offline demo, escaped labels stay inert', async ({ page }) => {
  await page.goto('/configurator.html')
  await page.locator('[data-path="team.brand.name"]').fill('小岛拾光')
  const title = '</script><b>标题</b>'
  await page.locator('[data-path="team.brand.team"]').fill(title)
  await page
    .locator('[data-upload="team.brand.logo"]')
    .setInputFiles(asset('local/miniprogram/assets/sprout.png'))
  await expect(page.locator('.phone-head img')).toHaveAttribute('src', /^data:image\/png/)
  await click(page, 'templates')
  await page.locator('[data-path="templates.0.staff.minimum"]').fill('4')
  await click(page, 'export')
  const team = await saved(page, 'team-json')
  const templates = await saved(page, 'templates-json')
  expect(JSON.parse(team).brand.name).toBe('小岛拾光')
  expect(JSON.parse(templates)[0].staff.minimum).toBe(4)
  await click(page, 'dismiss')
  await click(page, 'reset')
  await click(page, 'confirm-action')
  for (const [key, data] of Object.entries({ team, templates })) {
    await click(page, 'import')
    await page
      .locator('[data-load="' + key + '"]')
      .setInputFiles({ name: key + '.json', mimeType: 'application/json', buffer: Buffer.from(data) })
    await expect(page.locator('dialog')).not.toBeVisible()
  }
  const demo = await saved(page, 'demo')
  await page.route('**/custom.html', (route) =>
    route.fulfill({ body: demo, contentType: 'text/html; charset=utf-8' }),
  )
  await page.goto('/custom.html')
  await expect(page.locator('.brand')).toContainText('小岛拾光')
  await expect(page.locator('.brand')).toContainText(title)
  await expect(page.locator('.brand b')).toHaveCount(0)
  await expect(page.locator('.staff-block')).toContainText('还差 1 人')
  await click(page, 'help')
  await expect(page.locator('.guide')).toContainText('起始 3 人，最低要求 4 人')
  await page.getByRole('button', { name: '知道了' }).click()
  await click(page, 'enroll')
  await expect(page.locator('.staff-block')).toContainText('已达标')
})

test('a single training template has matching sample material and no audience controls', async ({
  page,
}) => {
  await page.goto('/configurator.html')
  const training = require('../../examples/templates.json').find((t) => t.id === 'training')
  await click(page, 'import')
  await page.locator('[data-load="templates"]').setInputFiles({
    name: 'templates.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify([training])),
  })
  await expect(page.locator('.simulation h3')).toHaveText('内部培训')
  await expect(action(page, 'trial-book')).toHaveCount(0)
  const demo = await saved(page, 'demo')
  await page.route('**/training.html', (route) =>
    route.fulfill({ body: demo, contentType: 'text/html; charset=utf-8' }),
  )
  await page.goto('/training.html')
  await expect(page.locator('.event-card')).toHaveCount(1)
  await expect(page.locator('.event-card')).toContainText('新伙伴入门工作坊')
  await click(page, 'help')
  await expect(page.locator('.guide')).toContainText('确认培训结果')
  await expect(page.locator('.guide')).not.toContainText('启用邀请')
  await page.getByRole('button', { name: '知道了' }).click()
  await click(page, 'enroll')
  await role(page, 'owner')
  await expect(page.locator('.detail')).toContainText('待审核')
  await expect(page.locator('.booking-block')).toHaveCount(0)
})

test('mobile switching opens invitation, protects privacy, cancels and returns to list', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/demo.html')
  await capture(page, 'mobile')
  await page.locator('.event-card').first().click()
  await capture(page, 'mobile-detail')
  await openFamily(page)
  await click(page, 'book')
  await page.locator('[name=name]').fill('小禾家')
  await submit(page)
  await noOverflow(page)
  await click(page, 'release')
  await click(page, 'confirm-action')
  await expect(action(page, 'book')).toBeVisible()
  await click(page, 'back')
  await expect(page.locator('.schedule')).toBeVisible()
})

for (const width of [320, 375, 430, 768, 821, 1024, 1280, 1600]) {
  test('layouts fit ' + width + 'px', async ({ page }) => {
    await page.setViewportSize({ width, height: 880 })
    await page.goto('/demo.html')
    await noOverflow(page)
    await page.locator('.event-card').first().click()
    await noOverflow(page)
    await click(page, 'roles')
    await noOverflow(page)
    await page.goto('/configurator.html')
    await noOverflow(page)
    await click(page, 'templates')
    await noOverflow(page)
    await click(page, 'operations')
    await noOverflow(page)
    await click(page, 'new-post')
    await noOverflow(page)
  })
}

test('accessibility smoke check for the schedule, roles, brand and template editor', async ({
  page,
}) => {
  for (const [path, panel] of [
    ['/demo.html'],
    ['/demo.html', 'roles'],
    ['/configurator.html'],
    ['/configurator.html', 'templates'],
    ['/configurator.html', 'operations'],
  ]) {
    await page.goto(path)
    if (panel) await click(page, panel)
    await page.evaluate(axe.source)
    const violations = await page.evaluate(async () => {
      const results = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return results.violations.map((v) => ({
        id: v.id,
        items: v.nodes.map((n) => n.target + ' ' + n.failureSummary).slice(0, 4),
      }))
    })
    expect.soft(violations).toEqual([])
  }
})

test('long brand, role and navigation labels remain usable on narrow screens', async ({ page }) => {
  await page.goto('/configurator.html')
  for (const [path, value] of [
    ['brand.name', '小岛与森林的四季探索志愿服务工具箱'],
    ['brand.team', '林间湿地及社区关怀志愿服务联合团队'],
    ['terms.member', '巡护与讲解志愿服务伙伴'],
    ['navigation.events', '本月活动日程'],
    ['navigation.inbox', '站内消息通知'],
    ['navigation.profile', '个人服务记录'],
  ])
    await page.locator('[data-path="team.' + path + '"]').fill(value)
  const demo = await saved(page, 'demo')
  await page.route('**/wide.html', (route) =>
    route.fulfill({ body: demo, contentType: 'text/html; charset=utf-8' }),
  )
  await page.goto('/wide.html')
  for (const width of [320, 375, 430, 820, 821, 1024, 1440]) {
    await page.setViewportSize({ width, height: 900 })
    await noOverflow(page)
    const rects = await page
      .locator('header .brand, header nav,header .user-area')
      .evaluateAll((nodes) => nodes.map((node) => node.getBoundingClientRect().toJSON()))
    expect(rects[0].right).toBeLessThanOrEqual(rects[2].left + 1)
    if (width > 820) {
      expect(rects[0].right).toBeLessThanOrEqual(rects[1].left + 1)
      expect(rects[1].right).toBeLessThanOrEqual(rects[2].left + 1)
    }
  }
  await click(page, 'roles')
  await expect(page.locator('dialog')).toBeVisible()
})
test('administrator rehearses a read-only archive, snapshot and recovery without reopening invitations', async ({
  page,
}) => {
  await page.goto('/demo.html')
  await role(page, 'owner')
  await click(page, 'cancel')
  await page.locator('dialog input[name=reason]').fill('天气原因')
  await submit(page)
  await role(page, 'admin')
  await click(page, 'tab', 'profile')
  await click(page, 'archive-list')
  await click(page, 'archive-save')
  await click(page, 'confirm-action')
  await click(page, 'archive-view')
  await expect(page.locator('dialog')).toContainText('归档于')
  await page.setViewportSize({ width: 375, height: 760 })
  await noOverflow(page)
  const snapshot = JSON.parse(await saved(page, 'archive-export'))
  expect(snapshot.sample).toBe(true)
  expect(snapshot.batches[0].demands).toHaveLength(0)
  await click(page, 'archive-page')
  await click(page, 'archive-restore')
  await page.locator('[name=reason]').fill('回查原记录')
  await submit(page)
  await expect(page.locator('dialog')).toContainText('已取消')
  await click(page, 'dismiss')
  await role(page, 'member')
  await click(page, 'tab', 'profile')
  await expect(action(page, 'archive-list')).toHaveCount(0)
})
test('paper roster after a device outage uses actual times and never displays an expired check-in code', async ({
  page,
}) => {
  await page.clock.setFixedTime(new Date('2027-04-06T01:00:00Z'))
  await page.goto('/demo.html')
  await click(page, 'enroll')
  await page.clock.setFixedTime(new Date('2027-04-11T01:00:00Z'))
  await role(page, 'owner')
  await click(page, 'openPaper')
  const reason = () => page.locator('dialog input[name=reason]').fill('纸质记录核实')
  await reason()
  await submit(page)
  await expect(action(page, 'renewCode')).toHaveCount(0)
  for (const id of ['a', 'b', 'member']) {
    await click(page, 'backfill', id)
    await page.locator('dialog input[name=actual]').fill('2027-04-10 09:20')
    await reason()
    await submit(page)
  }
  await click(page, 'beginPaper')
  await page.locator('dialog input[name=actual]').fill('2027-04-10 09:30')
  await reason()
  await submit(page)
  await expect(action(page, 'settle', 'member')).toBeVisible()
  await expect(page.locator('main')).toContainText('实际开场 2027-04-10 09:30')
  await noOverflow(page)
})
test('组织配置器编辑资质岗位、分离模板与任职、重导审批方案并生成可运行演示', async ({ page }) => {
  await page.goto('/configurator.html')
  await click(page, 'operations')
  await click(page, 'new-post')
  const control = (key) => page.locator('[data-path="' + key + '"]')
  await control('team.operations.positions.3.name').fill('课程督导')
  await control('team.operations.positions.3.termDays').fill('60')
  await page.locator('[data-list="requires"][value="trained"]').check()
  await page.locator('[data-list="permissions"][value="review"]').check()
  await control('team.operations.positions.3.route').selectOption('claim')
  await expect(page.locator('#validation')).toContainText('不能自助认领')
  await control('team.operations.positions.3.route').selectOption('review')
  await expect(page.locator('#validation')).toContainText('配置有效')
  await expect(page.locator('.policy-summary')).toContainText('课程督导')
  await page.evaluate(() => window.scrollTo(0, 0))
  await capture(page, 'operations')
  await click(page, 'templates')
  await control('templates.0.publication.mode').selectOption('admin_exempt')
  await control('templates.0.publication.reviewer').selectOption('duty_1')
  await expect(page.locator('.simulation')).toContainText('待领队确认')
  await click(page, 'operations')
  const hints = JSON.parse(await saved(page, 'export-hints'))
  expect(hints.templates[0]).toEqual({ id: 'family_tour', version: 1, mode: 'admin_exempt' })
  expect(JSON.stringify(hints)).not.toContain('课程督导')
  const policy = JSON.parse(await saved(page, 'export-policy'))
  expect(policy.positions[3]).toMatchObject({ name: '课程督导', requires: ['trained'], termDays: 60 })
  expect(policy.templates[0].reviewer).toBe('duty_1')
  await click(page, 'reset')
  await click(page, 'confirm-action')
  await click(page, 'load-policy')
  await page.locator('[name="source"]').fill(JSON.stringify({ ...policy, members: ['private'] }))
  await submit(page)
  await expect(page.locator('dialog .error')).toContainText('不支持的字段')
  await page.locator('[name="source"]').fill(JSON.stringify(policy))
  await submit(page)
  await expect(page.locator('dialog')).toContainText('核对审批和任职变更')
  await expect(page.locator('.policy-summary')).not.toContainText('其他课程督导复核')
  await click(page, 'confirm-action')
  await expect(page.locator('.policy-summary')).toContainText('其他课程督导复核')
  const demo = await saved(page, 'demo')
  await page.route('**/configured.html', (route) =>
    route.fulfill({ body: demo, contentType: 'text/html; charset=utf-8' }),
  )
  await page.goto('/configured.html')
  await role(page, 'owner')
  await click(page, 'create')
  await expect(page.locator('dialog')).toContainText('其他「课程督导」复核')
  await page.locator('dialog [name="title"]').fill('试讲')
  await page.locator('dialog [name="location"]').fill('多功能厅')
  await submit(page)
  await role(page, 'admin')
  await click(page, 'acceptEvent')
  await expect(page.locator('.detail')).toContainText('试讲')
})
