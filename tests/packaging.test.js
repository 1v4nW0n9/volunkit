const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const { unzipSync, strFromU8 } = require('fflate')
const { wechat, decode, fillShell } = require('../io/deployment')
const { snapshot } = require('../core/config')
const { compile } = require('../tools/compile')
const { sampleBuild } = require('../tools/kit')
const { version } = require('../package.json')
const file = fs.readFileSync(path.join(__dirname, '../start/VolunKit.html'))
const html = file.toString()
const data = JSON.parse(html.match(/<script type="application\/json" id="site">(.+?)<\/script>/s)[1])
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

test('the checked-in launcher matches the examples-only build, has no external assets and retains the MIT notices', () => {
  assert.equal(digest(file), digest(sampleBuild()), '请运行 npm run kit 更新样例入口')
  const external = spawnSync(
    process.execPath,
    [
      '-e',
      'process.stdout.write(require(process.argv[1]).sampleBuild())',
      require.resolve('../tools/kit'),
    ],
    { cwd: os.tmpdir(), maxBuffer: 3 * 1024 * 1024 },
  )
  assert.equal(external.status, 0, String(external.error || external.stderr))
  assert.equal(digest(external.stdout), digest(file), '离线发布文件不应包含调用目录')
  assert.ok(file.length < 2 * 1024 * 1024)
  assert.ok(html.includes('Arjun Barrett') && html.includes('Permission is hereby granted'))
  assert.ok(!/<script[^>]+src=|<link[^>]+href=/i.test(html))
  assert.equal(data.version, version)
  assert.equal(data.starter, undefined)
  assert.equal(data.online, false)
  assert.deepEqual(data.scenes, require('../examples/projects.json'))
  assert.deepEqual(data.team, require('../examples/team.json'))
  assert.deepEqual(data.templates, require('../examples/templates.json'))
  assert.throws(
    () => fillShell('x', {}),
    (e) => e.code === 'BUILD',
  )
  const files = unzipSync(decode(data.packages.web))
  assert.deepEqual(Object.keys(files).sort(), ['LICENSE', 'README.txt', 'index.html', 'server.cjs'])
  assert.ok(strFromU8(files.LICENSE).includes('Arjun Barrett'))
  assert.ok(strFromU8(files['index.html']).includes('"online":true'))
})
test('browser ZIP with custom pictures compiles and passes local checks, mismatched and partial bundles fail', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'volunkit-zip-'))
  t.after(() => fs.rmSync(dir, { recursive: true }))
  const config = structuredClone({ team: data.team, templates: data.templates })
  const shell = unzipSync(decode(data.packages.mini))
  const bytes = shell['miniprogram/assets/sprout.png']
  const image = 'data:image/png;base64,' + Buffer.from(bytes).toString('base64')
  config.team.brand.logo = image
  config.templates[0].art = image
  const appId = 'wx0000000000000000',
    envId = 'offline-preflight-only'
  const files = unzipSync(await wechat(data.packages.mini, config, appId, envId))
  for (const [name, bytes] of Object.entries(files)) {
    const out = path.resolve(dir, name)
    assert.ok(out.startsWith(dir + path.sep))
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, bytes)
  }
  assert.equal(Object.keys(files).filter((k) => k.includes('/image_')).length, 1)
  const deployment = 'cloudfunctions/volunkit/deployment.json'
  const packed = JSON.parse(strFromU8(files[deployment]))
  const rules = snapshot(packed.config, config.templates[0].id, {})
  assert.equal(rules.art, 'image_' + digest(bytes).slice(0, 16))
  const { pages } = compile(path.join(dir, 'miniprogram'))
  assert.equal(pages.length, 6)
  assert.ok(pages.includes('pages/operations/index'))
  function check(ok) {
    const r = spawnSync(process.execPath, ['check.cjs', '--json'], {
      encoding: 'utf8',
      cwd: dir,
      env: {},
    })
    assert.equal(r.status, ok ? 0 : 1)
    assert.ok(!r.stdout.includes(appId) && !r.stdout.includes(envId))
    const result = JSON.parse(r.stdout)
    assert.equal(result.ok, ok)
    assert.equal(result.scope, 'local')
    assert.ok(result.manual.length > 0)
    return result.checks.filter((row) => !row.passed)
  }
  assert.deepEqual(check(true), [])
  const { emptyState } = require('../core/engine')
  const source = path.join(dir, 'private.jsonl')
  const main = { _id: 'deployment', appId, state: emptyState(config.team.key) }
  const verifyBackup = (record, ok) => {
    fs.writeFileSync(source, JSON.stringify(record))
    const r = spawnSync(process.execPath, ['check-backup.cjs', source], {
      encoding: 'utf8',
      cwd: dir,
      env: {},
    })
    assert.equal(r.status, ok ? 0 : 1, r.stderr)
    if (ok) assert.equal(JSON.parse(r.stdout).checkedDocuments, 1)
    for (const secret of [appId, envId, 'wrong-team']) assert.ok(!(r.stdout + r.stderr).includes(secret))
    assert.equal(fs.readFileSync(source, 'utf8'), JSON.stringify(record))
  }
  verifyBackup(main, true)
  verifyBackup({ ...main, state: { ...main.state, teamKey: 'wrong-team' } }, false)
  packed.config.team.brand.team = '另一个团队'
  fs.writeFileSync(path.join(dir, deployment), JSON.stringify(packed))
  assert.equal(check(false).length, 1)
  fs.unlinkSync(path.join(dir, deployment))
  assert.ok(check(false).length)
})
