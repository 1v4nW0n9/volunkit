const fs = require('node:fs')
const path = require('node:path')
const { isDeepStrictEqual } = require('node:util')
const read = (file) => fs.readFileSync(path.join(__dirname, file), 'utf8')
const json = (file) => JSON.parse(read(file))
const manual = [
  '核对云环境归属、访问限制、首任指定、管理员任免及移交、备份与成本',
  '完成真机、并发、导入导出与回退验收',
  '核对隐私、备案、审核及发布条件',
]
function main() {
  const project = json('project.config.json')
  const deployment = json('cloudfunctions/volunkit/deployment.json')
  // Only parse the generated data block. Do not execute files from this package.
  const site = JSON.parse(read('miniprogram/site.js').replace(/^module\.exports = /, ''))
  const pages = json('miniprogram/app.json').pages
  const pkg = json('cloudfunctions/volunkit/package.json')
  const lock = json('cloudfunctions/volunkit/package-lock.json')
  const { team, templates } = site.config
  const pictures = [team.brand.logo, team.brand.cover, ...templates.map((t) => t.art)]
  const checks = [
    [
      '小程序与云函数绑定一致',
      /^wx[a-f0-9]{16}$/.test(project.appid) && project.appid === deployment.appId,
    ],
    ['云环境标识格式有效', /^[a-z0-9][a-z0-9_-]{2,62}$/i.test(site.envId)],
    ['云端模式，无演示身份', site.demo === false],
    [
      '前后端业务规则与团队一致',
      project.projectname === team.key && isDeepStrictEqual(site.config, deployment.config),
    ],
    [
      '页面文件完整',
      pages.includes('pages/operations/index') &&
        pages.every(
          (p) =>
            /^[a-z0-9_/-]+$/.test(p) &&
            ['.js', '.json', '.wxss', '.wxml'].every((ext) =>
              fs.existsSync(path.join(__dirname, 'miniprogram', p + ext)),
            ),
        ),
    ],
    [
      '本机插图已打包',
      pictures.every(
        (k) =>
          /^\/assets\/[a-z0-9_]+\.(png|jpg)$/.test(site.images[k]) &&
          fs.existsSync(path.join(__dirname, 'miniprogram', site.images[k])),
      ),
    ],
    [
      '云函数与依赖锁齐备',
      !!read('cloudfunctions/volunkit/index.js') &&
        pkg.version === lock.version &&
        isDeepStrictEqual(pkg.dependencies, lock.packages[''].dependencies),
    ],
  ]
  return checks.map(([name, passed]) => ({ name, passed }))
}
let checks
try {
  checks = main()
} catch {
  checks = [{ name: '读取完整部署包，请检查解压目录', passed: false }]
}
const ok = checks.every((c) => c.passed)
if (process.argv.includes('--json')) {
  console.log(
    JSON.stringify({ format: 'volunkit-preflight-1', scope: 'local', ok, checks, manual }, null, 2),
  )
} else {
  for (const item of checks) console.log(item.passed ? '通过' : '失败', item.name)
  console.log('仅做本地检查，没有发起网络请求。请继续人工核对以下事项。')
  for (const task of manual) console.log('□', task)
}
if (!ok) process.exitCode = 1
