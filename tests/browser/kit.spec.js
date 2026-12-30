const fs = require('node:fs')
const path = require('node:path')
const { test, expect } = require('@playwright/test')
const axe = require('axe-core')
const { unzipSync } = require('fflate')
const { writeExcel } = require('../../io/excel')
const { restore } = require('../../core/work/portable')
const { inspect } = require('../../core/work/inspect')
const file = (name) => path.join(process.env.VOLUNKIT_UI_BUILD, name)
const action = (p, key, val) =>
  p.locator(`[data-action="${key}"]${val === undefined ? '' : '[data-value="' + val + '"]'}`)
const click = (p, key, val) =>
  action(p, key, val).filter({ visible: true }).first().click({ timeout: 3600 })
const submit = (p) => p.locator('dialog [type=submit]').click({ timeout: 2500 })
const field = (p, key) => p.locator(`dialog [name="${key}"]`)
const evidence = async (p, name) => {
  if (process.env.VOLUNKIT_SHOTS_DIR)
    await p.screenshot({
      path: path.join(process.env.VOLUNKIT_SHOTS_DIR, name + '.png'),
      animations: 'disabled',
      fullPage: true,
    })
}
async function accessible(p) {
  const issues = await p.evaluate(async (source) => {
    const axe = Function('window', source + ';return window.axe;')(window)
    const result = await axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    })
    return result.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => n.target)])
  }, axe.source)
  expect(issues).toEqual([])
}
async function fits(p) {
  expect(
    await p.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1)
  expect(
    await p.locator('dialog').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1)
}
async function downloaded(p, act) {
  const d = p.waitForEvent('download', { timeout: 5000 })
  await act()
  const file = await d
  return fs.readFileSync(await file.path())
}
const errors = new WeakMap()
test.beforeEach(async ({ page }) => {
  const failures = []
  errors.set(page, failures)
  page.on('pageerror', (e) => failures.push(e.message.slice(0, 130)))
  page.on('console', (e) => {
    if (e.type() === 'error') failures.push(e.text().slice(0, 160))
  })
  await page.route('**/*', (route) => {
    if (route.request().url() === 'http://127.0.0.1:4173/VolunKit.html')
      return route.fulfill({ path: file('VolunKit.html'), contentType: 'text/html; charset=utf-8' })
    failures.push('unexpected network request')
    return route.abort()
  })
  await page.goto('/VolunKit.html')
  await expect(page.locator('main h1')).toBeVisible({ timeout: 2000 })
})
test.afterEach(async ({ page }) => expect(errors.get(page)).toEqual([]))
test('four modes, five scenarios and responsive workspaces operate without a network or local storage', async ({
  page: p,
}) => {
  await expect(p.locator('.modes button')).toHaveCount(4)
  await expect(p.locator('.scenes button')).toHaveCount(5)
  await accessible(p)
  for (const width of [1440, 1024, 768, 390, 320]) {
    await p.setViewportSize({ width, height: 900 })
    await evidence(p, 'start-' + width)
    await fits(p)
    await click(p, 'try', 'family')
    await expect(p.locator('.metrics')).toContainText('儿童 6 人')
    await expect(p.locator('body')).not.toContainText('楼栋')
    await evidence(p, 'family-' + width)
    await fits(p)
    if (width === 1440) await accessible(p)
    await click(p, 'home')
    await click(p, 'mode', 'local')
    await fits(p)
    await click(p, 'new', 'shifts')
    await fits(p)
    await click(p, 'dismiss')
    await click(p, 'mode', 'try')
  }
  expect(await p.evaluate(() => [localStorage.length, sessionStorage.length])).toEqual([0, 0])
})
test('community is just a template, quarantine and review do not lose other tasks', async ({
  page: p,
}) => {
  await click(p, 'try', 'community')
  await evidence(p, 'community')
  await expect(p.locator('.metrics')).toContainText('8 条')
  await expect(p.locator('.metrics')).toContainText('11 份')
  await click(p, 'go', 'issues')
  await expect(p.locator('main table tbody tr')).toHaveCount(4)
  await click(p, 'edit', '9')
  await field(p, 'area').fill('商务楼')
  await submit(p)
  await expect(p.locator('main table tbody tr')).toHaveCount(3)
  await click(p, 'exclude', '10')
  await field(p, 'reason').fill('已核对重复')
  await submit(p)
  await expect(p.locator('main table tbody tr')).toHaveCount(1)
  await click(p, 'go', 'tasks')
  await click(p, 'progress', '4')
  await field(p, 'stage').selectOption('done')
  await field(p, 'received').fill('1')
  await submit(p)
  await click(p, 'save')
  const raw = await downloaded(p, () => submit(p))
  const project = restore(JSON.parse(raw.toString()))
  const report = inspect(project.batches[0])
  expect([report.units, report.done, report.issues.length]).toEqual([13, 2, 1])
  await p.reload()
  await click(p, 'open')
  await field(p, 'project').setInputFiles({
    name: 'project.json',
    mimeType: 'application/json',
    buffer: raw,
  })
  await submit(p)
  await submit(p)
  await expect(p.locator('.metrics')).toContainText('13 份')
})

async function make(p, scene = 'family') {
  await click(p, 'mode', 'local')
  await click(p, 'new')
  await field(p, 'template').selectOption(scene)
  await field(p, 'team').fill('栖居社')
  await field(p, 'teamKey').fill('team-qa')
  await submit(p)
  await expect(p.locator('dialog')).not.toBeVisible()
}
async function paste(p, kind, text) {
  await click(p, 'import', kind)
  await field(p, 'paste').fill(text)
  await submit(p)
  await submit(p)
  await submit(p)
  await expect(p.locator('dialog')).not.toBeVisible()
}
test('real projects accept heterogeneous input, require authorization for phone intake, and keep batch snapshots', async ({
  page: p,
}) => {
  await make(p)
  await expect(p.locator('h1')).toContainText('周末亲子导赏')
  await expect(p.locator('body')).not.toContainText('虚构样例')
  await paste(
    p,
    'demands',
    '预约编号\t家庭代号\t成人数\t儿童数\t小组\t不应导入\n01\t白鹭\t1\t2\t甲\t忽略此列\n02\t青松\t1\t1\t乙\t忽略此列',
  )
  await click(p, 'phone')
  for (const [key, value] of Object.entries({
    code: '03',
    reference: '海风',
    adults: '1',
    children: '1',
  }))
    await field(p, key).fill(value)
  await submit(p)
  await expect(p.locator('dialog .error')).toContainText('授权')
  await field(p, 'confirmed').check()
  await submit(p)
  await click(p, 'go', 'overview')
  await expect(p.locator('.metrics')).toContainText('7 人')
  await click(p, 'settings')
  await field(p, 'limit').fill('5')
  await submit(p)
  await expect(p.locator('.metrics')).toContainText('5 人')
  await expect(p.locator('.metrics')).toContainText('1 条候补')
  await click(p, 'batch')
  await field(p, 'template').selectOption('community')
  await submit(p)
  await expect(p.locator('.metrics')).toContainText('0 份')
  await p.locator('select[name=batch]').selectOption('1')
  await expect(p.locator('.metrics')).toContainText('5 人')
  await click(p, 'save')
  const file = await downloaded(p, () => submit(p))
  expect(file.toString()).not.toContain('忽略此列')
  const proj = restore(JSON.parse(file))
  expect(proj.batches).toHaveLength(2)
  expect(proj.batches[0].plan.limit).toBe(5)
  expect(proj.batches[0].demands[2].source).toBe('phone')
  expect(proj.batches[1].plan.form).toBe('materials')
})
test('Excel round trip, credit only reviewed minutes and export an internal workbook', async ({
  page: p,
}) => {
  await make(p, 'patrol')
  await click(p, 'go', 'shifts')
  await paste(p, 'volunteers', '成员编号,成员代号,资质\n001,青山,急救\n002,小风,助理')
  await click(p, 'sheet', 'schedule')
  await click(p, 'shift')
  await field(p, 'requires').fill('急救')
  await field(p, 'start').fill(new Date(Date.now() + 8 * 3600000 - 60000).toISOString().slice(0, 16))
  await submit(p)
  await click(p, 'suggest')
  await expect(p.locator('dialog')).toContainText('青山')
  await expect(p.locator('dialog')).not.toContainText('小风')
  await submit(p)
  await click(p, 'checkin')
  await submit(p)
  await click(p, 'go', 'hours')
  await expect(p.locator('main')).toContainText('已核定 0 分钟')
  await click(p, 'go', 'shifts')
  await click(p, 'approve')
  await field(p, 'minutes').fill('105')
  await submit(p)
  await click(p, 'go', 'hours')
  await expect(p.locator('main')).toContainText('已核定 105 分钟')
  await click(p, 'import', 'hours')
  const sheet = writeExcel([
    {
      name: '旧记录',
      rows: [
        ['记录编号', '成员代号', '签到时间', '核定分钟', '核定人代号'],
        ['G1', '001', '2026-03-01 09:00', 15, '轮值甲'],
        ['G2', '002', '2026-03-02 09:00', '', ''],
      ],
    },
  ])
  await field(p, 'upload').setInputFiles({
    name: 'hours.xlsx',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from(sheet),
  })
  await submit(p)
  await submit(p)
  await expect(p.locator('dialog')).toContainText('1 条待核对')
  await submit(p)
  await click(p, 'sheet', 'summary')
  await expect(p.locator('main')).toContainText('已核定 120 分钟')
  await click(p, 'export')
  await field(p, 'kind').selectOption('all')
  const bytes = await downloaded(p, () => submit(p))
  const files = unzipSync(bytes)
  expect(Buffer.from(files['xl/workbook.xml']).toString()).toContain('工时汇总')
  expect(Buffer.from(files['xl/worksheets/sheet8.xml']).toString()).toContain('<v>120</v>')
})
test('the offline launcher prepares actual WeChat and web packages without business data', async ({
  page: p,
}) => {
  await make(p)
  await click(p, 'go', 'demands')
  await paste(p, 'demands', '预约编号,家庭代号,成人数,儿童数\nPRIVATE01,不应打包,1,1')
  await click(p, 'home')
  await click(p, 'mode', 'web')
  const web = unzipSync(await downloaded(p, () => click(p, 'package', 'web')))
  expect(Object.keys(web).sort()).toEqual(['LICENSE', 'README.txt', 'index.html', 'server.cjs'])
  expect(Buffer.from(web['index.html']).toString()).not.toContain('不应打包')
  await click(p, 'mode', 'wechat')
  await p.locator('[name=step-0]').check()
  await expect(p.locator('.install')).toContainText('1 / 6')
  await click(p, 'wechat')
  await field(p, 'appId').fill('wx0000000000000000')
  await field(p, 'envId').fill('isolated-test-cloud')
  const zip = await downloaded(p, () => submit(p))
  const files = unzipSync(zip)
  expect(Object.values(files).some((v) => Buffer.from(v).includes('不应打包'))).toBeFalsy()
  const src = Buffer.from(files['miniprogram/site.js']).toString().slice('module.exports = '.length)
  const site = JSON.parse(src)
  expect(site.config.team.key).toBe('team-qa')
  expect(site.demo).toBe(false)
  expect(site.envId).toBe('isolated-test-cloud')
  expect(files['miniprogram/pages/project/index.js']).toBeTruthy()
  expect(files['check.cjs']).toBeTruthy()
  if (process.env.VOLUNKIT_SHOTS_DIR)
    fs.writeFileSync(path.join(process.env.VOLUNKIT_SHOTS_DIR, 'wechat.zip'), zip)
})

test('printing respects group boundaries and filters and hides quarantined rows', async ({
  page: p,
}) => {
  await p.evaluate(() => {
    window.print = () => {}
  })
  await click(p, 'try', 'community')
  await click(p, 'go', 'tasks')
  await click(p, 'print')
  await expect(p.locator('#printing section')).toHaveCount(4)
  await expect(p.locator('#printing')).not.toContainText('商务楼7层')
  await expect(p.locator('#printing')).not.toContainText('亲属甲')
  const pdf = await p.pdf({ preferCSSPageSize: true })
  expect(pdf.toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(4)
  if (process.env.VOLUNKIT_SHOTS_DIR)
    fs.writeFileSync(path.join(process.env.VOLUNKIT_SHOTS_DIR, 'groups.pdf'), pdf)
  await p.locator('[name=area]').selectOption('2号楼')
  await click(p, 'print')
  await expect(p.locator('#printing section')).toHaveCount(1)
  await expect(p.locator('#printing')).not.toContainText('1号楼')
  await expect(p.locator('#printing')).toContainText('D04')
  await p.locator('[name=stage]').selectOption('issue')
  await click(p, 'print')
  await expect(p.locator('#printing tbody tr')).toHaveCount(1)
  await expect(p.locator('#printing')).not.toContainText('D03')
})

test('a configured trial becomes a reusable offline tool without copying records or roster', async ({
  page: p,
}) => {
  await click(p, 'try', 'family')
  await click(p, 'new')
  await expect(field(p, 'form')).toHaveValue('family')
  await expect(field(p, 'name')).toHaveValue('周末亲子导赏')
  const title = '河谷 $& </script><b>晴天</b>'
  await field(p, 'team').fill('小溪公益')
  await field(p, 'title').fill(title)
  await submit(p)
  await expect(p.locator('.metrics')).toContainText('0 人')
  await paste(p, 'demands', '预约编号\t家庭代号\t成人数\t儿童数\n01\t私密家庭甲\t1\t1')
  await click(p, 'settings')
  await field(p, 'limit').fill('27')
  await p.locator('dialog summary').filter({ hasText: '服务范围' }).click()
  await field(p, 'roster').fill('私密家庭甲\n私密家庭乙')
  await submit(p)
  await click(p, 'go', 'history')
  await click(p, 'starter')
  await field(p, 'safe').check()
  const file = await downloaded(p, () => submit(p))
  expect(file.includes('私密家庭')).toBe(false)
  expect(file.length).toBeLessThan(2000000)
  await expect(p.locator('main')).toContainText('未导出的改动')
  await click(p, 'save')
  await downloaded(p, () => submit(p))
  await p.route('**/VolunKit.html', (r) =>
    r.fulfill({ body: file, contentType: 'text/html; charset=utf-8' }),
  )
  await p.reload()
  await expect(field(p, 'roster')).toHaveValue('')
  await field(p, 'roster').fill('新批代号')
  await submit(p)
  await expect(p.locator('.project-title')).toContainText(title)
  await expect(p.locator('.project-title')).toContainText('小溪公益')
  await expect(p.locator('.metrics')).toContainText('0 人')
  await click(p, 'settings')
  await expect(field(p, 'limit')).toHaveValue('27')
  await expect(field(p, 'roster')).toHaveValue('新批代号')
  await click(p, 'dismiss')
  await click(p, 'home')
  await expect(p.locator('.modes button')).toHaveCount(4)
})

test('generic resource tools handle teaching kits without addresses, slots or volunteer controls', async ({
  page: p,
}) => {
  await click(p, 'mode', 'local')
  await click(p, 'new', 'resources')
  await expect(field(p, 'form')).toHaveValue('resources')
  await submit(p)
  await expect(p.locator('main')).toContainText('有效资源 · 0 份')
  await expect(action(p, 'go', 'hours')).toHaveCount(0)
  await expect(action(p, 'go', 'shifts')).toHaveCount(0)
  await click(p, 'go', 'demands')
  await paste(
    p,
    'demands',
    '需求编号,需求方代号,服务点,资源名称,份数\n01,林间课堂,溪谷站,教具,6\n02,水生植被组,溪谷站,教具,3',
  )
  await click(p, 'go', 'resources')
  await expect(p.locator('main')).toContainText('有效资源 · 9 份')
  await expect(p.locator('main')).toContainText('溪谷站')
  await expect(p.locator('main')).not.toContainText('楼栋')
  await click(p, 'go', 'tasks')
  await click(p, 'progress', '1')
  await expect(p.locator('dialog')).not.toContainText('配送')
  await field(p, 'stage').selectOption('done')
  await field(p, 'received').fill('6')
  await submit(p)
  await expect(p.locator('main')).toContainText('已确认')
})

test('all six starting points open directly, and all project tabs are usable from a phone', async ({
  page: p,
}) => {
  for (const key of ['demands', 'shifts', 'hours', 'resources', 'tasks', 'notice']) {
    await click(p, 'mode', 'local')
    await click(p, 'new', key)
    await submit(p)
    await expect(p.locator('.sidebar nav [aria-pressed=true]')).toHaveAttribute('data-value', key)
    await click(p, 'save')
    await downloaded(p, () => submit(p))
    await p.reload()
  }
  await p.setViewportSize({ width: 320, height: 820 })
  await click(p, 'try', 'community')
  for (const key of [
    'demands',
    'resources',
    'tasks',
    'shifts',
    'hours',
    'notice',
    'history',
    'overview',
  ]) {
    await p.locator('.mobile-nav select').selectOption(key)
    await expect(p.locator('main h2').first()).toBeVisible()
    await fits(p)
  }
})
test('role rehearsal shares the actual restricted views without a network or access to non-sample projects', async ({
  page: p,
}) => {
  const choose = async (role) => {
    await click(p, 'rehearse')
    await field(p, 'role').selectOption(role)
    await submit(p)
    await expect(p.locator('dialog')).toBeHidden()
    await expect(action(p, 'save')).toHaveCount(0)
    await expect(action(p, 'links')).toHaveCount(0)
  }
  await click(p, 'try', 'family')
  await choose('worker')
  await expect(p.locator('body')).toContainText('苇草家')
  await expect(p.locator('body')).not.toContainText('海风家')
  await click(p, 'progress')
  await field(p, 'stage').selectOption('done')
  await submit(p)
  await expect(p.locator('main')).toContainText('已确认')
  await choose('observer')
  await expect(p.locator('main')).toContainText('完成 2 / 4')
  await expect(p.locator('main')).not.toContainText('苇草家')
  await accessible(p)
  await choose('desk')
  await expect(action(p, 'go', 'hours')).toHaveCount(0)
  await expect(action(p, 'go', 'shifts')).toHaveCount(0)
  await expect(action(p, 'go', 'history')).toHaveCount(0)
  await expect(action(p, 'brand')).toHaveCount(0)
  await choose('planner')
  await expect(p.locator('.sidebar nav button')).toHaveCount(1)
  await click(p, 'staff')
  await submit(p)
  await click(p, 'checkin')
  await submit(p)
  await expect(p.locator('dialog')).toContainText('签到限开班前')
  await click(p, 'dismiss')
  await click(p, 'backfill')
  await field(p, 'reason').fill('现场断网，核对纸质签到表')
  await submit(p)
  await expect(action(p, 'approve')).toHaveCount(0)
  await choose('reviewer')
  await click(p, 'review')
  await field(p, 'minutes').fill('85')
  await submit(p)
  await expect(p.locator('main')).toContainText('85 分钟')
  await evidence(p, 'rehearsal')
  await choose('intake')
  await expect(p.locator('#submit')).toBeVisible()
  await expect(p.locator('main')).not.toContainText('海风家')
  await click(p, 'endRole')
  await expect(p.locator('.metrics')).toContainText('2 / 4')
  await click(p, 'go', 'hours')
  await expect(p.locator('main')).toContainText('190')
  await click(p, 'home')
  await make(p)
  await expect(action(p, 'rehearse')).toHaveCount(0)
})
test('spreadsheet import rejects oversized declarations, document types, macros, external or hidden sheets and invalid shared strings', async ({
  page: p,
}) => {
  const { strToU8, strFromU8, zipSync } = require('fflate')
  await make(p, 'patrol')
  await click(p, 'go', 'hours')
  await click(p, 'import', 'hours')
  const original = writeExcel([{ name: '测试', rows: [['编号'], ['演练']] }])
  const book = 'xl/workbook.xml',
    rel = 'xl/_rels/workbook.xml.rels',
    sheet = 'xl/worksheets/sheet1.xml'
  const variants = [
    [
      '工作簿过大',
      (_bytes, parts) => {
        for (let i = 0; i < 301; i++) parts['extra/' + i] = new Uint8Array(0)
      },
    ],
    [
      '无法读取 XLSX',
      (bytes) => {
        // Change only a size declaration. No large or highly compressed payload.
        const offset = bytes.indexOf(Buffer.from([0x50, 0x4b, 1, 2]))
        expect(offset).toBeGreaterThan(0)
        bytes.writeUInt32LE(25 * 1024 * 1024, offset + 24)
        return bytes
      },
    ],
    [
      '文档类型',
      (_bytes, parts) => {
        parts[book] = strToU8('<!DOCTYPE workbook>' + strFromU8(parts[book]).replace(/<\?xml.*?\?>/, ''))
      },
    ],
    [
      '不含宏',
      (_bytes, parts) => {
        parts['xl/vbaProject.bin'] = new Uint8Array(0)
      },
    ],
    [
      '无法读取 XLSX',
      (_bytes, parts) => {
        parts[rel] = strToU8(strFromU8(parts[rel]).replace('Target=', 'TargetMode="External" Target='))
      },
    ],
    [
      '第一张表已隐藏',
      (_bytes, parts) => {
        parts[book] = strToU8(strFromU8(parts[book]).replace('<sheet ', '<sheet state="veryHidden" '))
      },
    ],
    [
      '无法读取 XLSX',
      (_bytes, parts) => {
        parts['xl/sharedStrings.xml'] = strToU8('<sst><si><t>测试</t></si></sst>')
        parts[sheet] = strToU8(
          strFromU8(parts[sheet]).replace(/<c [^>]+>.*?<\/c>/, '<c r="A1" t="s"><v>1</v></c>'),
        )
      },
    ],
  ]
  for (const [text, change] of variants) {
    const parts = unzipSync(original)
    const bytes = change(Buffer.from(original), parts) || Buffer.from(zipSync(parts))
    await field(p, 'upload').setInputFiles({
      name: 'invalid.xlsx',
      mimeType: 'application/octet-stream',
      buffer: bytes,
    })
    await submit(p)
    await expect(p.locator('dialog .error')).toContainText(text)
    await expect(field(p, 'upload')).toBeVisible()
  }
  await click(p, 'dismiss')
  await expect(p.locator('main')).toContainText('已核定 0 分钟')
})
test('staff gate uses the same approval steps on the role pages and the registration link', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 375, height: 840 })
  await click(p, 'try', 'family')
  await click(p, 'settings')
  await field(p, 'opening').selectOption('dual')
  await submit(p)
  await expect(p.locator('main')).toContainText('岗位尚未配齐')
  const choose = async (role) => {
    await click(p, 'rehearse')
    await field(p, 'role').selectOption(role)
    await submit(p)
  }
  await click(p, 'add', 'demands')
  await expect(field(p, 'source')).toHaveValue('paper')
  for (const [key, value] of Object.entries({
    code: 'P-321',
    reference: '补录家庭',
    adults: '1',
    children: '1',
  }))
    await field(p, key).fill(value)
  await submit(p)
  await field(p, 'paperReason').fill('核实纸单')
  await submit(p)
  await p.locator('select[name=nav]').selectOption('overview')
  await choose('desk')
  await expect(p.locator('main')).toContainText('岗位尚未配齐')
  await expect(action(p, 'add', 'demands')).toHaveCount(0)
  await choose('intake')
  await expect(p.locator('#submit')).toHaveCount(0)
  await expect(p.locator('main')).toContainText('岗位尚未配齐')
  await choose('planner')
  await click(p, 'staff')
  await submit(p)
  for (const step of ['leader', 'publisher']) {
    await choose(step)
    await expect(p.locator('main')).not.toContainText('苇草家')
    await click(p, 'confirmOpening', step)
    await submit(p)
  }
  await choose('intake')
  await expect(p.locator('#submit')).toBeVisible()
  await click(p, 'endRole')
  await expect(p.locator('main')).toContainText('自主登记 · 已开放')
  await fits(p)
})
test('a second team opens a rules-only file, binds its identity and supplies a fresh lottery deadline and roster', async ({
  page: p,
}) => {
  await make(p)
  const future = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 16)
  await click(p, 'settings')
  await field(p, 'strategy').selectOption('lottery')
  await field(p, 'until').fill(future(3))
  await p.locator('dialog summary').filter({ hasText: '服务范围' }).click()
  await field(p, 'roster').fill('源组织私密代号')
  await field(p, 'areas').fill('源组织私密地点=12')
  await submit(p)
  await click(p, 'go', 'history')
  await click(p, 'method')
  const buffer = await downloaded(p, () => submit(p))
  expect(buffer.toString()).not.toMatch(/源组织|栖居社|team-qa|周末|名额|导赏/)
  expect(JSON.parse(buffer).strategy).toBe('lottery')
  await click(p, 'save')
  await downloaded(p, () => submit(p))
  await p.reload()
  await click(p, 'open')
  await field(p, 'project').setInputFiles({
    name: 'template.json',
    mimeType: 'application/json',
    buffer,
  })
  await submit(p)
  await expect(field(p, 'teamKey')).toHaveValue('')
  await expect(p.locator('dialog')).not.toContainText('抽签')
  await field(p, 'team').fill('接收团队')
  await field(p, 'teamKey').fill('river-team')
  await field(p, 'title').fill('河岸项目')
  await field(p, 'confirmed').check()
  await submit(p)
  await expect(p.locator('dialog')).toContainText('截止后抽签')
  await field(p, 'name').fill('新一期')
  await field(p, 'roster').fill('新名册甲')
  await submit(p)
  await expect(p.locator('dialog')).toContainText('登记截止时间')
  const until = future(14)
  await field(p, 'until').fill(until)
  await submit(p)
  await click(p, 'save')
  const saved = restore(JSON.parse((await downloaded(p, () => submit(p))).toString()))
  expect(saved.teamKey).toBe('river-team')
  expect(saved.batches[0].plan).toMatchObject({
    roster: ['新名册甲'],
    areas: [],
    strategy: 'lottery',
    until: until.replace('T', ' '),
  })
  expect(saved.batches[0].demands).toHaveLength(0)
  expect(JSON.stringify(saved)).not.toMatch(/源组织|栖居社|team-qa|周末|导赏/)
  await click(p, 'go', 'history')
  await click(p, 'useMethod')
  await field(p, 'template').setInputFiles({ name: 'second.json', mimeType: 'application/json', buffer })
  await submit(p)
  await expect(field(p, 'teamKey')).toHaveCount(0)
  await expect(p.locator('dialog')).toContainText('river-team')
  await field(p, 'confirmed').check()
  await submit(p)
  await field(p, 'name').fill('追加新批次')
  await field(p, 'roster').fill('新名册乙')
  await field(p, 'until').fill(until)
  await submit(p)
  await expect(p.locator('h1')).toContainText('追加新批次')
})
test('spreadsheet reimport compares fields before appending, exports conflicts and leaves prior units intact', async ({
  page: p,
}) => {
  await make(p, 'community')
  const header = '明细编号,楼栋,房号,套餐,份数'
  const original = 'P01,1栋,101,蔬菜包,100'
  const source = header + '\n' + original
  await paste(p, 'demands', source)
  const check = async (text) => {
    await click(p, 'import', 'demands')
    await field(p, 'paste').fill(text)
    await submit(p)
    await submit(p)
  }
  await check(source)
  await expect(p.locator('dialog')).toContainText('无需追加')
  await submit(p)
  await check(source + '\nP01,1栋,101,蔬菜包,35\nP02,1栋,102,蔬菜包,12')
  await expect(p.locator('dialog')).toContainText('1 条新增 · 1 条内容相同已跳过 · 1 条冲突')
  const report = await downloaded(p, () => click(p, 'differences'))
  expect(report.toString()).toContain('"份数","100","35"')
  await submit(p)
  await click(p, 'save')
  const saved = restore(JSON.parse((await downloaded(p, () => submit(p))).toString()))
  expect(saved.revision).toBe(3)
  expect(saved.batches[0].demands).toHaveLength(2)
  expect(saved.batches[0].demands[0].values.quantity).toBe('100')
  expect(inspect(saved.batches[0]).units).toBe(112)
})
test('organizer splits one demand, records an actual partial receipt, prints the balance and saves the ledger', async ({
  page: p,
}) => {
  await p.setViewportSize({ width: 375, height: 860 })
  await make(p, 'community')
  await paste(p, 'demands', '明细编号,楼栋,房号,套餐,份数\nA,1栋,101,蔬菜包,100')
  await p.locator('[name=nav]').selectOption('tasks')
  const move = async (action, quantity, extra = {}) => {
    await click(p, 'split', '1')
    await field(p, 'action').selectOption(action)
    for (const [key, value] of Object.entries(extra)) await field(p, key).fill(value)
    await field(p, 'quantity').fill(String(quantity))
    await fits(p)
    await submit(p)
    await expect(p.locator('dialog')).toBeHidden()
  }
  await move('pledge', 60, { party: '甲' })
  await move('pledge', 40, { party: '乙' })
  await move('ship', 40, { to: '丙' })
  await move('receive', 35, { confirmedBy: '丙' })
  await expect(p.locator('main')).toContainText('待认领 0 · 认领待发 60 · 在途 5 · 已收 35')
  await move('withdraw', 20)
  await expect(p.locator('main')).toContainText(
    '待认领 20 · 认领待发 40 · 在途 5 · 已收 35 · 尚未实收 65',
  )
  await expect(action(p, 'progress', '1')).toHaveCount(0)
  await fits(p)
  await p.evaluate(() => {
    window.print = () => {}
  })
  await click(p, 'print')
  await expect(p.locator('#printing')).toContainText('已收 35 · 在途 5 · 尚未实收 65')
  await click(p, 'save')
  const saved = restore(JSON.parse((await downloaded(p, () => submit(p))).toString()))
  expect(saved.batches[0].demands[0].movements).toHaveLength(5)
  await p.locator('[name=nav]').selectOption('resources')
  await click(p, 'export')
  await field(p, 'kind').selectOption('all')
  const book = unzipSync(await downloaded(p, () => submit(p)))
  expect(Buffer.from(book['xl/workbook.xml']).toString()).toContain('分批交接')
  expect(Buffer.from(book['xl/worksheets/sheet4.xml']).toString()).toContain('撤回未发')
})
