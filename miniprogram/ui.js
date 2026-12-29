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

module.exports = { ask, input, pageBase }
