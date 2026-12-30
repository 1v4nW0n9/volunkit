const { ask, input, pageBase } = require('../../ui')
const app = getApp()

Page({
  ...pageBase(),
  ...require('./archive'),
  onLoad() {
    const nav = app.site.config.team.navigation
    this.setData({
      tab: 'events',
      filter: 'all',
      tabs: Object.keys(nav).map((key) => ({ key, label: nav[key] })),
    })
  },
  refresh() {
    return app.run(this, { type: 'view', activeOnly: this.data.filter === 'all' })
  },
  onView(view) {
    this.clearArchive()
    this.filterEvents(view, this.data.filter)
  },
  filterEvents(view, filter) {
    const events = view.events.filter((e) =>
      filter === 'all'
        ? !e.archived
        : filter === 'archive'
          ? e.archived
          : filter === 'mine'
            ? e.enrolled || e.own
            : e.task,
    )
    this.setData({ events, filter })
  },
  filterList(event) {
    const filter = event.currentTarget.dataset.key
    if (this.sending) return
    if (this.data.view.activeOnly && filter !== 'all' && this.data.view.historyCount) {
      this.setData({ filter })
      return this.refresh()
    }
    this.filterEvents(this.data.view, filter)
  },
  tab(event) {
    this.clearArchive()
    this.setData({ tab: event.currentTarget.dataset.key })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  openEvent(event) {
    const id = event.currentTarget.dataset.id
    if (!this.data.view.activeOnly && !this.data.view.events.some((e) => e.id === id))
      return wx.showToast({ title: '活动已关闭或不可见', icon: 'none' })
    wx.navigateTo({ url: '/pages/event/index?id=' + id })
  },
  create() {
    wx.navigateTo({ url: '/pages/compose/index' })
  },
  members() {
    wx.navigateTo({ url: '/pages/members/index' })
  },
  project() {
    wx.navigateTo({ url: '/pages/project/index' })
  },
  read() {
    return app.run(this, { type: 'read' }, '已全部标记为已读')
  },
  async apply() {
    const name = await input('申请入队', '填写团队能识别的称呼')
    if (name === null) return
    if (await ask('确认提交', '将向团队管理员提供你的称呼和内部账号标识，用于核验成员资格。')) {
      return app.run(this, { type: 'apply', name }, '已提交申请')
    }
  },
  async reset() {
    if (!this.data.demo || !(await ask('重置演示', '会清除本机的演示操作，恢复示例活动。', '重置')))
      return
    app.api.reset()
    this.setData({ tab: 'events', filter: 'all' })
    return this.refresh()
  },
  async maintain() {
    if (
      await ask(
        '整理活动记录',
        '汇总超过 24 小时的操作记录，保留每人最近 20 条、全队最多 200 条已读消息。保留未读通知和全部工时。请先备份云端数据。',
        '整理',
      )
    ) {
      return app.run(this, { type: 'maintain' }, '已整理活动记录')
    }
  },
  async report() {
    if (typeof wx.shareFileMessage !== 'function')
      return app.error(this, '当前微信版本不支持转发文件，请升级后重试')
    if (!(await ask('导出内部记录', '包含成员称呼与服务记录，请只交给获授权人员并妥善保管。', '导出')))
      return
    const reply = await app.run(this, { type: 'report' })
    if (!reply) return
    const filepath = wx.env.USER_DATA_PATH + '/service-records-' + Date.now() + '.csv'
    const fs = wx.getFileSystemManager()
    fs.writeFile({
      filePath: filepath,
      data: reply.csv,
      encoding: 'utf8',
      success: () =>
        wx.shareFileMessage({
          filePath: filepath,
          fileName: '服务记录.csv',
          fail: (err) => {
            if (!/cancel/i.test(err.errMsg || '')) app.error(this, '文件未能发送，请稍后重试')
          },
          complete: () => fs.unlink({ filePath: filepath, fail: () => {} }),
        }),
      fail: () => app.error(this, '写入文件失败，请检查本机空间'),
    })
  },
})
