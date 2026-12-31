const { pageBase, ask } = require('../../ui')
const { createForm, formWarning } = require('../../client')
const app = getApp()

Page({
  ...pageBase(),
  onLoad(query) {
    this.eventId = query.id
    this.setData({ template: this.data.templates[0], date: '', time: '09:30', editing: !!query.id })
  },
  screen() {
    return this.eventId ? { kind: 'event', id: this.eventId } : { kind: 'compose' }
  },
  onView(view) {
    if (!view.canCreate) return this.setData({ error: '仅获授权成员可以发起活动' })
    if (!this.eventId) {
      const template = this.data.template
      const publication = view.publication.find(
        (b) => b.id === template.id && b.version === template.version,
      )
      return this.setData({ publication: publication || { allowed: false, message: '请更新模板版本' } })
    }
    if (this.data.original) {
      const again = view.events.find((e) => e.id === this.eventId && e.can.resubmit)
      if (
        !again ||
        this.data.original.reviewVersion !== again.reviewVersion ||
        this.data.original.ownerVersion !== again.ownerVersion
      )
        return this.setData({ original: null, error: '申请已变化，请刷新后核对' })
      return
    }
    const event = view.events.find((e) => e.id === this.eventId && e.can.resubmit)
    if (!event) return this.setData({ error: '没有待修改的活动申请' })
    this.setData({ original: event, date: event.date, time: event.start.slice(11) })
  },
  template(event) {
    this.setData({ template: this.data.templates[Number(event.detail.value)] })
    this.onView(this.data.view)
  },
  date(event) {
    this.setData({ date: event.detail.value })
  },
  time(event) {
    this.setData({ time: event.detail.value })
  },
  async submit(event) {
    const { editing, template, date, time } = this.data
    const form = createForm(editing ? null : template, { ...event.detail.value, date, time })
    const { view, publication, original } = this.data
    const limit = editing ? original.leadLimit : publication.leadLimit
    let warning
    try {
      warning = formWarning(limit, form.start, editing ? original.minutes : form.overrides.minutes)
    } catch (error) {
      return app.error(this, error.message)
    }
    if (warning && !(await ask('请安排续任或交接', warning, '继续提交'))) return
    if (view !== this.data.view) return app.error(this, '页面已变化，请重新核对')
    const request = editing
      ? {
          type: 'resubmit',
          eventId: this.eventId,
          ownerVersion: original.ownerVersion,
          reviewVersion: original.reviewVersion,
          ...form,
        }
      : { type: 'create', ...form }
    const result = await app.run(this, request, '已提交')
    if (result) {
      if (editing) wx.navigateBack()
      else wx.redirectTo({ url: '/pages/event/index?id=' + result.eventId })
    }
  },
})
