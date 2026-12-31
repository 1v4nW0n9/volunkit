const { readOnly } = require('../core/operations')
const { split, MAX_PARTS, fileReads } = require('../core/file-parts')
const { present, palette, createForm } = require('./present')
const id = () => Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 13)
const invalid = () => ({ ok: false, code: 'FILE', message: '文件传输不完整，请刷新后重试' })

function connect(site, cloud = wx.cloud) {
  cloud.init({ env: site.envId })
  // Every attempt carries the same request ID, including a lost reply.
  async function send(data) {
    let lost = false
    for (let attempt = 0; ; attempt++) {
      try {
        const { result } = await cloud.callFunction({ name: 'volunkit', data })
        if (result?.code !== 'BUSY' || attempt >= 2) return result
      } catch (error) {
        if (lost || attempt >= 2) throw error
        lost = true
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.floor((80 + Math.random() * 160) * 2 ** attempt)),
      )
    }
  }
  async function discard(channel, token) {
    try {
      await send({ type: 'fileDiscard', channel, id: token })
    } catch {
      // Do not turn success into failure on network loss during cleanup.
    }
  }
  async function processParts(count, job, start = 0) {
    for (let i = start; i < count; i += 4) {
      const group = Array.from({ length: Math.min(count - i, 4) }, (_, j) => job(i + j))
      const error = (await Promise.all(group)).find((r) => !r?.ok)
      if (error) return error
    }
    return null
  }
  async function preview(project) {
    const parts = split(JSON.stringify(project))
    if (parts.length > MAX_PARTS)
      return { ok: false, code: 'LIMIT', message: '项目过大，请使用网页或离线工具' }
    if (parts.length === 1) return send({ type: 'workspacePreview', stage: true, project })
    const upload = { id: id(), count: parts.length }
    try {
      const error = await processParts(upload.count, (index) =>
        send({ type: 'fileUpload', upload, index, content: parts[index] }),
      )
      if (error) return error
      return await send({ type: 'workspacePreview', stage: true, upload })
    } finally {
      await discard('upload', upload.id)
    }
  }
  async function download(first) {
    const ticket = first.download
    if (
      !Number.isInteger(ticket.count) ||
      ticket.count < 1 ||
      ticket.count > MAX_PARTS ||
      typeof first.content !== 'string'
    )
      return invalid()
    const parts = [first.content]
    try {
      const error = await processParts(
        ticket.count,
        async (index) => {
          const r = await send({ type: 'fileDownload', ticket, index })
          if (!r?.ok) return r || invalid()
          if (r.index !== index || typeof r.content !== 'string') return invalid()
          parts[index] = r.content
          return r
        },
        1,
      )
      if (error) return error
      try {
        return JSON.parse(parts.join(''))
      } catch {
        return invalid()
      }
    } finally {
      await discard('export', ticket.id)
    }
  }

  return {
    discardPreview: (ticket) => discard('preview', ticket.id),
    async call(input) {
      if (input.type === 'workspacePreview' && input.project) return preview(input.project)
      const data = { ...input }
      if (!readOnly(data.type)) data.requestId = id()
      if (fileReads.includes(data.type)) data.parts = true
      const result = await send(data)
      return result?.ok && result.download ? download(result) : result
    },
  }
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
