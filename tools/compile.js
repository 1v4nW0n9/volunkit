const path = require('node:path')
const fs = require('node:fs')
const { execFileSync } = require('node:child_process')

// Compile the actual project page list. Calling the packaged executables directly
// lets us preserve non-zero WXSS exits instead of silently embedding an error string.
function run(name, args, cwd) {
  const platform = { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform]
  const file = process.platform === 'win32' ? name + '.exe' : name
  const bin = require.resolve('miniprogram-compiler/bin/' + platform + '/' + file)
  if (process.platform !== 'win32' && (fs.statSync(bin).mode & 0o777) !== 0o700) fs.chmodSync(bin, 0o700)
  return execFileSync(bin, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 4 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function compile(dir) {
  const root = path.resolve(dir)
  const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
  const { pages } = JSON.parse(read('app.json'))
  for (const page of pages) {
    for (const ext of ['.js', '.wxml', '.wxss', '.json']) read(page + ext)
    JSON.parse(read(page + '.json'))
  }
  const wxml = run('wcc', ['-d', '-cc', '0', ...pages.map((p) => p + '.wxml'), '-gn', '$gwx'], root)
  const wxss = run('wcsc', ['-db', '-pc', '0', 'app.wxss', ...pages.map((p) => p + '.wxss')], root)
  if (!wxml.includes('$gwx') || !wxss.includes('app.wxss')) throw new Error('微信模板编译失败')
  return { wxml, wxss, pages }
}

if (require.main === module) {
  const result = compile(process.argv[2] || 'dist/local/miniprogram')
  console.log('WXML / WXSS 编译通过，共 ' + result.pages.length + ' 页。')
}
module.exports = { compile }
