const { present, palette, createForm } = require('./present')

function connect(site) {
  wx.cloud.init({ env: site.envId })
  return {
    async call(input) {
      const data = { ...input }
      if (!['view', 'report', 'projectExport', 'workspaceView', 'workspaceExport'].includes(data.type)) {
        data.requestId = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 13)
      }
      // Only retry a transport failure. A domain rejection is a valid response.
      // Reuse the same request ID even when the first reply was lost after commit.
      const send = () => wx.cloud.callFunction({ name: 'volunkit', data })
      try {
        return (await send()).result
      } catch {
        return (await send()).result
      }
    },
  }
}
module.exports = { connect, present, palette, createForm }
