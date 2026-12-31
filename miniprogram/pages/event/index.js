const { ask, input, pageBase, exportProject } = require('../../ui')
const app = getApp()
const local = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')

Page({
  ...pageBase(),
  onLoad(query) {
    this.eventId = query.id
    this.invitation = query.token || ''
    this.setData({ direct: getCurrentPages().length === 1 })
  },
  screen() {
    return { kind: 'event', id: this.eventId }
  },
  onView(view) {
    const item = view.events.find((e) => e.id === this.eventId)
    this.setData({ event: item || null })
  },
  sender() {
    const { view, event } = this.data
    const id = this.eventId
    return (type, fields = {}, success = '已完成') => {
      if (!event || view !== this.data.view || event !== this.data.event || id !== this.eventId)
        return app.error(this, '页面已变化，请重新核对')
      return app.run(
        this,
        {
          type,
          eventId: id,
          ...(event.ownerVersion !== undefined ? { ownerVersion: event.ownerVersion } : {}),
          ...require('../../client').references(event, type, fields),
          ...fields,
        },
        success,
      )
    }
  },
  async action(event) {
    const send = this.sender()
    const type = event.currentTarget.dataset.action
    const { role, confirmLabel } = this.data.event
    const actions = {
      enroll: ['报名' + role, '确认提交本场岗位报名？', '报名已提交'],
      withdraw: ['取消报名', '将释放你的岗位并通知本场负责人。', '已取消报名'],
      confirm: [confirmLabel, '确认人员已到位，继续对外预约流程？', '已确认'],
      release: ['取消预约', '将取消整笔预约并释放全部名额。', '已取消预约'],
      begin: ['正式开场', '请确认合格人员已到场，现场具备安全服务条件。', '已正式开场'],
      start: ['开启签到', '开启后关闭所有报名与自行取消入口，待审岗位申请会被关闭。', '已开启签到'],
      renewCode: ['刷新签到码', '先前发出的签到码将立即失效。', '已刷新'],
      close: ['结束活动', '确认结束签到？结束后仍可为已签到成员核定。', '活动已结束'],
    }
    const [title, content, success] = actions[type]
    if (await ask(title, content)) return send(type, {}, success)
  },
  async review(event) {
    const send = this.sender()
    const accept = event.currentTarget.dataset.result === 'yes'
    if (accept) {
      if (!this.data.event.can.approve)
        return app.error(this, this.data.event.approvalBlocked || '请重新核对审批权限')
      if (await ask('通过并发布', (this.data.event.leadWarning || '') + '将向在册成员开放内部招募。'))
        return send('review', { accept }, '已发布')
    } else {
      const reason = await input('退回申请', '请说明需要修改的地方')
      if (reason !== null) return send('review', { accept, reason }, '申请已退回')
    }
  },
  edit() {
    wx.navigateTo({ url: '/pages/compose/index?id=' + this.eventId })
  },
  async takeover(event) {
    const send = this.sender()
    const current = this.data.event
    const next = current.successors[Number(event.detail.value)]
    if (!next) return
    const routine = event.currentTarget.dataset.routine === 'yes'
    const reason = await input(routine ? '申请交接' : '应急接管', '填写原因，勿填电话或证件号码')
    if (reason === null) return
    const change = ['checkin', 'running'].includes(current.stage)
      ? '原签到码失效，接任人需重新开码。'
      : '原邀请失效，按本场规则重新确认开放。'
    if (
      await ask(
        routine ? '提交给管理员审批' : '确认应急接管',
        current.ownerName +
          ' → ' +
          next.name +
          '。' +
          (current.handoff ? '将结束现有交接并通知双方。' : '') +
          change +
          '已有预约和出勤记录保留。',
        '确认移交',
      )
    )
      return send(
        routine ? 'offerHandoff' : 'takeover',
        {
          userId: next.id,
          ...(routine ? {} : { previous: current.ownerId }),
          ownerVersion: current.ownerVersion,
          reason,
        },
        routine ? '已提交' : '已移交',
      )
  },
  async reviewHandoff(e) {
    const send = this.sender()
    const accept = e.currentTarget.dataset.accept === 'yes',
      { handoff } = this.data.event
    if (
      await ask(
        accept ? '批准交接' : '拒绝交接',
        handoff.name +
          ' · ' +
          handoff.reason +
          (accept ? '。将重置邀请或签到码，保留预约与已有记录。' : ''),
      )
    )
      return send('reviewHandoff', { proposal: handoff.version, accept })
  },
  async substitute(e) {
    const send = this.sender()
    const out = e.currentTarget.dataset.id
    const person = this.data.event.substitutes[Number(e.detail.value)]
    const reason = await input('安排 ' + person.name + ' 替补', '请填写缺席或资格变化原因')
    if (reason !== null && (await ask('确认替补', '保留原始报名和出勤。请安排替补成员本人签到。')))
      return send('substitute', { out, userId: person.id, reason })
  },
  async backfill(e) {
    const send = this.sender()
    const userId = e.currentTarget.dataset.id
    const event = this.data.event
    const actual = await input(
      '实际签到时间（北京时间）',
      'YYYY-MM-DD HH:mm',
      event.can.beginPaper || event.onPaper || event.stage === 'closed' ? '' : local(Date.now()),
    )
    if (actual === null) return
    const reason = await input('根据纸质记录补录', '补录原因与依据，限 80 字')
    if (reason !== null) return send('backfill', { userId, actual, reason })
  },
  async paper(event) {
    const send = this.sender()
    const type = event.currentTarget.dataset.action
    const fields = {}
    if (type === 'beginPaper') {
      const actual = await input('实际开场时间（北京时间）', 'YYYY-MM-DD HH:mm')
      if (actual === null) return
      fields.actual = actual
    }
    const reason = await input('核对纸质记录', '填写补录原因与依据，勿填个人信息')
    if (reason === null) return
    const note =
      type === 'openPaper'
        ? '锁定原名单，按现场记录逐人补录。无需发码，未获确认的申请会关闭。'
        : '须核实当时到岗人数和资格。补录后可登记结果和核时，不能重新签到。'
    if (await ask('确认补录', note)) return send(type, { ...fields, reason }, '已记录')
  },
  async delay() {
    const send = this.sender()
    const until = await input(
      '新的开场时间（北京时间）',
      'YYYY-MM-DD HH:mm',
      this.data.event.delayedTo || this.data.event.start,
    )
    if (until === null) return
    const reason = await input('延迟开场', '填写原因，结束时间不变')
    if (reason !== null) return send('delay', { until, reason }, '已通知参与者')
  },
  async abort() {
    const send = this.sender()
    const reason = await input('中止活动', '填写需告知参与者的原因')
    if (reason !== null && (await ask('确认中止', '停止签到和活动，已有记录保留，仍可核定工时。')))
      return send('abort', { reason })
  },
  async cancel() {
    const send = this.sender()
    const reason = await input('取消整场活动', '请输入发给参与者的取消原因')
    if (
      reason !== null &&
      (await ask('确认取消活动', '已报名的成员和受邀参与者将收到站内消息。', '取消活动'))
    ) {
      return send('cancel', { reason }, '活动已取消')
    }
  },
  async book(event) {
    const send = this.sender()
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
      return send('book', { name: form.name, adults, children, parties }, '预约成功')
    }
  },
  exportData() {
    return exportProject(this, { type: 'projectExport', eventId: this.eventId })
  },
  async deliver(event) {
    const send = this.sender()
    const { id, stage } = event.currentTarget.dataset
    const row = this.data.event.reservations.find((r) => r.id === id)
    if (!row) return
    const note = stage === 'issue' ? await input('登记待跟进事项', '请勿填写证件和联系方式') : ''
    if (
      note === null ||
      !(await ask('核对参与结果', row.name + ' · ' + (stage === 'issue' ? '待跟进' : '确认参与')))
    )
      return
    return send('deliver', {
      bookingId: id,
      stage,
      note,
      confirmedBy: row.parties.confirmer,
      correct: row.task.stage === 'done',
    })
  },
  async checkin() {
    const send = this.sender()
    const code = await input('现场签到', '输入现场的 6 位签到码')
    if (code !== null) return send('checkin', { code }, '签到成功')
  },
  async participant(event) {
    const send = this.sender()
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
        return send('settle', { userId, minutes: Number(value) }, '工时已核定')
      }
    } else if (action === 'grant') {
      if (await ask('确认培训结果', '授予 ' + person.name + '「' + item.grantName + '」资质？'))
        return send('grant', { userId }, '资质已授予')
    } else {
      const accept = action === 'accept'
      if (await ask('审核岗位报名', (accept ? '通过' : '拒绝') + ' ' + person.name + ' 的申请？'))
        return send('decide', { userId, accept })
    }
  },
  async assign(event) {
    const send = this.sender()
    const p = this.data.event.candidates[Number(event.detail.value)]
    if (p && (await ask('指派任务', '确认安排 ' + p.name + ' 参加？')))
      return send('assign', { userId: p.id })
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
