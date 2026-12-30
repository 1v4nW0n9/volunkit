const { ask, input, pageBase, exportProject } = require('../../ui')
const app = getApp()

Page({
  ...pageBase(),
  onLoad(query) {
    this.eventId = query.id
    this.invitation = query.token || ''
    this.setData({ direct: getCurrentPages().length === 1 })
  },
  onView(view) {
    const item = view.events.find((e) => e.id === this.eventId)
    this.setData({ event: item || null })
  },
  send(type, fields = {}, success = '已完成') {
    return app.run(this, { type, eventId: this.eventId, ...fields }, success)
  },
  async action(event) {
    const type = event.currentTarget.dataset.action
    const { role, confirmLabel } = this.data.event
    const actions = {
      enroll: ['报名' + role, '确认提交本场岗位报名？', '报名已提交'],
      withdraw: ['取消报名', '将释放你的岗位并通知本场负责人。', '已取消报名'],
      confirm: [confirmLabel, '确认人员已到位，继续对外预约流程？', '已确认'],
      release: ['取消预约', '将取消整笔预约并释放全部名额。', '已取消预约'],
      start: ['开启签到', '开启后关闭所有报名与自行取消入口，待审岗位申请会被关闭。', '已开启签到'],
      renewCode: ['刷新签到码', '先前发出的签到码将立即失效。', '已刷新'],
      close: ['结束活动', '确认结束签到？结束后仍可为已签到成员核定。', '活动已结束'],
    }
    const [title, content, success] = actions[type]
    if (await ask(title, content)) return this.send(type, {}, success)
  },
  async review(event) {
    const accept = event.currentTarget.dataset.result === 'yes'
    if (accept) {
      if (await ask('通过并发布', '将向在册成员开放内部招募。'))
        return this.send('review', { accept }, '已发布')
    } else {
      const reason = await input('退回申请', '请说明需要修改的地方')
      if (reason !== null) return this.send('review', { accept, reason }, '申请已退回')
    }
  },
  edit() {
    wx.navigateTo({ url: '/pages/compose/index?id=' + this.eventId })
  },
  async takeover(event) {
    const current = this.data.event
    const next = current.successors[Number(event.detail.value)]
    if (!next) return
    const reason = await input('移交负责人', '填写原因，勿填电话或证件号码')
    if (reason === null) return
    const change =
      current.stage === 'running'
        ? '原签到码失效，接任人需重新开码。'
        : '原邀请失效，按本场规则重新确认开放。'
    if (
      await ask(
        '确认移交负责人',
        current.ownerName + ' → ' + next.name + '。' + change + '已有预约和出勤记录保留。',
        '确认移交',
      )
    )
      return this.send(
        'takeover',
        { userId: next.id, previous: current.ownerId, ownerVersion: current.ownerVersion, reason },
        '已移交',
      )
  },
  async cancel() {
    const reason = await input('取消整场活动', '请输入发给参与者的取消原因')
    if (
      reason !== null &&
      (await ask('确认取消活动', '已报名的成员和受邀参与者将收到站内消息。', '取消活动'))
    ) {
      return this.send('cancel', { reason }, '活动已取消')
    }
  },
  async book(event) {
    const form = event.detail.value
    const family = this.data.event.isFamily
    const adults = family ? Number(form.adults) : 1
    const children = family ? Number(form.children) : 0
    if (
      await ask(
        '确认预约',
        family ? '整户预约 ' + adults + ' 位成人、' + children + ' 位儿童。' : '为本人预约一个名额。',
      )
    ) {
      const parties = family
        ? {
            requester: form.name,
            beneficiary: form.beneficiary || '',
            notify: form.notify || '',
            confirmer: form.confirmer || '',
          }
        : {}
      return this.send('book', { name: form.name, adults, children, parties }, '预约成功')
    }
  },
  exportData() {
    return exportProject(this, { type: 'projectExport', eventId: this.eventId })
  },
  async deliver(event) {
    const { id, stage } = event.currentTarget.dataset
    const row = this.data.event.reservations.find((r) => r.id === id)
    if (!row) return
    const note = stage === 'issue' ? await input('登记待跟进事项', '请勿填写证件和联系方式') : ''
    if (
      note === null ||
      !(await ask('核对参与结果', row.name + ' · ' + (stage === 'issue' ? '待跟进' : '确认参与')))
    )
      return
    return this.send('deliver', {
      bookingId: id,
      stage,
      note,
      confirmedBy: row.parties.confirmer,
      correct: row.task.stage === 'done',
    })
  },
  async checkin() {
    const code = await input('现场签到', '输入现场的 6 位签到码')
    if (code !== null) return this.send('checkin', { code }, '签到成功')
  },
  async participant(event) {
    const { id: userId, action } = event.currentTarget.dataset
    const item = this.data.event
    const person = item.roster.find((p) => p.userId === userId)
    if (!person) return
    if (action === 'settle') {
      const value = await input(
        '核定 ' + person.name + ' 的时长',
        '实际服务分钟数',
        String(item.minutes),
      )
      if (value !== null && (await ask('核定后不可重复入账', person.name + ' · ' + value + ' 分钟'))) {
        return this.send('settle', { userId, minutes: Number(value) }, '工时已核定')
      }
    } else if (action === 'grant') {
      if (await ask('确认培训结果', '授予 ' + person.name + '「' + item.grantName + '」资质？'))
        return this.send('grant', { userId }, '资质已授予')
    } else {
      const accept = action === 'accept'
      if (await ask('审核岗位报名', (accept ? '通过' : '拒绝') + ' ' + person.name + ' 的申请？'))
        return this.send('decide', { userId, accept })
    }
  },
  async assign(event) {
    const p = this.data.event.candidates[Number(event.detail.value)]
    if (p && (await ask('指派任务', '确认安排 ' + p.name + ' 参加？')))
      return this.send('assign', { userId: p.id })
  },
  tryInvitation() {
    if (this.data.demo && this.data.event.can.share)
      app.choose(this, 'guest', this.data.event.shareToken)
  },
  onShareAppMessage() {
    const event = this.data.event
    // Never let WeChat use a screenshot of the current roster as the card cover.
    if (!event || !event.can.share)
      return { title: this.data.team.brand.name, path: '/pages/home/index', imageUrl: this.data.cover }
    return {
      title: event.shareTitle,
      path: '/pages/event/index?id=' + event.id + '&token=' + encodeURIComponent(event.shareToken),
      imageUrl: event.cover,
    }
  },
})
