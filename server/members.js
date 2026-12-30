// High entropy, opaque credentials. Persist only digests. Every session joins
// its current grant on every request, even on a retry or a lightweight poll.
const { randomBytes, createHash, timingSafeEqual } = require('node:crypto')
const { ensure, keys, integer } = require('../core/validate')
const { label } = require('../core/service')
const { MAX_INTAKE } = require('./intake')
const { normalize } = require('../core/work/plan')
const { involved } = require('../core/work/fulfillment')
const { grantScope, roles, personal } = require('../core/work/access')

const random = () => randomBytes(32).toString('base64url')
const hash = (value) => createHash('sha256').update(value).digest()
const hour = 3600000
const admin = { id: 0, role: 'admin', actor: '项目管理员' }
const denied = '入口无效、已过期或已撤销，请联系管理员'
const validId = (id) => integer(id, '入口编号', 1, Number.MAX_SAFE_INTEGER)
const parse = (row) => ({ id: row.id, kind: 'link', ...JSON.parse(row.scope), expires: row.expires })
function registry(db, adminKey) {
  ensure(typeof adminKey === 'string' && /^[\w-]{43}$/.test(adminKey), 'KEY', '本机管理员凭据格式错误')
  const adminHash = hash(adminKey)
  db.exec(`
    CREATE TABLE IF NOT EXISTS links(id INTEGER PRIMARY KEY, digest BLOB NOT NULL UNIQUE,
      scope TEXT NOT NULL, expires INTEGER NOT NULL, enabled INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(digest BLOB PRIMARY KEY, link INTEGER NOT NULL,
      binding BLOB NOT NULL, expires INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS userSessions ON sessions(link);
    CREATE TABLE IF NOT EXISTS security(id INTEGER PRIMARY KEY, at INTEGER NOT NULL,
      actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL);
  `)
  function log(now, actor, action, detail = '') {
    db.prepare('INSERT INTO security(at,actor,action,detail) VALUES(?,?,?,?)').run(
      now,
      actor,
      action,
      detail,
    )
  }
  function events() {
    return db.prepare('SELECT id,at,actor,action,detail FROM security ORDER BY id DESC LIMIT 100').all()
  }
  function authorize(key, now) {
    ensure(typeof key === 'string' && /^[\w-]{43}$/.test(key), 'AUTH', '请使用有效的团队入口')
    const digest = hash(key)
    if (timingSafeEqual(digest, adminHash)) return { ...admin, auth: 'key', digest }
    const session = db.prepare('SELECT * FROM sessions WHERE digest=? AND expires>?').get(digest, now)
    if (session?.link === 0) {
      ensure(timingSafeEqual(session.binding, adminHash), 'AUTH', denied)
      return { ...admin, auth: 'session', digest }
    }
    const link = session
      ? db.prepare('SELECT * FROM links WHERE id=? AND enabled=1 AND expires>?').get(session.link, now)
      : db.prepare('SELECT * FROM links WHERE digest=? AND enabled=1 AND expires>?').get(digest, now)
    ensure(link && (!session || timingSafeEqual(session.binding, link.digest)), 'AUTH', denied)
    const grant = parse(link)
    ensure(
      !personal.includes(grant.role) || grant.kind !== 'link',
      'AUTH',
      '该岗位需使用个人成员邀请，请联系管理员',
    )
    return { ...grant, digest, auth: session ? 'session' : grant.kind === 'member' ? 'key' : grant.kind }
  }
  function list(now) {
    return db
      .prepare(
        `SELECT l.id,l.scope,l.expires,
    (SELECT COUNT(*) FROM sessions s WHERE s.link=l.id AND s.expires>?) AS devices
    FROM links l WHERE l.enabled=1 AND l.expires>? ORDER BY l.id DESC`,
      )
      .all(now, now)
      .map((row) => ({ ...parse(row), devices: row.devices }))
  }
  function signIn(grant, now) {
    ensure(grant.auth === 'key', 'AUTH', '请使用个人登录码或管理员凭据登录')
    const secret = random()
    const expires = Math.min(now + 8 * hour, grant.expires ?? Infinity)
    db.prepare('DELETE FROM sessions WHERE expires<=?').run(now)
    db.prepare('INSERT INTO sessions VALUES(?,?,?,?)').run(hash(secret), grant.id, grant.digest, expires)
    log(now, grant.actor, '登录')
    return { session: secret, expires }
  }
  function logout(grant, now) {
    if (grant.auth === 'session') {
      db.prepare('DELETE FROM sessions WHERE digest=?').run(grant.digest)
      log(now, grant.actor, '退出设备')
    }
  }
  function update(id, scope, expires, secret) {
    db.prepare('DELETE FROM sessions WHERE link=?').run(id)
    db.prepare('UPDATE links SET scope=?,expires=?,digest=COALESCE(?,digest) WHERE id=?').run(
      JSON.stringify(scope),
      expires,
      secret ? hash(secret) : null,
      id,
    )
  }
  function activate(grant, now) {
    ensure(grant.auth === 'invite', 'ACCESS', '请使用一次性邀请')
    const { role, actor, area, projectId, batchId, days } = grant
    const secret = random()
    const expires = grant.ceiling ?? now + days * 24 * hour
    update(
      grant.id,
      { role, actor, area, projectId, batchId, kind: 'member', epoch: grant.epoch || 0 },
      expires,
      secret,
    )
    log(now, actor, '领取个人登录码', '入口 ' + grant.id)
    return { secret, ...signIn({ ...grant, auth: 'key', digest: hash(secret), expires }, now) }
  }
  function describe(g) {
    return [g.actor, roles[g.role], '批次 ' + g.batchId, g.area].filter(Boolean).join(' · ')
  }
  function issue(project, input, now) {
    keys(
      input,
      ['role', 'batchId', 'area', 'actor', 'hours', 'days', 'member', 'bind', 'intakeLimit'],
      '协作授权',
    )
    const scope = grantScope(project, input.role, input.batchId, input.area)
    const actor = label(input.actor, '值班代号', 32)
    const hours = integer(input.hours, '有效小时', 1, 168)
    const teammate = input.member === true
    ensure(!teammate || scope.role !== 'intake', 'ACCESS', '自主登记请使用公开登记链接')
    ensure(teammate || !personal.includes(scope.role), 'ACCESS', '请为此岗位发放个人成员邀请')
    const expires = now + hours * hour
    const links = list(now)
    ensure(links.length < 200, 'LIMIT', '同时生效的入口最多 200 个')
    const used = (g) => g.projectId === project.id && normalize(g.actor) === normalize(actor)
    ensure(
      normalize(actor) !== normalize(admin.actor) && !links.some(used),
      'DUPLICATE',
      '该代号正在使用，请先核对入口',
    )
    const inherited =
      db
        .prepare('SELECT id,scope FROM links')
        .all()
        .some((row) => used(parse(row))) ||
      project.batches.some((b) =>
        b.demands.some((row) => involved(row, actor) || normalize(row.task.owner) === normalize(actor)),
      )
    ensure(
      !inherited || input.bind === true,
      'BIND',
      '该代号存在历史授权或已有任务，请核实本人身份并确认接续',
    )
    const grant = {
      ...scope,
      actor,
      kind: teammate ? 'invite' : 'link',
      ...(scope.role === 'intake'
        ? { intakeLimit: integer(input.intakeLimit ?? MAX_INTAKE, '入口总量', 1, MAX_INTAKE) }
        : {}),
      ...(teammate ? { days: integer(input.days, '成员有效天数', 1, 365) } : {}),
    }
    const secret = random()
    const { lastInsertRowid } = db
      .prepare('INSERT INTO links(digest,scope,expires,enabled) VALUES(?,?,?,1)')
      .run(hash(secret), JSON.stringify(grant), expires)
    log(
      now,
      admin.actor,
      teammate ? '邀请成员' : '生成临时入口',
      describe(grant) + (inherited ? ' · 确认接续' : ''),
    )
    return { secret, id: Number(lastInsertRowid) }
  }
  function manage(project, op, input, now) {
    keys(input, op === 'revise' ? ['id', 'batchId', 'area', 'role'] : ['id'], '成员管理')
    const id = validId(input.id)
    const row = db.prepare('SELECT * FROM links WHERE id=? AND enabled=1 AND expires>?').get(id, now)
    ensure(row, 'STALE', '此入口已过期或撤销，请刷新')
    const g = parse(row)
    if (op === 'revoke') {
      db.prepare('UPDATE links SET enabled=0 WHERE id=?').run(id)
      db.prepare('DELETE FROM sessions WHERE link=?').run(id)
      log(now, admin.actor, '撤销入口', describe(g))
      return {}
    }
    ensure(g.kind === 'member', 'ACCESS', '临时入口或未领取邀请请撤销后重新生成')
    if (op === 'revise') {
      ensure(input.role !== 'intake', 'ACCESS', '请重新创建登记入口')
      const scope = {
        ...grantScope(project, input.role, input.batchId, input.area),
        actor: g.actor,
        kind: 'member',
        epoch: (g.epoch || 0) + 1,
      }
      update(id, scope, g.expires)
      log(now, admin.actor, '调整权限并退出所有设备', describe(g) + ' → ' + describe(scope))
      return {}
    }
    const secret = random()
    const { actor, area, role, batchId, projectId } = g
    update(
      id,
      {
        actor,
        area,
        role,
        batchId,
        projectId,
        kind: 'invite',
        epoch: g.epoch || 0,
        days: Math.max(1, Math.floor((g.expires - now) / (24 * hour))),
        ceiling: g.expires,
      },
      Math.min(g.expires, now + 24 * hour),
      secret,
    )
    log(now, admin.actor, '重发邀请并退出所有设备', describe(g))
    return { secret }
  }
  function revokeAll() {
    db.exec('UPDATE links SET enabled=0; DELETE FROM sessions WHERE link<>0;')
  }
  return { authorize, list, log, events, signIn, logout, activate, issue, manage, revokeAll }
}
module.exports = { registry, random, hash }
