const path = require('node:path')
const fs = require('node:fs')
const esbuild = require('esbuild')
const root = path.resolve(__dirname, '../..')
const target = path.join(root, '.local/cloud-contract')
fs.mkdirSync(target, { recursive: true })
esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'cloud.js')],
  outfile: path.join(target, 'index.js'),
  bundle: true,
  platform: 'node',
  external: ['wx-server-sdk'],
  target: 'node18',
})
for (const file of ['package.json', 'package-lock.json'])
  fs.copyFileSync(path.join(root, 'cloudfunctions/volunkit', file), path.join(target, file))
console.log('已生成独立测试函数 .local/cloud-contract。仅限在隔离测试环境使用。')
