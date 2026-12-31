const { localSession } = require('../demo/local')
const { present, palette, createForm } = require('./present')

function connect(site) {
  const session = localSession(site.config, {
    get: (key) => wx.getStorageSync(key),
    set: (key, value) => wx.setStorageSync(key, value),
  })
  return { ...session, call: async (input) => session.call(input) }
}

module.exports = {
  needsOpsVersion: require('../core/operations').needsOpsVersion,
  ...require('./submission'),
  formWarning: require('../core/coverage').formWarning,
  organization: require('./organization'),
  connect,
  present,
  palette,
  createForm,
}
