const { pageBase } = require('../../ui')
const { createForm } = require('../../client')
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
    if (!this.eventId || this.data.original) return
    const event = view.events.find((e) => e.id === this.eventId && e.can.resubmit)
    if (!event) return this.setData({ error: '没有待修改的活动申请' })
    this.setData({ original: event, date: event.date, time: event.start.slice(11) })
  },
  template(event) {
    this.setData({ template: this.data.templates[Number(event.detail.value)] })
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
    const request = editing
      ? {
          type: 'resubmit',
          eventId: this.eventId,
          ownerVersion: this.data.original.ownerVersion,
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
