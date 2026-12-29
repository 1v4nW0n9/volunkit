// Static, examples-only preview. Never serve a directory, private builds or
// the SQLite API on this listener. The same file can be saved for offline use.
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')

function preview() {
  const file = path.resolve(__dirname, '../start/VolunKit.html')
  if (!fs.lstatSync(file).isFile()) throw new Error('请先运行 npm run kit')
  const html = fs.readFileSync(file)
  return http.createServer((req, res) => {
    const route = req.url.split('?', 1)[0]
    if (!['GET', 'HEAD'].includes(req.method) || !['/', '/VolunKit.html'].includes(route)) {
      res.writeHead(404)
      res.end()
      return
    }
    res.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
      'Referrer-Policy': 'no-referrer',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'no-store',
    })
    res.end(req.method === 'HEAD' ? undefined : html)
  })
}
if (require.main === module) {
  const host = process.argv.includes('--lan') ? '0.0.0.0' : '127.0.0.1'
  preview().listen(3000, host, () => console.log('VolunKit 样例预览  http://' + host + ':3000'))
}
module.exports = { preview }
