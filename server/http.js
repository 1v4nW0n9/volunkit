const http = require('node:http')
const { RuleError, ensure } = require('../core/validate')
const { LIMIT } = require('../core/work/transfer')

function webServer(store, html, publicOrigin) {
  const origin = new URL(publicOrigin)
  ensure(
    origin.origin === publicOrigin &&
      (origin.protocol === 'https:' ||
        (origin.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(origin.hostname))),
    'ORIGIN',
    '请输入 HTTPS 根域名，本机测试可使用 http://127.0.0.1 加端口',
  )
  const server = http.createServer(async (req, res) => {
    const send = (status, value, contentType = 'application/json; charset=utf-8') => {
      res.writeHead(status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy':
          "frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'",
        'Referrer-Policy': 'no-referrer',
        'X-Frame-Options': 'DENY',
        'Cross-Origin-Resource-Policy': 'same-origin',
      })
      res.end(typeof value === 'string' ? value : JSON.stringify(value))
    }
    try {
      ensure(
        req.headers.host === origin.host &&
          (!req.headers.origin || req.headers.origin === origin.origin),
        'ORIGIN',
        '访问域名不匹配',
      )
      if (req.method === 'GET' && req.url === '/') return send(200, html, 'text/html; charset=utf-8')
      if (req.method === 'GET' && req.url === '/health') return send(200, { ok: true })
      if (req.method !== 'POST' || req.url !== '/api') return send(404, { ok: false })
      const key = req.headers.authorization?.match(/^Bearer ([\w-]{43})$/)?.[1]
      const role = store.role(key)
      ensure(
        /^application\/json(?:;|$)/i.test(req.headers['content-type'] || ''),
        'INPUT',
        '请使用 JSON 请求',
      )
      const limit = ['admin', 'desk', 'planner'].includes(role) ? LIMIT + 4096 : 16 * 1024
      ensure(
        !req.headers['content-length'] || Number(req.headers['content-length']) <= limit,
        'SIZE',
        '请求过大',
      )
      let bytes = 0
      const chunks = []
      for await (const part of req) {
        bytes += part.length
        ensure(bytes <= limit, 'SIZE', '请求过大')
        chunks.push(part)
      }
      let input
      try {
        input = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      } catch {
        throw new RuleError('INPUT', '请检查数据格式')
      }
      return send(200, { ok: true, ...store.operate(key, input) })
    } catch (error) {
      if (error instanceof RuleError) {
        const code = error.code
        return send(
          {
            AUTH: 401,
            ACCESS: 403,
            ORIGIN: 403,
            STALE: 409,
            FROZEN: 409,
            SIZE: 413,
            RATE: 429,
            INTAKE_LIMIT: 429,
          }[code] || 400,
          {
            ok: false,
            code,
            message: error.message,
          },
        )
      }
      return send(500, { ok: false, code: 'SERVER', message: '服务无法完成本次操作，请先刷新核对' })
    }
  })
  server.requestTimeout = 30000
  server.headersTimeout = 15000
  return server
}
module.exports = { webServer }
