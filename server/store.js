// One team per instance. Node's SQLite transaction keeps grants, revision
// checks, allocation, idempotency receipts and writes on the same boundary.
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, randomInt, createHash, timingSafeEqual } = require('node:crypto')
const { ensure, keys, oneOf, integer } = require('../core/validate')
const { label } = require('../core/service')
const { restore } = require('../core/work/portable')
const { batchOf, change } = require('../core/work/project')
const { scopedView, scopedChange, summary } = require('../core/work/access')

const random = () => randomBytes(32).toString('base64url')
const hash = (value) => createHash('sha256').update(value).digest()
function store(file, adminKey, clock = Date.now) {
  ensure(/^[\w-]{43}$/.test(adminKey), 'KEY', '本机管理员凭据格式错误')
  const adminHash = hash(adminKey)
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS links(id INTEGER PRIMARY KEY, digest BLOB NOT NULL UNIQUE,
      scope TEXT NOT NULL, expires INTEGER NOT NULL, enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(link INTEGER NOT NULL, requestId TEXT NOT NULL,
      digest BLOB NOT NULL, result TEXT NOT NULL, PRIMARY KEY(link,requestId));
  `)
  const fetchProject = () =>
    JSON.parse(db.prepare('SELECT data FROM workspace WHERE id=1').get()?.data || 'null')
  const persist = (p) =>
    db.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)').run(JSON.stringify(p))
  if (fetchProject()) restore(fetchProject())
  function authorize(key, now) {
    ensure(typeof key === 'string' && /^[\w-]{43}$/.test(key), 'AUTH', '请使用有效的团队入口')
    const digest = hash(key)
    if (timingSafeEqual(digest, adminHash)) return { id: 0, role: 'admin', actor: '项目管理员' }
    const link = db
      .prepare('SELECT id,scope FROM links WHERE digest=? AND enabled=1 AND expires>?')
      .get(digest, now)
    ensure(link, 'AUTH', '入口无效、已过期或已撤销，请联系管理员')
    return { id: link.id, ...JSON.parse(link.scope) }
  }
  function list(now) {
    return db
      .prepare('SELECT id,scope,expires FROM links WHERE enabled=1 AND expires>? ORDER BY id DESC')
      .all(now)
      .map((row) => ({ id: row.id, ...JSON.parse(row.scope), expires: row.expires }))
  }
  function read(grant, p, now) {
    if (grant.role === 'admin')
      return { role: grant.role, actor: grant.actor, project: p, links: list(now) }
    if (grant.role === 'desk') return { role: grant.role, actor: grant.actor, project: p }
    return scopedView(p, grant, now)
  }
  function issue(p, input, now) {
    const role = oneOf(input.role, ['intake', 'desk', 'worker'], '入口权限')
    const expires = now + integer(input.hours, '有效小时', 1, 168) * 3600000
    const actor = label(input.actor, '值班代号', 32)
    const batch = batchOf(p, input.batchId)
    const area = role === 'worker' ? label(input.area, '分组') : ''
    if (role === 'worker') ensure(summary(p, batch).areas.includes(area), 'AREA', '请选择现有分组')
    const links = list(now)
    ensure(links.length < 200, 'LIMIT', '同时生效的入口最多 200 个')
    ensure(
      actor !== '项目管理员' && !links.some((g) => g.actor === actor),
      'DUPLICATE',
      '该值班代号已使用，请先撤销旧入口',
    )
    const scope = { role, actor, area, projectId: p.id, batchId: batch.id }
    const secret = random()
    db.prepare('INSERT INTO links(digest,scope,expires,enabled) VALUES(?,?,?,1)').run(
      hash(secret),
      JSON.stringify(scope),
      expires,
    )
    return { secret }
  }
  function operate(key, body) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const now = clock()
      const grant = authorize(key, now)
      let project = fetchProject(),
        result = {}
      keys(body, ['op', 'requestId', 'revision', 'data'], '操作')
      oneOf(body.op, ['view', 'install', 'apply', 'issue', 'revoke'], '请求')
      const admin = grant.role === 'admin'
      if (body.op === 'install') {
        ensure(admin, 'ACCESS', '需要本机管理员')
        ensure(!project, 'EXISTS', '当前部署已有项目，不能直接覆盖')
        const input = restore(body.data)
        ensure(!input.sample, 'SAMPLE', '请使用正式项目，虚构样例不能转为协作数据')
        project = input
        persist(project)
      } else if (body.op !== 'view') {
        ensure(project, 'PROJECT', '请先由管理员迁入一个项目')
        if (body.op === 'issue' || body.op === 'revoke') {
          ensure(admin, 'ACCESS', '仅管理员可以管理协作入口')
          if (body.op === 'issue') result = issue(project, body.data, now)
          else {
            const id = integer(body.data?.id, '入口编号', 1, Number.MAX_SAFE_INTEGER)
            db.prepare('UPDATE links SET enabled=0 WHERE id=?').run(id)
          }
        } else {
          const requestId = body.requestId
          ensure(
            typeof requestId === 'string' && /^[\w-]{8,80}$/.test(requestId),
            'REQUEST',
            '操作编号无效',
          )
          const digest = hash(JSON.stringify(body))
          const previous = db
            .prepare('SELECT digest,result FROM receipts WHERE link=? AND requestId=?')
            .get(grant.id, requestId)
          if (previous) {
            ensure(timingSafeEqual(previous.digest, digest), 'REPLAY', '操作编号已用于其他请求')
            result = { ...JSON.parse(previous.result), replayed: true }
          } else {
            ensure(
              grant.role === 'intake' || body.revision === project.revision,
              'STALE',
              '项目已更新。请先刷新，核对最新记录后重试',
            )
            const ctx = {
              now,
              actor: grant.actor,
              pick: (n) => randomInt(n),
              code: () => 'R' + randomBytes(6).toString('hex').toUpperCase(),
            }
            if (admin || grant.role === 'desk') {
              ensure(body.data?.type !== 'submit', 'ACCESS', '请使用人工登记')
              if (!admin)
                ensure(
                  !['configure', 'batch', 'allocate', 'brand', 'correctAttendance'].includes(
                    body.data?.type,
                  ),
                  'ACCESS',
                  '本操作需要管理员权限',
                )
              project = change(project, body.data, ctx)
            } else {
              const response = scopedChange(project, grant, body.data, ctx)
              project = response.project
              result = response.result
            }
            persist(project)
            db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(
              grant.id,
              requestId,
              digest,
              JSON.stringify(result),
            )
          }
        }
      }
      const view = read(grant, project, now)
      db.exec('COMMIT')
      return { view, result }
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  return { operate, close: () => db.close(), role: (key) => authorize(key, clock()).role }
}
module.exports = { store, random }
