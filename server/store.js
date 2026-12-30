// One team per instance. Authorization, idempotency, domain writes, cutover
// and revocation commit together. Existing 0.3 tables are kept in place.
const { DatabaseSync } = require('node:sqlite')
const { randomBytes, randomInt, timingSafeEqual } = require('node:crypto')
const { ensure, keys, oneOf, object } = require('../core/validate')
const { restore } = require('../core/work/portable')
const { projects } = require('./projects')
const { delta } = require('../core/work/delta')
const { reports } = require('../core/work/inspect')
const { change } = require('../core/work/project')
const { scopedView, scopedChange } = require('../core/work/access')
const { effect, checkRevision, WINDOW } = require('../core/work/concurrency')
const transfer = require('../core/work/transfer')
const { registry, random, hash } = require('./members')
const { intakeBudget } = require('./intake')
const { RuleError } = require('../core/validate')
const { authorizeHandover } = require('../core/work/dispatch')

const sha256 = (value) => hash(value).toString('hex')
const manage = ['issue', 'revoke', 'revise', 'reset']
const moving = ['install', 'preflight', 'pause', 'download', 'resume', 'rollback']
const ops = ['view', 'sync', 'signin', 'activate', 'logout', 'apply', ...manage, ...moving]

function readJSON(value) {
  if (typeof value !== 'string') throw new Error('Stored JSON must be text')
  return JSON.parse(value)
}
function store(file, adminKey, clock = Date.now) {
  const db = new DatabaseSync(file)
  db.exec(`
    PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS workspace(id INTEGER PRIMARY KEY CHECK(id=1), data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts(link INTEGER NOT NULL, requestId TEXT NOT NULL,
      digest BLOB NOT NULL, result TEXT NOT NULL, PRIMARY KEY(link,requestId));
    CREATE TABLE IF NOT EXISTS control(id INTEGER PRIMARY KEY CHECK(id=1),
      cursor INTEGER NOT NULL, travel TEXT NOT NULL, undo TEXT);
    INSERT OR IGNORE INTO control VALUES(1,1,'{"trail":[],"pending":null}',NULL);
    CREATE TABLE IF NOT EXISTS received(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS recent(revision INTEGER PRIMARY KEY, target TEXT NOT NULL);
  `)
  const members = registry(db, adminKey)
  const charge = intakeBudget(db)
  const snapshots = projects(db)
  const { read: fetchProject, persist } = snapshots
  function history() {
    return db
      .prepare('SELECT target FROM recent ORDER BY revision')
      .all()
      .map((row) => readJSON(row.target))
  }
  const saveTravel = (travel, undo = null) =>
    db
      .prepare('UPDATE control SET travel=?,undo=?')
      .run(JSON.stringify({ ...travel, since: version() + 1 }), undo)
  const version = () => Number(db.prepare('SELECT cursor FROM control').get().cursor)
  const permissionsChanged = () =>
    db.exec("UPDATE control SET travel=json_set(travel,'$.accessSince',cursor+1)")
  const activate = () => db.exec('UPDATE control SET undo=NULL WHERE undo IS NOT NULL')
  const travelState = () => {
    const row = db.prepare('SELECT travel,undo IS NOT NULL AS canUndo FROM control').get()
    return { ...readJSON(row.travel), canUndo: !!row.canUndo }
  }
  fetchProject()

  function view(grant, p, now, baseline, reportFor) {
    if (grant.role === 'admin') {
      const travel = travelState()
      const change = baseline ? delta(p, baseline, travel, version(), history()) : null
      return {
        role: 'admin',
        asOf: now,
        actor: grant.actor,
        ...(change ? { delta: change } : { project: p }),
        links: members.list(now),
        events: members.events(),
        travel,
      }
    }
    if (grant.auth === 'invite')
      return {
        role: 'invite',
        actor: grant.actor,
        permission: grant.role,
        team: p.team,
        batchId: grant.batchId,
        area: grant.area,
        expires: grant.expires,
        days: grant.days,
        ceiling: grant.ceiling,
      }
    return scopedView(p, grant, now, reportFor)
  }
  function apply(grant, body, now, project, reportFor) {
    ensure(grant.role !== 'observer', 'ACCESS', '观察员只能查看进度汇总')
    const requestId = body.requestId
    ensure(typeof requestId === 'string' && /^[\w-]{8,80}$/.test(requestId), 'REQUEST', '操作编号无效')
    // Keep 0.3 receipts readable. Never acknowledge an operation from an
    // earlier assignment as a successful retry for a different scope.
    const digest = hash(JSON.stringify(grant.epoch ? [grant.epoch, body] : body))
    const previous = db
      .prepare('SELECT digest,result FROM receipts WHERE link=? AND requestId=?')
      .get(grant.id, requestId)
    if (previous) {
      ensure(
        previous.digest instanceof Uint8Array &&
          previous.digest.length === digest.length &&
          timingSafeEqual(previous.digest, digest),
        'REPLAY',
        '操作编号已用于其他请求',
      )
      return { project, result: { ...readJSON(previous.result), replayed: true } }
    }
    /** @type {{imported?:{added:number,unchanged:number,conflicts:number}}} */
    const stats = {}
    const encoded = new WeakMap()
    const ctx = {
      now,
      reportFor,
      imported: (summary) => {
        stats.imported = summary
      },
      encoded: (project, json) => {
        encoded.set(project, json)
      },
      actor: grant.actor,
      pick: (n) => randomInt(n),
      code: () => 'R' + randomBytes(6).toString('hex').toUpperCase(),
    }
    const recent = body.revision !== project.revision && grant.role !== 'intake' ? history() : []
    checkRevision(project, grant, body.revision, body.data, recent)
    let result = {}
    if (grant.role === 'admin') {
      ensure(body.data.type !== 'confirmOpening', 'ACCESS', '请使用个人成员身份确认开放')
      ensure(body.data.type !== 'submit', 'ACCESS', '请使用人工登记')
      if (body.data.type === 'handover') authorizeHandover(body.data, members.list(now), now)
      project = change(project, body.data, ctx)
    } else {
      const updated = scopedChange(project, grant, body.data, ctx)
      project = updated.project
      result = updated.result
    }
    if (stats.imported) {
      Object.assign(result, stats)
      if (!stats.imported.added) return { project, result: { ...result, noChange: true } }
    }
    activate()
    persist(project, encoded.get(project))
    const target = effect(grant, body.data, project.revision)
    db.prepare('INSERT INTO recent VALUES(?,?)').run(project.revision, JSON.stringify(target))
    db.prepare('DELETE FROM recent WHERE revision<=?').run(project.revision - WINDOW)
    db.prepare('INSERT INTO receipts VALUES(?,?,?,?)').run(
      grant.id,
      requestId,
      digest,
      JSON.stringify(result),
    )
    return { project, result }
  }
  function migrate(project, travel, body, now, actor) {
    const { pending, trail } = travel
    const { op, data, revision } = body
    const log = (action, ref) => members.log(now, actor, action, ref)
    if (op === 'install' || op === 'preflight') {
      ensure(!project || pending, 'EXISTS', '当前部署已有项目，不能直接覆盖')
      const payload =
        data?.format === transfer.FORMAT
          ? transfer.read(data, sha256)
          : { project: restore(data), history: [] }
      const next = transfer.receive(payload, 'web', project, travel)
      const last = payload.history.at(-1)
      if (last)
        ensure(
          !db.prepare('SELECT id FROM received WHERE id=?').get(last.id),
          'REPLAY',
          '本次交接已经接收',
        )
      if (op === 'preflight') return { manifest: transfer.manifest(next.project), last }
      if (last) db.prepare('INSERT INTO received VALUES(?,?)').run(last.id, now)
      members.revokeAll()
      db.exec('DELETE FROM receipts; DELETE FROM recent')
      saveTravel(
        next.travel,
        JSON.stringify({ project, travel: { pending, trail }, received: last?.id }),
      )
      persist(next.project)
      log(project ? '接回项目' : '启用项目', last?.id || '从项目备份启用')
      return {}
    }
    ensure(project, 'PROJECT', '请先启用项目')
    if (op === 'download') {
      ensure(pending, 'TRANSFER', '请先暂停写入')
      return { file: transfer.seal(transfer.outgoing(project, trail, pending), sha256) }
    }
    ensure(revision === project.revision, 'STALE', '项目已经更新，请重新核对')
    if (op === 'pause') {
      ensure(!pending, 'FROZEN', '项目已经暂停写入')
      keys(data, ['to'], '迁出')
      const hop = transfer.checkpoint(project, trail, {
        id: random(),
        from: 'web',
        to: data.to,
        at: now,
      })
      members.revokeAll()
      saveTravel({ pending: hop, trail })
      log('暂停写入并撤销全部协作权限', hop.id)
    } else if (op === 'resume') {
      ensure(pending && data?.id === pending.id, 'STALE', '迁出编号已变更，请刷新核对')
      saveTravel({ pending: null, trail })
      log('取消迁出并恢复写入', pending.id)
    } else {
      const undo = db.prepare('SELECT undo FROM control').get().undo
      ensure(undo && body.cursor === version(), 'STALE', '请刷新核对。开始工作或授权后不能回退')
      const prev = readJSON(undo)
      if (prev.received) db.prepare('DELETE FROM received WHERE id=?').run(prev.received)
      members.revokeAll()
      saveTravel(prev.travel)
      persist(prev.project)
      log('退回迁入前状态', prev.received || '项目备份')
    }
    return {}
  }
  function transaction(key, input) {
    const now = clock()
    let grant = members.authorize(key, now)
    keys(input, ['op', 'requestId', 'revision', 'data', 'cursor', 'baseline'], '操作')
    // A view refresh never changes the meaning or receipt of a write.
    const { baseline, ...body } = input
    const reportFor = reports()
    const op = oneOf(body.op, ops, '请求')
    const admin = grant.role === 'admin'
    if (baseline !== undefined) {
      ensure(admin && ['view', 'apply'].includes(op), 'ACCESS', '仅管理员可以接续项目视图')
      keys(baseline, ['id', 'revision', 'cursor'], '视图版本')
    }
    if (manage.includes(op) || moving.includes(op))
      ensure(admin, 'ACCESS', '仅管理员可以管理协作入口和迁移')
    if (grant.auth === 'invite')
      ensure(['view', 'activate', 'logout', 'sync'].includes(op), 'ACCESS', '请先领取邀请')
    if (grant.auth === 'key' && !admin) ensure(op === 'signin', 'AUTH', '请使用个人登录码登录')
    if (
      admin &&
      (manage.includes(op) || moving.includes(op) || op === 'apply') &&
      (grant.auth === 'session' || body.cursor !== undefined)
    ) {
      // The same business revision can exist before and after a rollback or
      // replacement. Never apply an old form to a different project. Only
      // permission-sensitive actions also depend on a current member list.
      const { since = 0, accessSince = 0 } = travelState()
      const permissions =
        ['reset', 'revise', 'revoke', 'pause'].includes(op) || body.data?.type === 'handover'
      ensure(
        Number.isSafeInteger(body.cursor) && body.cursor <= version() && body.cursor >= since,
        'STALE',
        '项目已切换，请刷新并核对当前项目',
      )
      if (permissions) ensure(body.cursor >= accessSince, 'STALE', '成员权限有变化，请刷新后核对')
    }
    if (op === 'sync') return { cursor: version(), ...(admin || grant.role === 'intake' ? { now } : {}) }
    if (op === 'logout') {
      members.logout(grant, now)
      return {}
    }
    let project = fetchProject(),
      result = {}
    if (op === 'activate' || op === 'signin') {
      result = op === 'activate' ? members.activate(grant, now) : members.signIn(grant, now)
      if (op === 'activate') permissionsChanged()
      grant = members.authorize(result.session, now)
    } else if (moving.includes(op)) {
      result = migrate(project, travelState(), body, now, grant.actor)
      if (op === 'download' || op === 'preflight') return { result, cursor: version() }
      project = fetchProject()
    } else if (op !== 'view') {
      ensure(project, 'PROJECT', '请先由管理员迁入一个项目')
      ensure(!travelState().pending, 'FROZEN', '项目已暂停写入，请核对迁移状态')
      object(body.data, '操作内容')
      if (manage.includes(op)) {
        result =
          op === 'issue'
            ? members.issue(project, body.data, now)
            : members.manage(project, op, body.data, now)
        permissionsChanged()
        activate()
      } else {
        const updated = apply(grant, body, now, project, reportFor)
        project = updated.project
        result = updated.result
      }
    }
    if (!['view', 'signin'].includes(op) && !result.replayed && !result.noChange)
      db.exec('UPDATE control SET cursor=cursor+1')
    return { view: view(grant, project, now, baseline, reportFor), result, cursor: version() }
  }
  function operate(key, body) {
    db.exec(['sync', 'view', 'download', 'preflight'].includes(body?.op) ? 'BEGIN' : 'BEGIN IMMEDIATE')
    let charged = false
    try {
      if (body?.op === 'apply') {
        const now = clock()
        charged = charge(members.authorize(key, now), body.requestId, now)
        if (charged) db.exec('SAVEPOINT submission')
      }
      const response = transaction(key, body)
      db.exec('COMMIT')
      snapshots.commit()
      return response
    } catch (error) {
      snapshots.abort()
      // A refused form still consumes its attempt, but cannot leave any
      // business writes behind. Internal failures roll everything back.
      db.exec(charged && error instanceof RuleError ? 'ROLLBACK TO submission; COMMIT' : 'ROLLBACK')
      throw error
    }
  }
  return { operate, close: () => db.close(), role: (key) => members.authorize(key, clock()).role }
}
module.exports = { store, random, ops }
