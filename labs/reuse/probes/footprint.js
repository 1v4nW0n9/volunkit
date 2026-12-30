// Static file closure, not the compressed size reported by WeChat Developer Tools.
// Read only the pinned npm distribution. Never copy components into an app.
const fs = require('node:fs')
const path = require('node:path')
const { execFileSync } = require('node:child_process')
const assert = require('node:assert/strict')
const packages = path.join(__dirname, 'node_modules')
const size = (root, files) => [...files].reduce((n, f) => n + fs.statSync(path.join(root, f)).size, 0)
const normalize = path.posix
const codeExts = ['.js', '.json', '.wxml', '.wxss']

function footprint(name, entries) {
  const root = path.join(packages, name, 'miniprogram_dist')
  const files = new Set()
  const npm = new Set()
  const domains = new Set()
  const resolve = (from, ref) => normalize.join(normalize.dirname(from), ref)
  const exists = (file) =>
    fs.existsSync(path.join(root, file)) && fs.statSync(path.join(root, file)).isFile()
  function component(base) {
    for (const ext of codeExts) visit(base + ext)
  }
  function visit(file) {
    if (files.has(file)) return
    assert.ok(!file.startsWith('../') && !normalize.isAbsolute(file) && exists(file), file)
    files.add(file)
    const source = fs.readFileSync(path.join(root, file), 'utf8')
    if (file.endsWith('.json')) {
      for (const ref of Object.values(JSON.parse(source).usingComponents || {}))
        component(resolve(file, ref))
    } else if (file.endsWith('.wxml')) {
      for (const [, ref] of source.matchAll(/<(?:import|include|wxs)\b[^>]*?\bsrc=["']([^"']+)["']/g))
        visit(resolve(file, ref))
    } else if (file.endsWith('.wxss')) {
      for (const [, ref] of source.matchAll(/@import\s*["']([^"']+)["']/g)) visit(resolve(file, ref))
      for (const [, domain] of source.matchAll(/url\(["']?https?:\/\/([^/)"']+)/g)) domains.add(domain)
    } else if (file.endsWith('.js') || file.endsWith('.wxs')) {
      for (const [, ref] of source.matchAll(
        /(?:\bfrom\s*|\bimport\s*|\brequire\s*\(\s*)["']([^"']+)["']/g,
      )) {
        const external = !ref.startsWith('.')
        if (external) npm.add(ref.split('/')[0])
        const base = external ? 'miniprogram_npm/' + ref : resolve(file, ref)
        const dependency = [base, base + '.js', base + '/index.js', base + '.wxs'].find(exists)
        assert.ok(dependency, file + ' → ' + ref)
        visit(dependency)
      }
    }
  }
  for (const entry of entries) component(entry)
  return {
    root,
    files,
    bytes: size(root, files),
    bundled: [...npm].sort(),
    domains: [...domains].sort(),
  }
}

function compile({ root, files }) {
  const select = (pattern) => [...files].filter((f) => pattern.test(f))
  const run = (name, args) => {
    const platform = { darwin: 'mac', win32: 'windows', linux: 'linux' }[process.platform]
    const bin = require.resolve(
      'miniprogram-compiler/bin/' + platform + '/' + name + (process.platform === 'win32' ? '.exe' : ''),
    )
    if (process.platform !== 'win32' && !(fs.statSync(bin).mode & 0o100)) fs.chmodSync(bin, 0o700)
    return execFileSync(bin, args, {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 12 * 1024 * 1024,
    })
  }
  const wxml = run('wcc', ['-d', '-cc', '0', ...select(/\.(wxml|wxs)$/), '-gn', '$gwx'])
  const wxss = run('wcsc', ['-db', '-pc', '0', ...select(/\.wxss$/)])
  assert.match(wxml, /\$gwx/)
  assert.match(wxss, /\.wxss/)
}

function measure() {
  const td = 'tdesign-miniprogram'
  const canvas = 'wxml2canvas-2d'
  const button = 'button/button'
  const date = 'date-time-picker/date-time-picker'
  const result = {}
  for (const [name, entries] of [
    [td, [button]],
    [td, [date]],
    [td, [button, date]],
    [canvas, ['index']],
  ]) {
    const c = footprint(name, entries)
    compile(c)
    result[name + ' ' + entries.join('+')] = {
      files: c.files.size,
      bytes: c.bytes,
      bundled: c.bundled,
      domains: c.domains,
    }
  }
  for (const name of [td, canvas]) {
    const root = path.join(packages, name, 'miniprogram_dist')
    const all = fs
      .readdirSync(root, { recursive: true })
      .filter((f) => fs.statSync(path.join(root, f)).isFile())
    result[name + ' miniprogram_dist'] = {
      files: all.length,
      bytes: size(root, all),
      runtimeBytes: size(
        root,
        all.filter((f) => !f.endsWith('.d.ts')),
      ),
    }
  }
  return result
}
if (require.main === module) console.log(JSON.stringify(measure(), null, 2))
module.exports = { measure }
