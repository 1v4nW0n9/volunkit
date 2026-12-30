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
