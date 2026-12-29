const cloud = require('wx-server-sdk')
const { handler } = require('./service')
const { appId, config } = require('./deployment.json')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
const invoke = handler({
  db: cloud.database({ throwOnNotFound: false }),
  appId,
  config,
  getContext: () => cloud.getWXContext(),
  adminIds: (process.env.VOLUNKIT_ADMINS || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean),
})

// Some base library versions append userInfo. Never use it to authenticate.
exports.main = async (event) => {
  const input = { ...event }
  delete input.userInfo
  return invoke(input)
}
