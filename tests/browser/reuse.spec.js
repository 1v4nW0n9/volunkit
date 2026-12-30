const { test, expect } = require('@playwright/test')
const path = require('node:path')
const axe = require('axe-core')
const { buildReview } = require('../../labs/reuse/build')
const html = buildReview()

async function visit(page) {
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/*', (route) => {
    if (route.request().url() === 'http://127.0.0.1:4173/reuse.html')
      return route.fulfill({ contentType: 'text/html', body: html })
    errors.push(route.request().url().slice(0, 100))
    return route.abort()
  })
  await page.goto('/reuse.html')
  await expect(page.locator('.role')).toHaveCount(4)
  return errors
}

async function shot(page, name) {
  if (process.env.VOLUNKIT_SHOTS_DIR)
    await page.screenshot({
      path: path.join(process.env.VOLUNKIT_SHOTS_DIR, 'reuse-' + name + '.png'),
      fullPage: true,
    })
}

test('staffing trial follows consent, approval, one booking, pause and recovery', async ({ page }) => {
  const errors = await visit(page)
  const next = page.locator('#advance')
  const result = page.locator('#result')
  const tally = page.locator('#bookings')
  async function step(label) {
    await expect(next).toContainText(label)
    await next.press('Enter')
  }
  await expect(result).toContainText('还缺 1 人')
  await expect(page.locator('#headcount')).toContainText('已确认 5 人')
  await shot(page, 'trial')
  await step('林溪同意转岗')
  await expect(page.locator('.gap')).toHaveCount(2)
  await expect(page.locator('.pending')).toContainText('林溪')
  await step('安禾报名')
  await step('领队通过林溪')
  await step('领队确认')
  await step('转发人启用')
  await step('预约一大两小')
  await expect(tally).toContainText('1 户 · 3 人')
  await step('林溪退出')
  await expect(result).toContainText('暂停新预约')
  await expect(tally).toContainText('原预约已保留')
  await step('沈青同意补位')
  await step('领队通过沈青')
  await step('领队确认')
  await step('转发人启用')
  await expect(result).toContainText('原邀请恢复可用')
  await expect(tally).toContainText('1 户 · 3 人')
  await step('重新体验')
  await expect(tally).toContainText('0 户')
  expect(errors).toEqual([])
})

test('adjusting minimums, consent and validity recomputes gaps without auto-assigning', async ({
  page,
}) => {
  const errors = await visit(page)
  const result = page.locator('#result')
  for (const [key, reason] of [
    ['willing', '没有同意'],
    ['valid', '前一分钟'],
    ['standby', '无法补位'],
  ]) {
    const checkbox = page.locator('[name=' + key + ']')
    await checkbox.uncheck()
    await expect(result).toContainText(reason)
    await checkbox.check()
  }
  await page.locator('[data-min="4"]').click()
  await page.locator('#advance').click()
  await expect(result).toContainText('仍需另找')
  await page.locator('[data-min="2"]').click()
  await page.locator('[name=photographer]').uncheck()
  await expect(page.locator('#headcount')).toContainText('已确认 4 人')
  await page.locator('#advance').click()
  await page.locator('#advance').click()
  await expect(result).toContainText('必需岗位均已达标')
  expect(errors).toEqual([])
})

test('review stays offline with accessible controls, filters and pinned GitHub references', async ({
  page,
}) => {
  const errors = await visit(page)
  await page.evaluate(axe.source)
  for (const section of ['trial', 'review']) {
    await page.locator('[data-section=' + section + ']').click()
    for (const width of [320, 375, 430, 768, 960, 1024, 1440]) {
      await page.setViewportSize({ width, height: 920 })
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      )
      expect(overflow).toBeLessThanOrEqual(1)
      if (width === 375 || (section === 'review' && width === 1440))
        await shot(page, section + '-' + width)
    }
    const violations = await page.evaluate(async () => {
      const result = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return result.violations.map((v) => [
        v.id,
        v.nodes.slice(0, 3).map((n) => n.target + ' ' + n.failureSummary),
      ])
    })
    expect.soft(violations).toEqual([])
  }
  const refs = await page.locator('#catalog a').evaluateAll((nodes) => nodes.map((a) => a.href))
  expect(refs.length).toBeGreaterThan(45)
  for (const href of refs)
    expect(href).toMatch(/^https:\/\/github\.com\/[\w-]+\/[\w-]+\/(tree|blob)\/[a-f0-9]{40}(\/|$)/)
  for (const [filter, count] of [
    ['business', 6],
    ['library', 6],
    ['hold', 3],
    ['all', 12],
  ]) {
    await page.locator('[data-filter=' + filter + ']').click()
    await expect(page.locator('#catalog article')).toHaveCount(count)
  }
  expect(errors).toEqual([])
})
