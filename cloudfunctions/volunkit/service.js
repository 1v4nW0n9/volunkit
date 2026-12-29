// The build bundles the shared, dependency-free policy code into the function.
const { createHash, randomBytes, randomInt } = require('node:crypto')
const { RuleError, ensure } = require('../../core/validate')
const { emptyState } = require('../../core/engine')
const { request } = require('../../core/request')

const MAX_BYTES = 800 * 1024
const COLLECTION = 'volunkit'
const sizeOf = (data) => Buffer.byteLength(JSON.stringify(data))

function accountId(appId, openId) {
  // WeChat identifiers never go into the response or the application document.
  return (
    'u' +
    createHash('sha256')
      .update(appId + ':' + openId)
      .digest('hex')
      .slice(0, 32)
  )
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
        if (admin && reply.view) {
          const bytes = sizeOf({ appId, state })
          reply.view.storage = {
            usedKiB: Math.ceil(bytes / 1024),
            limitKiB: MAX_BYTES / 1024,
            warning: bytes >= MAX_BYTES * 0.7,
          }
        }
        return reply
      }
      const context = () => ({
        actorId,
        admin,
        config,
        now: clock(),
        token: () => randomBytes(24).toString('hex'),
        code: () => String(randomInt(100000, 1000000)),
      })
      const doc = (source) => source.collection(COLLECTION).doc('deployment')
      const load = async (ref) => {
        const { data } = await ref.get()
        if (data === null) return emptyState(config.team.key)
        ensure(data && data.appId === appId && data.state, 'DEPLOYMENT', '请检查云环境及应用绑定')
        return data.state
      }
      if (
        input &&
        ['view', 'report', 'projectExport', 'workspaceView', 'workspaceExport'].includes(input.type)
      ) {
        const state = await load(doc(db))
        return withUsage(state, request(state, context(), input).reply)
      }
      // Capacity, qualification changes, check-in attempts and the ledger share one
      // transaction boundary. The callback can be retried, so it has no external effects.
      return await db.runTransaction(async (tx) => {
        const ref = doc(tx)
        const current = await load(ref)
        const { state, reply } = request(current, context(), input)
        if (state !== current) {
          const data = { appId, state }
          ensure(sizeOf(data) <= MAX_BYTES, 'LIMIT', '试点存储已达上限，请联系维护人备份并迁移')
          await ref.set({ data })
        }
        return withUsage(state, reply)
      })
    } catch (error) {
      if (error instanceof RuleError) return { ok: false, code: error.code, message: error.message }
      // SDK errors can include credentials, OpenIDs or document contents.
      return { ok: false, code: 'STORAGE', message: '云端暂不可用，请核对云环境或稍后刷新重试' }
    }
  }
}

module.exports = { handler, accountId, MAX_BYTES, COLLECTION }
