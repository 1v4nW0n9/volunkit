// The build bundles the shared, dependency-free policy code into the function.
const { randomBytes, randomInt } = require('node:crypto')
const { RuleError, ensure } = require('../../core/validate')
const { emptyState } = require('../../core/engine')
const { request } = require('../../core/request')

const { readOnly } = require('../../core/operations')
const {
  sha256,
  ref,
  expand,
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

function handler({ db, appId, config, getContext, adminIds, clock = Date.now }) {
  return async function main(input) {
    try {
      const { APPID, OPENID } = getContext()
      ensure(
        APPID && APPID === appId && typeof OPENID === 'string' && OPENID.length > 0,
        'AUTH',
        '请从本小程序重新进入',
      )
      const actorId = accountId(APPID, OPENID)
      const admin = adminIds.includes(actorId)
      const withUsage = (state, reply) => {
        if (admin && reply.view) reply.view.storage = usage(appId, state)
        if (admin && reply.workspace) reply.workspace.storage = usage(appId, state)
        return reply
      }
      const context = () => ({
        actorId,
        admin,
        config,
        now: clock(),
        sha256,
        token: () => randomBytes(24).toString('hex'),
        code: () => String(randomInt(100000, 1000000)),
      })
      const workspace = typeof input?.type === 'string' && input.type.startsWith('workspace')
      if (admin && ['workspacePreview', 'workspaceInstall'].includes(input?.type))
        ensure(
          sizeOf(input) <= PROJECT_LIMIT + 64 * 1024 &&
            sizeOf(input.project?.project || input.project || null) <= PROJECT_LIMIT,
          'LIMIT',
          '协作项目超过 2 MiB，请继续使用独立网页或离线工具',
        )
      const load = async (source) => {
        const { data } = await ref(source).get()
        if (data === null) return emptyState(config.team.key)
        ensure(data && data.appId === appId && data.state, 'DEPLOYMENT', '请检查云环境及应用绑定')
        return data.state
      }
      const hydrate = async (source, stored) => {
        if (!workspace) return stored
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
        return expand(source, appId, snapshot(stored))
      }
      if (readOnly(input?.type)) {
        const stored = await load(db)
        const state = await hydrate(db, stored)
        return withUsage(stored, request(state, context(), input).reply)
      }
      // Capacity, qualification changes, check-in attempts and the ledger share one
      // transaction boundary. The callback can be retried, so it has no external effects.
      return await db.runTransaction(async (tx) => {
        const stored = await load(tx)
        const current = await hydrate(tx, stored)
        const { state, reply } = request(current, context(), input)
        const latest = state !== current ? await save(tx, appId, stored, state) : stored
        return withUsage(latest, reply)
      })
    } catch (error) {
      if (error instanceof RuleError) return { ok: false, code: error.code, message: error.message }
      // SDK errors can include credentials, OpenIDs or document contents.
      return { ok: false, code: 'STORAGE', message: '云端暂不可用，请核对云环境或稍后刷新重试' }
    }
  }
}

module.exports = { handler, accountId, MAX_BYTES, PROJECT_LIMIT, COLLECTION }
