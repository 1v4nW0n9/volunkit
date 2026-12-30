function ask(title, content, confirmText = '确认') {
  return new Promise((resolve) =>
    wx.showModal({
      title,
      content,
      confirmText,
      confirmColor: '#116654',
      success: (result) => resolve(result.confirm),
      fail: () => resolve(false),
    }),
  )
}

function input(title, placeholderText, content = '') {
  return new Promise((resolve) =>
    wx.showModal({
      title,
      editable: true,
      placeholderText,
      content,
      confirmColor: '#116654',
      success: (r) => resolve(r.confirm ? (r.content || '').trim() : null),
      fail: () => resolve(null),
    }),
  )
}

function pageBase() {
  const app = getApp()
  return {
    data: { ...app.base, busy: false, error: '', view: null },
    onShow() {
      wx.hideShareMenu()
      return this.refresh()
    },
    refresh() {
      return app.run(this)
    },
    onPullDownRefresh() {
      return this.refresh()
    },
    switchRole() {
      if (!this.sending) app.switchRole(this)
    },
    home() {
      wx.reLaunch({ url: '/pages/home/index' })
    },
    copy(event) {
      wx.setClipboardData({ data: event.currentTarget.dataset.text })
    },
  }
}

async function exportProject(page, cmd) {
  const app = getApp()
  if (!wx.shareFileMessage) return app.error(page, '当前微信版本不支持转发文件')
  if (
    !(await ask(
      '保存项目交接',
      '文件包含项目明细、代号与进度，未加密。仅交给授权人员，保存后请核对文件。',
    ))
  )
    return
  const reply = await app.run(page, cmd)
  if (!reply?.project) return
  const fs = wx.getFileSystemManager()
  const filePath = wx.env.USER_DATA_PATH + '/VolunKit-' + Date.now() + '.json'
  fs.writeFile({
    filePath,
    data: JSON.stringify(reply.project),
    encoding: 'utf8',
    success: () =>
      wx.shareFileMessage({
        filePath,
        fileName: cmd.type === 'workspaceTransfer' ? 'VolunKit-项目迁移.json' : 'VolunKit-项目交接.json',
        complete: () => fs.unlink({ filePath, fail: () => {} }),
      }),
    fail: () => app.error(page, '写入交接文件失败，请检查剩余空间'),
  })
}
module.exports = { ask, input, pageBase, exportProject }
