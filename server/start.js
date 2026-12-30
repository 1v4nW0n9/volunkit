const fs = require('node:fs')
const path = require('node:path')
const { store, random } = require('./store')
const { webServer } = require('./http')
const { integer, ensure } = require('../core/validate')

function start({ home, html, port, origin }) {
  integer(port, '本机端口', 1024, 65535)
  process.umask(0o077)
  fs.mkdirSync(home, { recursive: true, mode: 0o700 })
  ensure(fs.lstatSync(home).isDirectory(), 'PATH', '请使用团队私有目录')
  const file = path.join(home, 'admin.txt')
  if (!fs.existsSync(file)) fs.writeFileSync(file, random() + '\n', { flag: 'wx', mode: 0o600 })
  ensure(fs.lstatSync(file).isFile(), 'PATH', '管理员凭据必须保存在本机普通文件中')
  const key = fs.readFileSync(file, 'utf8').trim()
  const db = store(path.join(home, 'project.sqlite'), key)
  const server = webServer(db, html, origin)
  server.on('close', () => db.close())
  server.on('error', (error) => {
    console.error('启动失败，请检查端口或文件权限。', 'code' in error ? error.code : 'SERVER')
    process.exitCode = 1
  })
  server.listen(port, '127.0.0.1', () => {
    console.log('VolunKit 团队服务  ' + origin)
    console.log('首次进入请在本机查看管理员凭据  ' + file)
    console.log('请勿分发管理员凭据。在「协作入口」中为每位值班员单独授权。')
  })
  return server
}

if (require.main === module) {
  const port = Number(process.env.PORT || 8787)
  const home = path.resolve(process.env.VOLUNKIT_HOME || 'private/web')
  const origin = process.env.VOLUNKIT_ORIGIN || 'http://127.0.0.1:' + port
  try {
    const html = fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8')
    start({ home, port, origin, html })
  } catch (error) {
    console.error(error.code === 'ENOENT' ? '请先运行 npm run build 生成网页服务' : error.message)
    process.exitCode = 1
  }
}
module.exports = { start }
