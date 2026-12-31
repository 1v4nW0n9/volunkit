const cloud = require('wx-server-sdk')
const { handler } = require('./service')
const { appId, config } = require('./deployment.json')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
// A deployment-side, single-use nomination, never read from event fields.
function recovery() {
  try {
    return JSON.parse(process.env.VOLUNKIT_RECOVERY || 'null')
  } catch {
    return null
  }
}
const invoke = handler({
  db: cloud.database({ throwOnNotFound: false }),
  appId,
  config,
  getContext: () => cloud.getWXContext(),
  bootstrap: (process.env.VOLUNKIT_SUPER_ADMIN || '').trim(),
  managed: process.env.VOLUNKIT_MANAGED === '1',
  recovery: recovery(),
  adminIds: (process.env.VOLUNKIT_ADMINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter((id) => /^u[a-f0-9]{32}$/.test(id)),
})

// Some base library versions append userInfo. Never use it to authenticate.
exports.main = async (event) => {
  const input = { ...event }
  delete input.userInfo
  return invoke(input)
}
