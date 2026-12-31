const site = require('./site')
const { connect, present, palette } = require('./client')
const team = site.config.team
const versionedForms = ['member', 'create', 'review', 'takeover', 'reviewHandoff']

function blockStaleForm(page, cmd, code) {
  if (cmd.type === 'view') return true
  if (!versionedForms.includes(cmd.type) || !['FORBIDDEN', 'STALE'].includes(code)) return false
  page.setData({ view: null, event: null, selected: null })
  return true
}

App({
  site,
  onLaunch() {
    this.api = connect(site)
    this.base = {
      team,
      demo: site.demo,
      theme: palette(team.theme),
      logo: site.images[team.brand.logo],
      cover: site.images[team.brand.cover],
      templates: site.config.templates,
    }
  },
  async run(page, cmd = { type: 'view' }, success = '', handled = []) {
    if (page.sending) return null
    page.sending = true
    page.setData({ busy: true })
    if (page.data.view?.opsVersion && versionedForms.includes(cmd.type))
      cmd = { opsVersion: page.data.view.opsVersion, ...cmd }
    if (
      page.screen &&
      !cmd.screen &&
      !/^(?:ops|workspace|archive|restoreEvent|report|projectExport)/.test(cmd.type)
    )
      cmd = { ...cmd, screen: page.screen() }
    if (
      page.invitation &&
      cmd.type !== 'report' &&
      !/^(?:ops|workspace|archive|restoreEvent)/.test(cmd.type)
    )
      cmd.token = page.invitation
    try {
      const result = await this.api.call(cmd)
      if (result.view) {
        const view = present(result.view, site)
        const actor = site.demo ? this.api.identities.find((i) => i.id === this.api.actor()) : null
        page.setData({ view, actor, error: '' })
        if (page.onView) page.onView(view)
      }
      if (!result.ok) {
        if (handled.includes(result.code)) return result
        this.error(page, result.message || '操作未完成', blockStaleForm(page, cmd, result.code))
        return null
      }
      if (success) wx.showToast({ title: success, icon: 'none' })
      return result
    } catch (error) {
      if (site.demo && handled.includes(error.code))
        return { ok: false, code: error.code, message: error.message }
      this.error(
        page,
        site.demo ? error.message : '连接失败，请下拉刷新核对操作结果',
        blockStaleForm(page, cmd, error.code),
      )
      return null
    } finally {
      page.sending = false
      page.setData({ busy: false })
      wx.stopPullDownRefresh()
    }
  },
  error(page, message, blocking = false) {
    if (blocking) page.setData({ error: message })
    else wx.showModal({ title: '提示', content: message, showCancel: false })
  },
  choose(page, id, token = '') {
    if (!site.demo) return
    this.api.select(id, token)
    page.invitation = token
    return this.run(page)
  },
  switchRole(page) {
    if (!site.demo) return
    const list = this.api.identities
    wx.showActionSheet({
      itemList: list.map((p) => p.name + ' · ' + p.role),
      success: (res) => this.choose(page, list[res.tapIndex].id),
    })
  },
})
