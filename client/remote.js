const { readOnly } = require('../core/operations')
const { present, palette, createForm } = require('./present')

function connect(site) {
  wx.cloud.init({ env: site.envId })
  return {
    async call(input) {
      const data = { ...input }
      if (!readOnly(data.type)) {
        data.requestId = Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 13)
      }
      // Every attempt must carry the same request ID, including a lost reply.
      let lost = false
      for (let attempt = 0; ; attempt++) {
        try {
          const { result } = await wx.cloud.callFunction({ name: 'volunkit', data })
          if (result?.code !== 'BUSY' || attempt >= 2) return result
        } catch (error) {
          if (lost || attempt >= 2) throw error
          lost = true
        }
        await new Promise((resolve) =>
          setTimeout(resolve, Math.floor((80 + Math.random() * 160) * 2 ** attempt)),
        )
      }
    },
  }
}
module.exports = { connect, present, palette, createForm }
