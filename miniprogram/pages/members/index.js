const { pageBase, ask } = require('../../ui')
const { qualificationDeadline } = require('../../client')
const { changeManager } = require('../../management')
const app = getApp()

Page({
  ...pageBase(),
  screen() {
    return { kind: 'members', members: this.data.view?.paging?.members?.page || 0 }
  },
  async turnPage(event) {
    const result = await app.run(this, {
      type: 'view',
      screen: { kind: 'members', members: Number(event.currentTarget.dataset.page) },
    })
    if (result) wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  onView(view) {
    if (!view.me.admin && !view.me.superAdmin)
      return this.setData({ selected: null, error: '需要管理权限' })
    this.setData({ selected: null })
  },
  select(event) {
    const selected = this.data.view.members.find((m) => m.id === event.currentTarget.dataset.id)
    if (!selected || selected.id === this.data.view.me.id) return
    const roles = ['owner', 'publisher'].map((key) => ({
      key,
      label: this.data.team.terms[key],
      checked: (selected.appointed || selected.roles).includes(key),
    }))
    const certs = Object.entries(this.data.team.qualifications).map(([key, label]) => {
      const until = selected.qualifications[key]
      const date = until ? new Date(until + 8 * 3600000).toISOString().slice(0, 10) : ''
      return { key, label, checked: until !== undefined, date }
    })
    this.setData({ selected, roles, certs })
  },
  back() {
    this.setData({ selected: null })
  },
  toggle(event) {
    const { group, index } = event.currentTarget.dataset
    const checked = this.data[group][index].checked
    this.setData({ [group + '[' + index + '].checked']: !checked })
  },
  expiry(event) {
    this.setData({
      ['certs[' + event.currentTarget.dataset.index + '].date']: event.detail
        ? event.detail.value || ''
        : '',
    })
  },
  manage(event) {
    return changeManager(
      this,
      this.data.view.opsVersion,
      this.data.selected,
      event.currentTarget.dataset.action,
    )
  },
  operations() {
    wx.navigateTo({ url: '/pages/operations/index' })
  },
  async update(event) {
    const { selected, roles, certs } = this.data
    const { status } = event.currentTarget.dataset
    const opsVersion = this.data.view.opsVersion
    if (status !== 'active' && selected.manager) {
      return app.error(
        this,
        selected.superAdmin
          ? '请先由超级管理员完成移交，再暂停成员资格。'
          : '请先由超级管理员撤销该成员的管理任职，再暂停成员资格。',
      )
    }
    if (
      !(await ask(
        '确认变更',
        '请核实 ' + selected.name + ' 的身份与在册状态。变更可能导致岗位失效和预约暂停。',
      ))
    )
      return
    const qualifications = {}
    for (const cert of certs.filter((c) => c.checked)) {
      qualifications[cert.key] = qualificationDeadline(selected.qualifications[cert.key], cert.date)
    }
    await app.run(
      this,
      {
        type: 'member',
        ...(opsVersion ? { opsVersion } : {}),
        userId: selected.id,
        status,
        roles: roles.filter((r) => r.checked).map((r) => r.key),
        qualifications,
      },
      '已更新',
    )
  },
})
