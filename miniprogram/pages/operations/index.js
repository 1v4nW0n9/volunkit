const { pageBase, ask, input } = require('../../ui')
const { changeManager } = require('../../management')
const { organization: ui } = require('../../client')
const app = getApp()
const base = pageBase()
const empty = {
  org: null,
  log: null,
  edit: null,
  editing: -1,
  preview: null,
  tab: 'positions',
  importing: false,
  batch: false,
  certs: [],
  roster: '',
  source: '',
}
Page({
  ...base,
  ...require('./policy'),
  ...require('./roster'),
  ...require('./tasks'),
  data: { ...base.data, ...empty, modes: ui.modes, choices: ui.choices, routes: ui.routes },
  onHide() {
    this.setData({ ...empty })
  },
  async refresh(paging = {}) {
    if (this.sending) return
    const last = this.data.org
    const query = { type: 'opsView' }
    for (const key of ['applications', 'terms', 'tasks'])
      query[key] = paging[key] ?? last?.[key]?.page ?? 0
    const reply = await app.run(this, query)
    if (!reply) return this.setData({ ...empty, error: '请检查当前任职或连接后刷新' })
    const org = ui.startView(reply.organization)
    const tabs = [
      { id: 'positions', name: '岗位' },
      { id: 'terms', name: '任职' },
      { id: 'tasks', name: '任务' },
    ]
    if (org.me.superAdmin) tabs.push({ id: 'policy', name: '规则' }, { id: 'log', name: '记录' })
    const tab = tabs.some((t) => t.id === this.data.tab) ? this.data.tab : 'positions'
    this.setData({ ...empty, org, tabs, tab, error: '' })
    if (tab === 'policy') this.loadDraft(org.policy)
    if (tab === 'log') await this.showLog(0)
  },
  members() {
    wx.navigateTo({ url: '/pages/members/index' })
  },
  async tab(event) {
    const tab = event.currentTarget.dataset.id
    if (this.data.tab === tab || this.sending) return
    this.setData({ tab, log: null, importing: false, roster: '' })
    if (tab === 'policy' && !this.data.edit) this.loadDraft(this.data.org.policy)
    if (tab === 'log') await this.showLog(0)
  },
  async page(event) {
    const { key, index } = event.currentTarget.dataset
    if (key === 'log') return this.showLog(Number(index))
    await this.refresh({ [key]: Number(index) })
    wx.pageScrollTo({ scrollTop: 0, duration: 0 })
  },
  async showLog(page) {
    this.setData({ log: null })
    const reply = await app.run(this, { type: 'opsLog', page })
    if (!reply) return this.setData({ ...empty, error: '无法查看管理记录，请刷新后核对权限' })
    this.setData({ log: { ...reply.log, entries: ui.logEntries(reply.log) } })
  },
  async commit(cmd, title, message, button = '确认', version = this.data.org.version) {
    const preview = this.data.preview
    if (this.sending || !(await ask(title, message, button))) return
    if (cmd.type === 'opsPolicy' && (!preview || this.data.preview !== preview))
      return app.error(this, '草案已变化，请重新预览')
    // An old dialog must never inherit a newer version after a refresh.
    if (this.data.org?.version !== version) return app.error(this, '信息已变化，请重新核对')
    const result = await app.run(this, { ...cmd, opsVersion: version, confirmed: true }, '已处理')
    await this.refresh()
    return result
  },
  initialize() {
    const { me, legacyCount } = this.data.org
    return this.commit(
      { type: 'opsInitialize' },
      '启用组织运营',
      me.id +
        '\n请先备份。将现有岗位和 ' +
        legacyCount +
        ' 名原管理员转为任职记录，只有此账号接管超级管理员。完成后环境变量不再授予管理权。',
      '启用',
    )
  },
  async register(event) {
    const { name, roles = [] } = event.detail.value
    const labels = roles.map((k) => this.data.team.terms[k]).join('、')
    return this.commit(
      { type: 'opsRegister', name, roles },
      '首次建队登记',
      name + ' · ' + (labels || '仅在册') + '\n只能登记一次。需专业资质的岗位请先由他人核验后再办理。',
      '登记',
    )
  },
  async transfer(event) {
    const org = this.data.org
    const type = event.currentTarget.dataset.type
    const cancel = type === 'opsCancel'
    const recover = type === 'opsRecover'
    const title = recover ? '应急恢复超级管理员' : cancel ? '取消移交' : '接收超级管理员'
    const who = recover
      ? org.me.id
      : org.offer.fromName + ' · ' + org.offer.from + '\n→ ' + org.offer.toName + ' · ' + org.offer.to
    const message = cancel
      ? '取消后双方原有权限不变。'
      : '原任退出管理，接任人保管管理权，业务管理需满足岗位资质。双方其他岗位、成员身份和资质保留。'
    const result = await this.commit(
      { type, ...(recover ? {} : { offerId: org.offer.id }) },
      title,
      who + '\n' + message,
    )
    if (result && !cancel)
      wx.showModal({
        title: '已完成交接',
        content:
          '原任已退出管理。你已接任超级管理员，' +
          (this.data.org?.me.admin ? '业务管理已生效。' : '业务管理暂未生效，请核对资质。') +
          '双方其他岗位和资质不变。',
        showCancel: false,
      })
  },
  async position(event) {
    const { id, action } = event.currentTarget.dataset
    const org = this.data.org
    const p = org.positions.find((r) => r.id === id)
    const assign = action === 'opsAppoint',
      withdraw = action === 'opsWithdraw'
    const userId = assign
      ? await input('指定任命 · ' + p.name, '粘贴已核对的成员内部账号标识')
      : org.me.id
    if (!userId) return
    return this.commit(
      {
        type: action,
        position: id,
        userId,
        ...(withdraw ? { applicationId: p.applicationId } : {}),
        ...(!withdraw && !assign && p.renew ? { renew: true } : {}),
      },
      withdraw
        ? '撤回岗位申请'
        : assign
          ? '指定任命'
          : p.renew
            ? '续任岗位'
            : p.self
              ? '认领岗位'
              : '提交岗位申请',
      p.name +
        ' · ' +
        userId +
        '\n' +
        (withdraw
          ? '撤回后须重新申请。'
          : p.requiresLabel +
            ' · ' +
            (p.termDays ? p.termDays + ' 天' : '长期') +
            (assign || p.self ? '，符合条件后立即生效。' : '，等待其他' + p.approval + '复核。')),
      '确认',
      org.version,
    )
  },
  decide(event) {
    const { index, accept } = event.currentTarget.dataset
    const a = this.data.org.applications.rows[index]
    return this.commit(
      {
        type: 'opsDecide',
        userId: a.userId,
        position: a.position,
        applicationId: a.id ?? 0,
        accept: accept === 'yes',
      },
      accept === 'yes' ? '通过任职申请' : '退回任职申请',
      a.positionName +
        ' · ' +
        a.name +
        '\n' +
        a.userId +
        '\n' +
        a.at +
        (a.renew ? ' 续任' : ' 申请任职'),
    )
  },
  renew(event) {
    const org = this.data.org
    const a = org.terms.rows[event.currentTarget.dataset.index]
    if (a.position === 'admin') return changeManager(this, org.version, a, 'opsRenew')
    return this.commit(
      { type: 'opsRenew', position: a.position, userId: a.userId },
      '续任岗位',
      a.positionName + ' · ' + a.name + '\n' + a.userId + '\n从原到期日按当前规则顺延任期。',
      '续任',
    )
  },
  revoke(event) {
    const org = this.data.org
    const a = org.terms.rows[event.currentTarget.dataset.index]
    if (a.position === 'admin') return changeManager(this, org.version, a, 'opsRevoke')
    return this.commit(
      { type: 'opsRevoke', position: a.position, userId: a.userId },
      '解除任职',
      a.positionName +
        ' · ' +
        a.name +
        '\n' +
        a.userId +
        '\n岗位权限即时失效。请先交接活动，另行转派未结任务。',
      '解除',
    )
  },
})
