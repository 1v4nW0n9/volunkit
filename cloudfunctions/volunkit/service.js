// The build bundles the shared, dependency-free policy code into the function.
const { randomBytes, randomInt } = require('node:crypto')
const { RuleError, ensure } = require('../../core/validate')
const { emptyState } = require('../../core/engine')
const { request, operations } = require('../../core/request')
const { diagnostic } = require('../../core/diagnostics')

const { files } = require('./transport')
const { actorFor, checkTeam } = require('../../core/organization/authority')
const { requireSteward } = require('../../core/organization/governance')
const archive = require('../../core/archive')
const { readOnly } = require('../../core/operations')
const {
  sha256,
  ref,
  expand,
  expandArchive,
  expandLog,
  save,
  usage,
  snapshot,
  MAX_BYTES,
  PROJECT_LIMIT,
  COLLECTION,
  sizeOf,
} = require('./storage')

function accountId(appId, openId) {
  // WeChat identifiers never go into the response or the application document.
  return 'u' + sha256(appId + ':' + openId).slice(0, 32)
}

const busy = () => new RuleError('BUSY', '当前操作较多，请稍后刷新核对进度')
async function writeTransaction(db, work) {
  const started = Date.now()
  for (let round = 0; ; round++) {
    try {
      // The pinned SDK accepts a *retry* count as argument two. Delay only
      // after it releases the transaction, never inside a snapshot.
      return await db.runTransaction(work, 4)
    } catch (error) {
      if (
        error?.code !== 'DATABASE_TRANSACTION_CONFLICT' &&
        error?.errCode !== 'DATABASE_TRANSACTION_CONFLICT'
      )
        throw error
      if (round >= 1 || Date.now() - started > 6000) throw busy()
      await new Promise((resolve) => setTimeout(resolve, randomInt(25, 151)))
    }
  }
}
async function consistentRead(db, load, hydrate) {
  let stored = await load(db)
  for (let attempt = 0; ; attempt++) {
    try {
      return { stored, state: await hydrate(db, stored) }
    } catch (error) {
      if (!(error instanceof RuleError) || error.code !== 'STORAGE') throw error
      const latest = await load(db)
      // A stable snapshot with bad bytes is a real storage problem. Never
      // suppress it or combine an old authorization with newer chunks.
      if (
        latest.revision === stored.revision &&
        latest.workspace?.project?.digest === stored.workspace?.project?.digest
      )
        throw error
      if (attempt >= 2) throw busy()
      stored = latest
    }
  }
}
function handler({
  db,
  appId,
  config,
  getContext,
  adminIds = [],
  bootstrap = '',
  managed = false,
  recovery = null,
  clock = Date.now,
  log = console.error,
}) {
  return async function main(input) {
    try {
      const { APPID, OPENID } = getContext()
      ensure(
        APPID && APPID === appId && typeof OPENID === 'string' && OPENID.length > 0,
        'AUTH',
        '请从本小程序重新进入',
      )
      const actorId = accountId(APPID, OPENID)
      const base = { actorId, config, appId, managed, bootstrap, legacyAdmins: adminIds }
      function context(state, stagedFile = null) {
        const now = clock()
        const legacy = !state.organization && adminIds.includes(actorId)
        const user = actorFor(state, { ...base, now, admin: legacy })
        const nominated =
          recovery?.to === actorId &&
          recovery?.from === state.organization?.steward &&
          recovery?.version === state.organization?.version &&
          recovery?.teamKey === config.team.key &&
          recovery?.appId === appId &&
          recovery?.expires > now &&
          recovery?.expires <= now + 3600000
        return {
          ...base,
          now,
          admin: user.admin,
          activePositions: (user.positions || []).slice().sort().join(','),
          superAdmin: user.superAdmin,
          staged: stagedFile,
          recovery: nominated ? recovery : null,
          sha256,
          token: () => randomBytes(24).toString('hex'),
          code: () => String(randomInt(100000, 1000000)),
        }
      }
      const load = async (source) => {
        const { data } = await ref(source).get()
        if (data === null) {
          ensure(!managed, 'DEPLOYMENT', '缺少已初始化的组织记录，请维护人核对备份')
          return emptyState(config.team.key)
        }
        ensure(data && data.appId === appId && data.state, 'DEPLOYMENT', '请检查云环境及应用绑定')
        checkTeam(data.state, base)
        return data.state
      }
      // File operations can return before request(). Bind every temporary
      // chunk to this authorization generation, including early returns.
      const fileRequest =
        input?.parts === true ||
        ['fileUpload', 'fileDownload', 'fileDiscard', 'workspacePreview', 'workspaceInstall'].includes(
          input?.type,
        )
      const initial = fileRequest ? await load(db) : null
      const authorityVersion = initial?.organization?.version || 0
      const authority = initial ? context(initial) : null
      const prepare = files({
        db,
        appId,
        actorId,
        admin: authority?.admin || false,
        activePositions: authority?.activePositions || '',
        authorityVersion,
        clock,
        load,
        diagnose: (error) => diagnostic(log, error, 'fileDiscard', ['fileDiscard'], 'STORAGE'),
      })
      const { command, staged, reply, finish } = await prepare(input)
      if (reply) return reply
      input = command
      const withUsage = (state, reply) => {
        const { admin } = context(state)
        if (admin && reply.catalog) reply.catalog.storage = usage(appId, state)
        if (admin && reply.view) reply.view.storage = usage(appId, state)
        if (admin && reply.workspace) reply.workspace.storage = usage(appId, state)
        return reply
      }
      const workspace = typeof input?.type === 'string' && input.type.startsWith('workspace')
      if (
        ['workspacePreview', 'workspaceInstall'].includes(input?.type) &&
        initial &&
        context(initial).admin
      )
        ensure(
          sizeOf(input) <= PROJECT_LIMIT + 64 * 1024 &&
            sizeOf(input.project?.project || input.project || null) <= PROJECT_LIMIT,
          'LIMIT',
          '协作项目超过 2 MiB，请继续使用独立网页或离线工具',
        )
      const hydrate = async (source, stored) => {
        const { admin, superAdmin, activePositions } = context(stored)
        if (initial)
          ensure(
            authorityVersion === (stored.organization?.version || 0) &&
              authority.activePositions === activePositions,
            'STALE',
            '权限已变更，请重新选择文件',
          )
        if (input?.type === 'opsLog') {
          requireSteward({ superAdmin })
          return expandLog(source, appId, stored, input.page)
        }
        if (['opsView', 'opsPreview'].includes(input?.type)) return stored
        if (archive.operations.includes(input?.type)) {
          ensure(admin, 'FORBIDDEN', '仅管理员可以查阅或整理活动档案')
          const state = snapshot(stored)
          if (!readOnly(input.type)) await expand(source, appId, state, ['audit', 'records'])
          if (['restoreEvent', 'archiveView', 'archiveExport'].includes(input.type))
            await expandArchive(source, appId, state, input.eventId)
          return state
        }
        const slots = []
        if (!readOnly(input?.type) || (input.type === 'workspaceView' && admin)) slots.push('audit')
        if (input?.type === 'view' && ['event', 'compose', 'members'].includes(input.screen?.kind))
          return snapshot(stored)
        if (!workspace) {
          if (input?.type !== 'projectExport') slots.push('records')
          if (!['projectExport', 'report'].includes(input?.type)) slots.push('messages')
          return expand(source, appId, snapshot(stored), slots)
        }
        if (!admin) {
          ensure(
            ['workspaceView', 'workspaceAct'].includes(input.type),
            'FORBIDDEN',
            '需要项目管理员权限',
          )
          ensure(
            stored.workspace?.grants.some(
              (g) => g.userId === actorId && g.enabled && (!g.expires || clock() < g.expires),
            ),
            'FORBIDDEN',
            '请联系项目管理员分配任务范围',
          )
        }
        slots.push('live')
        if (input.type === 'workspaceUndo') slots.push('undo')
        return expand(source, appId, snapshot(stored), slots)
      }
      if (readOnly(input?.type)) {
        const { stored, state } = await consistentRead(db, load, hydrate)
        const result = withUsage(stored, request(state, context(stored), input).reply)
        if (stored.organization && (context(stored).admin || input?.type?.startsWith('ops') || finish)) {
          const latest = await load(db)
          ensure(
            latest.organization?.version === stored.organization.version,
            'STALE',
            '组织权限已更新，请重新进入',
          )
        }
        return finish ? await finish(result, stored.revision) : result
      }
      // Capacity, qualification changes, check-in attempts and the ledger share one
      // transaction boundary. The callback can be retried, so it has no external effects.
      const result = await writeTransaction(db, async (tx) => {
        const stored = await load(tx)
        const current = await hydrate(tx, stored)
        const { state, reply } = request(current, context(stored, staged), input)
        const latest = state !== current ? await save(tx, appId, stored, state, input.type) : stored
        return withUsage(latest, reply)
      })
      return finish ? await finish(result) : result
    } catch (error) {
      if (!(error instanceof RuleError) || ['BUSY', 'STORAGE'].includes(error.code))
        diagnostic(
          log,
          error,
          input?.type,
          [...operations, 'fileUpload', 'fileDownload', 'fileDiscard'],
          'STORAGE',
        )
      if (error instanceof RuleError) return { ok: false, code: error.code, message: error.message }
      // SDK errors can include credentials, OpenIDs or document contents.
      return { ok: false, code: 'STORAGE', message: '云端暂不可用，请核对云环境或稍后刷新重试' }
    }
  }
}

module.exports = { handler, accountId, MAX_BYTES, PROJECT_LIMIT, COLLECTION }
