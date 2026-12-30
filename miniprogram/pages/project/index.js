const { ask, input, pageBase, exportProject } = require('../../ui')
const app = getApp()
const modes = { web: '在线协作', offline: '离线工作台', wechat: '微信小程序' }
const local = (ms) => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
const permissionsFor = (w, b) =>
  w.permissions?.filter(({ id }) => b?.dual || !['leader', 'publisher'].includes(id)) || []
Page({
  ...pageBase(),
  onHide() {
    this.stopSync()
  },
  onUnload() {
    this.stopSync()
    this.discardPreview()
  },
  stopSync() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.setData({ sync: false })
  },
  toggleSync() {
    if (this.timer) return this.stopSync()
    this.setData({ sync: true })
    this.timer = setInterval(() => {
      if (!this.sending && !this.pendingFile) this.refresh()
    }, 15000)
  },
  async send(cmd) {
    const binding = cmd.type === 'workspaceGrant' && !cmd.bind
    const reply = await app.run(this, cmd, '', binding ? ['BIND'] : ['BUSY'])
    if (reply?.code === 'BUSY') {
      if (!this.timer) app.error(this, reply.message)
      return
    }
    if (binding && reply?.code === 'BIND') {
      if (await ask('接续已有代号', reply.message, '确认接续')) return this.send({ ...cmd, bind: true })
      return
    }
    if (!reply?.workspace) {
      if (!this.sending) {
        this.stopSync()
        this.setData({
          workspace: null,
          batch: null,
          member: null,
          area: '',
          preview: null,
          dispatch: null,
          error: '请下拉刷新核对当前权限与任务进度',
        })
        this.discardPreview()
      }
      return
    }
    const workspace = reply.workspace
    if (workspace.grants)
      for (const g of workspace.grants) g.until = g.expires ? local(g.expires) : '未设期限'
    if (workspace.events) for (const e of workspace.events) e.time = local(e.at)
    if (workspace.rows)
      for (const r of workspace.rows)
        if (r.checkedAt) {
          r.time = local(r.checkedAt)
          if (r.attendance) r.recorded = local(r.attendance.recordedAt)
        }
    if (workspace.pending) workspace.pending.label = modes[workspace.pending.to]
    if (cmd.type === 'workspaceInstall') this.pendingFile = null
    else this.discardPreview()
    const index = Math.max(0, workspace.batches?.findIndex((b) => b.id === this.data.batch?.id) || 0)
    this.setData({
      workspace,
      error: '',
      preview: null,
      dispatch: null,
      permissions: permissionsFor(workspace, workspace.batches?.[index]),
      permission: workspace.permissions?.[0] || null,
      hours: '168',
      until: workspace.expires ? local(workspace.expires) : '',
      batch: workspace.batches?.[index] || null,
      area: '',
      member: null,
    })
    return workspace
  },
  refresh() {
    return this.send({ type: 'workspaceView', page: this.data.workspace?.page || 0 })
  },
  flip(e) {
    return this.send({
      type: 'workspaceView',
      page: this.data.workspace.page + Number(e.currentTarget.dataset.delta),
    })
  },
  pickBatch(e) {
    this.setData({
      batch: this.data.workspace.batches[Number(e.detail.value)],
      permissions: permissionsFor(
        this.data.workspace,
        this.data.workspace.batches[Number(e.detail.value)],
      ),
      permission: this.data.workspace.permissions[0],
      area: '',
      dispatch: null,
    })
  },
  async showJobs(e) {
    const batchId = this.data.batch.id
    const page = Number(e.currentTarget.dataset.page || 0)
    const reply = await app.run(this, { type: 'workspaceDispatch', batchId, page })
    if (reply?.dispatch && this.data.batch?.id === batchId) this.setData({ dispatch: reply.dispatch })
  },
  async handover(e) {
    const { dispatch, workspace } = this.data
    const { area, from, count } = dispatch.jobs[Number(e.currentTarget.dataset.index)]
    const owner = await input(
      '接班人代号',
      from ? '本组执行人，留空开放认领' : '请填本组已授权的执行人代号',
    )
    if (owner === null || (!from && !owner)) return
    if (
      await ask(
        '交接未完成任务',
        area +
          ' · ' +
          (from || '待认领') +
          ' · ' +
          count +
          ' 条交给' +
          (owner || '本组认领') +
          '。保留现有进度和说明，不改变权限。',
      )
    )
      return this.send({
        type: 'workspaceHandover',
        accessVersion: workspace.accessVersion,
        revision: dispatch.revision,
        batchId: dispatch.batchId,
        area,
        from,
        owner,
      })
  },
  pickMember(e) {
    this.setData({ member: this.data.workspace.members[Number(e.detail.value)] })
  },
  pickArea(e) {
    this.setData({ area: this.data.batch.areas[Number(e.detail.value)] })
  },
  pickPermission(e) {
    this.setData({ permission: this.data.permissions[Number(e.detail.value)] })
  },
  duration(e) {
    this.setData({ hours: e.detail.value })
  },
  async grant() {
    const { member, batch, permission, workspace } = this.data
    const worker = permission.id === 'worker'
    const area = worker ? this.data.area : ''
    const hours = Number(this.data.hours)
    if (!member || !batch || (worker && !area)) return
    if (!Number.isInteger(hours) || hours < 1 || hours > 8760)
      return app.error(this, '有效小时应为 1 到 8760 的整数')
    const prior = this.data.workspace.grants.find((g) => g.userId === member.id)
    const actor = await input('设置经手人代号', '可填原项目代号，留空自动分配', prior ? prior.actor : '')
    if (actor === null) return
    if (
      await ask(
        '更新任务权限',
        member.name +
          ' · ' +
          batch.name +
          ' · ' +
          permission.name +
          ' ' +
          area +
          ' · ' +
          hours +
          ' 小时。将替换原权限，请确认本人身份。',
      )
    )
      return this.send({
        type: 'workspaceGrant',
        accessVersion: workspace.accessVersion,
        userId: member.id,
        batchId: batch.id,
        area,
        actor,
        role: permission.id,
        hours,
        revision: batch.revision,
      })
  },
  async revoke(e) {
    const { accessVersion } = this.data.workspace
    if (await ask('撤销权限', '已完成的记录会保留。'))
      return this.send({
        type: 'workspaceRevoke',
        userId: e.currentTarget.dataset.id,
        accessVersion,
      })
  },
  async install(project) {
    if (!project || !['volunkit-project-1', 'volunkit-transfer-1'].includes(project.format))
      return app.error(this, '请先用离线工具升级为项目交接文件')
    this.cancelPreview()
    const result = await app.run(this, { type: 'workspacePreview', project })
    if (!result?.manifest) return
    this.pendingFile = result.ticket ? { ticket: result.ticket } : { project }
    const { manifest, last, previous } = result
    this.setData({
      preview: {
        ...manifest,
        temporary: !!result.ticket,
        previous: previous ? { revision: previous.revision, ...previous.totals } : null,
        from: last ? modes[last.from] : '项目备份',
        idCode: last?.id || '',
        hash: last ? project.sha256 : '',
      },
    })
  },
  discardPreview() {
    const ticket = this.pendingFile?.ticket
    if (ticket) app.api.discardPreview(ticket)
    this.pendingFile = null
  },
  cancelPreview() {
    this.discardPreview()
    this.setData({ preview: null })
  },
  async receive() {
    const pending = this.pendingFile
    if (
      pending &&
      (await ask(
        '确认接收',
        '已核对交接人、项目编号和各批次总数，原端已停写并留有备份。迁入后需重新授权。',
      ))
    )
      return this.send({ type: 'workspaceInstall', ...pending })
  },
  async undo() {
    const key = this.data.workspace.undo
    if (
      key &&
      (await ask('撤回迁入', '请确认原文件仍可用。将退回到迁入前的空实例或暂停状态，旧权限不会恢复。'))
    )
      return this.send({ type: 'workspaceUndo', key })
  },
  async pause(e) {
    const to = e.currentTarget.dataset.to
    const revision = this.data.batch.revision
    const { accessVersion } = this.data.workspace
    if (await ask('迁往' + modes[to], '请先备份。暂停后全部项目授权失效，请通知原端成员停止录入。'))
      return this.send({ type: 'workspacePause', revision, to, accessVersion })
  },
  async resume() {
    const id = this.data.workspace.pending.id
    if (
      await ask(
        '取消迁出',
        '仅限目标端尚未启用或已撤回，旧文件已收回。若有新记录，请改用接回项目。恢复后请重新授权。',
      )
    )
      return this.send({ type: 'workspaceResume', id })
  },
  transfer() {
    return exportProject(this, { type: 'workspaceTransfer' })
  },
  chooseFile() {
    if (!wx.chooseMessageFile) return app.error(this, '请升级微信或使用支持文件选择的设备')
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['json'],
      success: (res) => {
        const file = res.tempFiles[0]
        if (!file || file.size > (2048 + 64) * 1024)
          return app.error(this, '超过微信项目试点容量，请继续使用网页版')
        wx.getFileSystemManager().readFile({
          filePath: file.path,
          encoding: 'utf8',
          success: (r) => {
            try {
              this.install(JSON.parse(r.data))
            } catch {
              app.error(this, '无法读取，请核对文件格式')
            }
          },
          fail: () => app.error(this, '文件读取失败'),
        })
      },
    })
  },
  backup() {
    return exportProject(this, { type: 'workspaceExport' })
  },
  async confirmOpening() {
    const w = this.data.workspace
    if (
      await ask(
        w.role === 'leader' ? '领队确认排班' : '转发人启用登记',
        w.name + ' · 请核对班次人手和登记时段。',
      )
    ) {
      return this.send({
        type: 'workspaceAct',
        revision: w.revision,
        epoch: w.epoch,
        operation: { type: 'confirmOpening', step: w.role },
      })
    }
  },
  async attendance(e) {
    const w = this.data.workspace
    const r = w.rows[Number(e.currentTarget.dataset.index)]
    if (!r) return
    const approve = w.role === 'reviewer'
    const operation = { type: approve ? 'approve' : 'checkin', person: r.person, shiftId: r.shiftId }
    if (e.currentTarget.dataset.paper === 'yes') {
      operation.type = 'backfill'
      operation.actual = await input('实际到场时间（北京时间）', 'YYYY-MM-DD HH:mm', r.start)
      if (!operation.actual) return
      operation.reason = await input('核对原始签到表', '请填写补录原因与依据')
      if (!operation.reason) return
    }
    if (approve) {
      const minutes = await input('核定服务分钟', '最多 ' + r.maximum + ' 分钟', String(r.maximum))
      if (minutes === null) return
      operation.minutes = Number(minutes)
    }
    if (
      await ask(
        approve ? '确认核定' : operation.type === 'backfill' ? '确认补录' : '确认签到',
        r.name + ' · ' + r.role + ' · ' + r.start + (approve ? ' · ' + operation.minutes + ' 分钟' : ''),
      )
    )
      return this.send({
        type: 'workspaceAct',
        revision: w.revision,
        epoch: w.epoch,
        page: w.page,
        operation,
      })
  },
  async movement(e) {
    const w = this.data.workspace
    const { id, type, shipment } = e.currentTarget.dataset
    const row = w.rows.find((r) => r.id === Number(id))
    if (!row) return
    const label = { pledge: '承诺', withdraw: '撤回未发', ship: '发出', receive: '实收' }[type]
    const entry = { type, id: row.id }
    let detail = ''
    if (type === 'receive') {
      const parcel = row.split.incoming.find((s) => s.shipment === Number(shipment))
      if (!parcel) return
      entry.shipment = parcel.shipment
      detail = ' · #' + parcel.shipment + ' ' + parcel.from + ' → ' + w.actor
    }
    if (type === 'ship') {
      entry.to = await input('接收方代号', '请核对对方的执行人代号')
      if (!entry.to) return
      detail = ' · ' + w.actor + ' → ' + entry.to
    }
    const value = await input('本次' + label + '数量', '按实际数量登记，须为正整数')
    if (!value) return
    entry.quantity = Number(value)
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1)
      return app.error(this, '数量须为正整数')
    if (
      await ask(
        '确认' + label,
        row.resource + ' × ' + entry.quantity + detail + '。分批记录不能整单改派或重置。',
      )
    )
      return this.send({
        type: 'workspaceAct',
        revision: w.revision,
        epoch: w.epoch,
        page: w.page,
        operation: entry,
      })
  },
  async task(e) {
    const { id, stage } = e.currentTarget.dataset
    const workspace = this.data.workspace
    const row = workspace.rows.find((r) => r.id === Number(id))
    if (!row) return
    const operation =
      stage === 'claim' ? { type: 'claim', id: row.id } : { type: 'progress', id: row.id, stage }
    if (stage === 'issue') {
      operation.note = await input('登记异常', '说明需协调的事项，勿填敏感信息')
      if (operation.note === null) return
    }
    if (stage === 'done') {
      operation.confirmedBy = row.confirmer
      if (row.quantified) {
        operation.confirmedBy = await input('实际接收方代号', '请核实后填写', row.confirmer)
        if (!operation.confirmedBy) return
        const quantity = await input('整单实收数量', '未收齐请登记异常或分批办理')
        if (!quantity) return
        operation.received = Number(quantity)
        if (operation.received !== row.units) return app.error(this, '尚未收齐，请登记异常或分批办理')
      }
    }
    const action = {
      claim: '认领任务',
      active: '开始执行',
      issue: '提交异常',
      done: '已与服务对象确认完成',
    }[stage]
    if (await ask(action, workspace.area + ' · ' + row.resource + ' × ' + row.units))
      return this.send({
        type: 'workspaceAct',
        revision: workspace.revision,
        epoch: workspace.epoch,
        page: workspace.page,
        operation,
      })
  },
})
