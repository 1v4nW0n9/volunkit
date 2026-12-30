const { test, expect } = require('@playwright/test')
const path = require('node:path')
const fs = require('node:fs')
const os = require('node:os')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { create, change } = require('../../core/work/project')
const { defaults } = require('../../core/work/plan')
const { restore } = require('../../core/work/portable')
const { inspect } = require('../../core/work/inspect')
const { NOW } = require('../fixture')

async function service() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-qa-'))
  const reservation = net.createServer()
  reservation.listen(0, '127.0.0.1')
  await once(reservation, 'listening')
  const port = reservation.address().port
  const stop = once(reservation, 'close')
  reservation.close()
  await stop
  const proc = spawn(process.execPath, [path.join(process.env.VOLUNKIT_UI_BUILD, 'web/server.cjs')], {
    cwd: root,
    env: { PORT: String(port), VOLUNKIT_HOME: root },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const failed = once(proc, 'exit').then(([code]) => {
    if (code !== null) throw new Error('test server did not start')
  })
  await Promise.race([once(proc.stdout, 'data'), failed])
  const key = fs.readFileSync(path.join(root, 'admin.txt'), 'utf8').trim()
  return {
    key,
    url: 'http://127.0.0.1:' + port,
    async close() {
      const wait = once(proc, 'close')
      proc.kill()
      await wait
      fs.rmSync(root, { recursive: true })
    },
  }
}
const btn = (page, key) => page.locator(`[data-action="${key}"]:visible`).first()
const click = (page, key) => btn(page, key).click({ timeout: 3500 })
const submit = (p) => p.locator('dialog [type=submit]').click({ timeout: 2600 })
const field = (p, k) => p.locator(`dialog [name="${k}"]`)
async function invite(page, role, actor, area) {
  await click(page, 'links')
  await field(page, 'role').selectOption(role)
  await field(page, 'actor').fill(actor)
  if (area) await field(page, 'area').selectOption(area)
  await submit(page)
  const url = await page.getByLabel('临时协作链接').inputValue({ timeout: 3000 })
  await click(page, 'dismiss')
  return url
}
test('packaged web server serves isolated admin, guest and worker sessions and exports an offline-readable project', async ({
  browser,
  page: p,
}) => {
  const team = await service()
  const guest = await browser.newPage({ viewport: { width: 375, height: 820 } })
  const worker = await browser.newPage({ viewport: { width: 375, height: 820 } })
  const errors = []
  for (const page of [p, guest, worker]) page.on('pageerror', (e) => errors.push(e.message))
  try {
    await p.goto(team.url)
    await p.locator('[name=key]').fill(team.key)
    await p.locator('#login button').click()
    await expect(p.locator('main h1')).toContainText('启用团队协作')
    const ctx = { actor: '值班甲', now: NOW }
    let project = create(
      {
        id: 'trial_project',
        title: '志愿团队',
        name: '周一',
        color: '#116654',
        team: '独立小队',
        teamKey: 'vk',
        plan: defaults('family'),
      },
      ctx,
    )
    project = change(
      project,
      {
        type: 'add',
        source: 'paper',
        kind: 'demands',
        batchId: 1,
        values: { code: 'F1', area: '一组', reference: '原家庭', adults: '1', children: '1' },
      },
      ctx,
    )
    await click(p, 'open')
    await field(p, 'project').setInputFiles({
      name: 'project.json',
      mimeType: 'application/json',
      buffer: Buffer.from(JSON.stringify(project)),
    })
    await submit(p)
    await submit(p)
    await expect(p.locator('.metrics')).toContainText('2 人')
    const intake = await invite(p, 'intake', '公开登记')
    await guest.goto(intake)
    await expect(guest.locator('#submit')).toBeVisible()
    expect(guest.url()).toBe(team.url + '/')
    for (const [k, v] of Object.entries({
      reference: '新家庭',
      adults: '1',
      children: '2',
      area: '二组',
    }))
      await guest.locator(`[name="${k}"]`).fill(v)
    await guest.locator('#submit [type=checkbox]').check()
    await expect(guest.locator('#submit [name=reference]')).toHaveValue('新家庭')
    await guest.locator('#submit button').click()
    await expect(guest.locator('main')).toContainText('请保存本次编号')
    await expect(guest.locator('body')).not.toContainText('原家庭')
    await click(p, 'refresh')
    await expect(p.locator('.metrics')).toContainText('5 人')
    const job = await invite(p, 'worker', '引导甲', '二组')
    await worker.goto(job)
    await expect(btn(worker, 'claim')).toBeVisible()
    await expect(worker.locator('main')).not.toContainText('新家庭')
    await click(worker, 'claim')
    await expect(worker.locator('main')).toContainText('新家庭')
    await expect(worker.locator('body')).not.toContainText('原家庭')
    await click(worker, 'progress')
    await field(worker, 'stage').selectOption('done')
    await submit(worker)
    await expect(worker.locator('main')).toContainText('已确认')
    await click(p, 'refresh')
    await expect(p.locator('.metrics')).toContainText('1 / 2')
    await click(p, 'save')
    const pending = p.waitForEvent('download')
    await submit(p)
    const saved = restore(JSON.parse(fs.readFileSync(await (await pending).path(), 'utf8')))
    expect(saved.id).toBe(project.id)
    expect(inspect(saved.batches[0]).done).toBe(1)
    await click(p, 'links')
    await click(p, 'revoke')
    await submit(p)
    await click(worker, 'refresh')
    await expect(worker.locator('#login')).toBeVisible()
    expect(errors).toEqual([])
  } finally {
    await guest.close()
    await worker.close()
    await team.close()
  }
})
function jointProject() {
  const ctx = { actor: '原项目岗', now: NOW }
  let p = create(
    {
      id: 'collaboration_demo',
      title: '河谷巡护',
      name: '周二巡查',
      team: '栖居社',
      teamKey: 'vk',
      color: '#115544',
      plan: defaults('individual'),
    },
    ctx,
  )
  for (const [code, area] of [
    ['甲', '东线'],
    ['乙', '东线'],
    ['丙', '西线'],
  ]) {
    p = change(
      p,
      {
        type: 'add',
        batchId: 1,
        kind: 'demands',
        source: 'paper',
        values: { code, reference: '巡护点' + code, area },
      },
      ctx,
    )
  }
  return p
}
async function shot(page, name) {
  if (process.env.VOLUNKIT_SHOTS_DIR)
    await page.screenshot({
      path: path.join(process.env.VOLUNKIT_SHOTS_DIR, name + '.png'),
      animations: 'disabled',
      fullPage: true,
    })
}
async function signIn(p, team, key = team.key) {
  await p.goto(team.url)
  await p.locator('[name=key]').fill(key)
  await p.locator('#login button').click()
  await expect(p.locator('#login')).toBeHidden()
}
async function openFile(p, file, button = 'open', confirm = true) {
  await click(p, button)
  await field(p, 'project').setInputFiles({
    name: 'project.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(file)),
  })
  await submit(p)
  if (!confirm) return
  if (file.sha256) await field(p, 'verified').check()
  await submit(p)
  await expect(p.locator('dialog')).toBeHidden()
}
async function takeDownload(p) {
  const wait = p.waitForEvent('download', { timeout: 5000 })
  await submit(p)
  return JSON.parse(fs.readFileSync(await (await wait).path(), 'utf8'))
}
async function move(p, to) {
  await click(p, 'transfer')
  await field(p, 'to').selectOption(to)
  await field(p, 'ready').check()
  const file = await takeDownload(p)
  await expect(p.locator('dialog')).toContainText(file.sha256)
  await click(p, 'dismiss')
  await expect(p.locator('main h1')).toContainText('暂停写入')
  return file
}
test('personal invitation, dual sign-in, background updates, safe forms and permission withdrawal on both devices', async ({
  browser,
  page: p,
}) => {
  test.setTimeout(50000)
  const team = await service()
  const phone = await browser.newPage({ viewport: { width: 375, height: 820 } })
  const laptop = await browser.newPage()
  const errors = []
  for (const page of [p, phone, laptop]) page.on('pageerror', (e) => errors.push(e.message))
  try {
    await signIn(p, team)
    await openFile(p, jointProject())
    await click(p, 'links')
    await field(p, 'area').selectOption('东线')
    await field(p, 'actor').fill('巡护员甲')
    await field(p, 'method').selectOption('member')
    await shot(p, 'invite')
    await submit(p)
    const invitation = await p.getByLabel('一次性邀请', { exact: true }).inputValue()
    expect(invitation).toContain('#join=')
    await click(p, 'dismiss')
    await phone.goto(invitation)
    await expect(phone.locator('main')).toContainText('巡护员甲')
    expect(phone.url()).toBe(team.url + '/')
    await expect(phone.locator('body')).not.toContainText('巡护点甲')
    await click(phone, 'activate')
    const key = await phone.getByLabel('个人登录码', { exact: true }).inputValue()
    await click(phone, 'dismiss')
    await laptop.goto(invitation)
    await expect(laptop.locator('#login')).toBeVisible()
    await signIn(laptop, team, key)
    await click(phone, 'claim')
    await expect(laptop.locator('main')).toContainText('巡护点', { timeout: 9500 })
    await expect(laptop.locator('main')).not.toContainText('巡护点丙')
    await click(phone, 'progress')
    await field(phone, 'note').fill('填写中，请保留')
    await click(laptop, 'claim')
    await expect(phone.locator('[data-sync]')).toContainText('保留当前输入', { timeout: 9500 })
    await expect(field(phone, 'note')).toHaveValue('填写中，请保留')
    await field(phone, 'stage').selectOption('done')
    await submit(phone)
    await expect(phone.locator('main')).toContainText('已确认')
    await shot(phone, 'member-phone')
    await expect(p.locator('.metrics')).toContainText('1 / 3', { timeout: 9500 })
    await click(p, 'links')
    await expect(p.locator('dialog')).toContainText('2 个会话')
    await click(p, 'revise')
    await field(p, 'role').selectOption('observer')
    await submit(p)
    await expect(phone.locator('#login')).toBeVisible({ timeout: 9500 })
    await expect(laptop.locator('#login')).toBeVisible({ timeout: 9500 })
    await signIn(phone, team, key)
    await expect(phone.locator('main')).toContainText('完成 1 / 3')
    await expect(phone.locator('body')).not.toContainText('巡护点')
    await shot(phone, 'observer-phone')
    await click(p, 'security')
    await expect(p.locator('dialog')).toContainText('调整权限')
    await expect(p.locator('dialog')).not.toContainText(key)
    expect(errors).toEqual([])
  } finally {
    await phone.close()
    await laptop.close()
    await team.close()
  }
})
test('packaged web → browser offline → same web preserves the chain through save and reopen, detects damage and rolls back', async ({
  browser,
  page: p,
}) => {
  test.setTimeout(45000)
  const team = await service()
  const local = await browser.newPage({ viewport: { width: 375, height: 820 } })
  const errors = []
  for (const page of [p, local]) page.on('pageerror', (e) => errors.push(e.message))
  const url = 'http://127.0.0.1:4173/VolunKit.html'
  await local.route('**/*', (route) => {
    if (route.request().url() === url)
      return route.fulfill({
        path: path.join(process.env.VOLUNKIT_UI_BUILD, 'VolunKit.html'),
        contentType: 'text/html; charset=utf-8',
      })
    errors.push('offline network request')
    return route.abort()
  })
  try {
    await signIn(p, team)
    const original = jointProject()
    await openFile(p, original)
    const worker = await invite(p, 'worker', '早班', '东线')
    const packet = await move(p, 'offline')
    await shot(p, 'paused')
    expect(packet.history).toHaveLength(1)
    expect(JSON.stringify(packet)).not.toContain(worker.split('=')[1])
    await local.goto(url)
    const damaged = structuredClone(packet)
    damaged.project.title = '发生变化'
    await openFile(local, damaged, 'open', false)
    await expect(local.locator('dialog .error')).toContainText('文件校验失败')
    await click(local, 'dismiss')
    await openFile(local, packet)
    await local.locator('[name=nav]').selectOption('tasks')
    await click(local, 'progress')
    await field(local, 'stage').selectOption('done')
    await submit(local)
    await click(local, 'save')
    const backup = await takeDownload(local)
    await local.reload()
    await openFile(local, backup)
    const returned = await move(local, 'web')
    expect(returned.history.map((h) => h.from)).toEqual(['web', 'offline', 'offline'])
    expect(returned.project.id).toBe(original.id)
    await shot(local, 'transfer-phone')
    expect(await local.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    await openFile(p, returned, 'returnFile', false)
    await expect(p.locator('dialog')).toContainText('0 → 1')
    await shot(p, 'compare')
    await field(p, 'verified').check()
    await submit(p)
    await expect(p.locator('.metrics')).toContainText('1 / 3')
    await click(p, 'undoTransfer')
    await field(p, 'ready').check()
    await submit(p)
    await expect(p.locator('main h1')).toContainText('暂停写入')
    await openFile(p, returned, 'returnFile')
    await click(p, 'links')
    await expect(p.locator('dialog')).toContainText('当前没有有效的协作入口')
    expect(errors).toEqual([])
  } finally {
    await local.close()
    await team.close()
  }
})
test('a change of shift surfaces unfinished work and hands it to a live member without disclosing other groups', async ({
  browser,
  page: p,
}) => {
  const team = await service()
  const early = await browser.newPage()
  const late = await browser.newPage({ viewport: { width: 375, height: 820 } })
  try {
    await signIn(p, team)
    await openFile(p, jointProject())
    const lateURL = await invite(p, 'worker', '晚班', '东线')
    await early.goto(await invite(p, 'worker', '早班', '东线'))
    await click(early, 'claim')
    await click(early, 'progress')
    await field(early, 'stage').selectOption('issue')
    await field(early, 'note').fill('路口待核对')
    await submit(early)
    await expect(early.locator('main')).toContainText('路口待核对')
    await click(p, 'refresh')
    await p.locator('[data-action=go][data-value=team]').click()
    await p.getByRole('row').filter({ hasText: '早班' }).locator('[data-action=revoke]').click()
    await submit(p)
    await expect(p.locator('.warning')).toContainText('1 条未完成任务')
    await shot(p, 'handover')
    await p.getByRole('row').filter({ hasText: '早班' }).locator('[data-action=handover]').click()
    await field(p, 'owner').selectOption('晚班')
    await submit(p)
    await expect(p.locator('.warning')).toBeHidden()
    await late.goto(lateURL)
    await expect(late.locator('main')).toContainText('路口待核对')
    await expect(late.locator('body')).not.toContainText('巡护点丙')
    await expect(early.locator('#login')).toBeVisible({ timeout: 9500 })
  } finally {
    await early.close()
    await late.close()
    await team.close()
  }
})
test('lost registration receipts reuse the same request on automatic and manual retries', async ({
  browser,
  page: p,
}) => {
  const team = await service()
  const guest = await browser.newPage()
  const ids = []
  const results = []
  try {
    await signIn(p, team)
    const project = jointProject()
    await openFile(p, project)
    const link = await invite(p, 'intake', '自主填报')
    await guest.route('**/api', async (route) => {
      const body = route.request().postDataJSON()
      if (body.op !== 'apply') return route.continue()
      ids.push(body.requestId)
      if (ids.length > 2) return route.continue()
      const response = await route.fetch()
      results.push((await response.json()).result)
      await response.dispose()
      return route.abort('failed')
    })
    await guest.goto(link)
    const form = guest.locator('#submit')
    await form.locator('[name=reference]').fill('新巡护点')
    await form.locator('[name=area]').fill('东线')
    await form.locator('[type=checkbox]').check()
    await form.locator('button').click()
    await expect(guest.locator('#notice')).toContainText('未收到回执')
    expect(results[1]).toEqual({ ...results[0], replayed: true })
    await form.locator('button').click()
    await expect(guest.locator('main')).toContainText(results[0].code)
    expect(ids).toEqual([ids[0], ids[0], ids[0]])
    await click(p, 'refresh')
    await click(p, 'save')
    const after = await takeDownload(p)
    expect(after.revision).toBe(project.revision + 1)
    expect(after.batches[0].demands.filter((r) => r.values.reference === '新巡护点')).toHaveLength(1)
  } finally {
    await guest.close()
    await team.close()
  }
})
test('logout ignores a delayed successful response from the previous identity', async ({
  browser,
  page: p,
}) => {
  const team = await service()
  const worker = await browser.newPage()
  let release
  const pause = new Promise((resolve) => {
    release = resolve
  })
  try {
    await signIn(p, team)
    await openFile(p, jointProject())
    await worker.goto(await invite(p, 'worker', '早班', '东线'))
    await click(worker, 'claim')
    await expect(worker.locator('main')).toContainText('巡护点甲')
    let captured
    const ready = new Promise((resolve) => {
      captured = resolve
    })
    await worker.route('**/api', async (route) => {
      if (route.request().postDataJSON().op !== 'view') return route.continue()
      const response = await route.fetch()
      captured()
      await pause
      await route.fulfill({ response })
    })
    await click(worker, 'refresh')
    await ready
    await click(worker, 'logout')
    await expect(worker.locator('#login')).toBeVisible()
    release()
    await expect(worker.locator('#notice')).toContainText('已忽略旧请求')
    await expect(worker.locator('#login')).toBeVisible()
    await expect(worker.locator('body')).not.toContainText('巡护点甲')
  } finally {
    release()
    await worker.close()
    await team.close()
  }
})
test('two invited people on batch 2 can check in and review minutes without the other batch or each other’s privileges', async ({
  browser,
  page: p,
}) => {
  const team = await service()
  const planner = await browser.newPage({ viewport: { width: 390, height: 840 } })
  const reviewer = await browser.newPage({ viewport: { width: 375, height: 810 } })
  const errors = []
  for (const page of [p, planner, reviewer]) page.on('pageerror', (e) => errors.push(e.message))
  const join = async (page, role, actor) => {
    await click(p, 'links')
    await field(p, 'role').selectOption(role)
    await expect(field(p, 'method')).toHaveValue('member')
    await field(p, 'actor').fill(actor)
    await submit(p)
    const link = await p.getByLabel('一次性邀请', { exact: true }).inputValue()
    await click(p, 'dismiss')
    await page.goto(link)
    await expect(page.locator('main')).toContainText('批次 2')
    await click(page, 'activate')
    await expect(page.getByLabel('个人登录码', { exact: true })).toBeVisible()
    await click(page, 'dismiss')
    await expect(page.locator('body')).toContainText('自然课堂')
    await expect(page.locator('body')).not.toContainText('周二巡查')
    await expect(btn(page, 'save')).toHaveCount(0)
    await expect(page.locator('select[name=batch]')).toHaveCount(0)
  }
  try {
    let project = jointProject()
    const ctx = { now: NOW, actor: '原项目岗' }
    for (const entry of [
      { type: 'batch', name: '自然课堂', plan: defaults('family') },
      {
        type: 'add',
        kind: 'volunteers',
        source: 'paper',
        values: { code: 'M002', name: '河谷队员', skills: '基础培训' },
      },
      {
        type: 'addShift',
        shift: {
          role: '讲解',
          area: '河谷',
          requires: '基础培训',
          start: require('../../core/validate').localTime(Date.now() - 60000),
          minutes: 120,
          minimum: 1,
          maximum: 1,
        },
      },
    ])
      project = change(project, { batchId: 2, ...entry }, ctx)
    await signIn(p, team)
    await openFile(p, project)
    await p.locator('[name=batch]').selectOption('2')
    await join(planner, 'planner', '现场老师')
    await join(reviewer, 'reviewer', '核定岗')
    await expect(reviewer.locator('body')).not.toContainText('河谷队员')
    await click(planner, 'staff')
    await submit(planner)
    await click(planner, 'checkin')
    await submit(planner)
    await expect(planner.locator('main')).toContainText('已签到')
    await expect(btn(planner, 'approve')).toHaveCount(0)
    await click(reviewer, 'refresh')
    await expect(reviewer.locator('body')).not.toContainText('基础培训')
    await click(reviewer, 'review')
    await field(reviewer, 'minutes').fill('105')
    await submit(reviewer)
    await expect(reviewer.locator('main')).toContainText('105 分钟')
    await click(planner, 'refresh')
    await expect(planner.locator('main')).not.toContainText('105 分钟')
    await click(p, 'refresh')
    await click(p, 'save')
    const report = restore(await takeDownload(p))
    expect(report.batches[0]).toEqual(project.batches[0])
    expect(report.batches[1].shifts[0].slots[0]).toMatchObject({ minutes: 105, by: '核定岗' })
    expect(report.audit.slice(-2).map((row) => row.by)).toEqual(['现场老师', '核定岗'])
    expect(errors).toEqual([])
  } finally {
    await planner.close()
    await reviewer.close()
    await team.close()
  }
})
test('administrator confirms displacement and cleanup and issues desk access only to personal members', async ({
  page: p,
}) => {
  const team = await service()
  try {
    await p.setViewportSize({ width: 390, height: 844 })
    await signIn(p, team)
    const ctx = { actor: '原项目岗', now: NOW }
    let project = jointProject()
    project.batches[0].plan.limit = 3
    project = change(
      project,
      { type: 'exclude', batchId: 1, id: 1, kind: 'demands', reason: '待查' },
      ctx,
    )
    project = change(
      project,
      {
        type: 'submit',
        batchId: 1,
        kind: 'demands',
        values: { reference: '测试补录', code: 'entry-id', area: '东线' },
      },
      ctx,
    )
    await openFile(p, project)
    await click(p, 'links')
    await field(p, 'role').selectOption('intake')
    await expect(field(p, 'intakeLimit')).toHaveValue('500')
    await field(p, 'role').selectOption('desk')
    await expect(field(p, 'method')).toHaveValue('member')
    await expect(field(p, 'method')).toBeDisabled()
    await p.keyboard.press('Escape')
    await p.locator('[data-action="go"][data-value="demands"]:visible').first().click()
    await click(p, 'restore')
    await expect(p.locator('dialog')).toContainText('1 条已登记')
    await submit(p)
    await expect(p.locator('dialog')).toBeHidden()
    await click(p, 'purge')
    await expect(p.locator('dialog')).toContainText('无法恢复')
    await p.keyboard.press('Escape')
    await expect(p.locator('main')).toContainText('测试补录')
    await click(p, 'purge')
    await submit(p)
    await expect(p.locator('main')).not.toContainText('测试补录')
    await click(p, 'save')
    const after = restore(await takeDownload(p))
    expect(after.batches[0].cleared).toEqual([{ id: 4, version: after.revision }])
  } finally {
    await team.close()
  }
})
test('offline save offers a plain restorable backup when the last handoff has been used', async ({
  page,
}) => {
  const transfer = require('../../core/work/transfer')
  const { createHash } = require('node:crypto')
  const p = jointProject()
  const hops = Array.from({ length: transfer.MAX_HOPS }, (_, i) => ({
    from: i === 0 ? 'web' : 'offline',
    to: 'offline',
    id: 'offline_history_' + i,
    at: NOW + i,
    revision: p.revision,
  }))
  const last = hops.pop()
  const file = transfer.seal(transfer.outgoing(p, hops, last), (s) =>
    createHash('sha256').update(s).digest('hex'),
  )
  const url = 'http://127.0.0.1:4173/VolunKit.html'
  await page.route(url, (r) =>
    r.fulfill({
      path: path.join(process.env.VOLUNKIT_UI_BUILD, 'VolunKit.html'),
      contentType: 'text/html; charset=utf-8',
    }),
  )
  await page.goto(url)
  await openFile(page, file)
  await click(page, 'save')
  await expect(page.locator('dialog')).toContainText('无法接回已暂停的来源端')
  const saved = await takeDownload(page)
  expect(saved).toEqual(p)
  await page.reload()
  await openFile(page, saved)
})
test('two senders and a receiver each use their own links for partial handoff', async ({
  page: p,
  browser,
}) => {
  const team = await service()
  const devices = []
  try {
    await signIn(p, team)
    const ctx = { actor: '筹备', now: Date.now() }
    const project = create(
      {
        id: 'supply_web',
        name: '物资',
        teamKey: 'supply',
        team: '互助队',
        title: '区域支持',
        color: '#116654',
        plan: defaults('resources'),
      },
      ctx,
    )
    const initial = change(
      project,
      {
        type: 'add',
        batchId: 1,
        kind: 'demands',
        source: 'desk',
        values: {
          code: 'R01',
          reference: '受益方代号甲',
          resource: '饮用水',
          quantity: '100',
          area: '东线',
        },
      },
      ctx,
    )
    await openFile(p, initial)
    const links = []
    for (const actor of ['发出甲', '发出乙', '接收岗'])
      links.push(await invite(p, 'worker', actor, '东线'))
    const move = async (index, action, amount, to) => {
      const device = await browser.newPage({ viewport: { width: 375, height: 800 } })
      devices.push(device)
      await device.goto(links[index])
      await expect(device.locator('main')).not.toContainText('受益方代号甲')
      await click(device, 'split')
      await field(device, 'action').selectOption(action)
      if (to) await field(device, 'to').fill(to)
      await field(device, 'quantity').fill(String(amount))
      await submit(device)
      await expect(device.locator('dialog')).toBeHidden()
      return device
    }
    const first = await move(0, 'pledge', 60)
    await move(1, 'pledge', 40)
    await click(first, 'refresh')
    await click(first, 'split')
    await field(first, 'action').selectOption('ship')
    await field(first, 'to').fill('接收岗')
    await field(first, 'quantity').fill('40')
    await submit(first)
    await expect(first.locator('main')).toContainText('在途 40')
    const receiver = await move(2, 'receive', 35)
    await expect(receiver.locator('main')).toContainText('在途 5 · 已收 35')
    await expect(receiver.locator('main')).not.toContainText('受益方代号甲')
    await click(p, 'refresh')
    await click(p, 'save')
    const file = restore(await takeDownload(p))
    expect(inspect(file.batches[0]).ready[0].split.unreceived).toBe(65)
  } finally {
    for (const d of devices) await d.close()
    await team.close()
  }
})
