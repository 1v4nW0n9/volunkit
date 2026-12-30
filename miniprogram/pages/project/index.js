const { ask, input, pageBase, exportProject } = require('../../ui')
const app = getApp()
Page({
  ...pageBase(),
  async send(cmd) {
    const reply = await app.run(this, cmd)
    if (!reply?.workspace) {
      if (!this.sending) this.setData({ workspace: null, error: '请下拉刷新核对当前权限与任务进度' })
      return
    }
    const workspace = reply.workspace
    const index = Math.max(0, workspace.batches?.findIndex((b) => b.id === this.data.batch?.id) || 0)
    this.setData({
      workspace,
      error: '',
      batch: workspace.batches?.[index] || null,
      area: '',
      member: null,
    })
  },
  refresh() {
    return this.send({ type: 'workspaceView' })
  },
  pickBatch(e) {
    this.setData({ batch: this.data.workspace.batches[Number(e.detail.value)], area: '' })
  },
  pickMember(e) {
    this.setData({ member: this.data.workspace.members[Number(e.detail.value)] })
  },
  pickArea(e) {
    this.setData({ area: this.data.batch.areas[Number(e.detail.value)] })
  },
  async grant() {
    const { member, batch, area } = this.data
    if (!member || !batch || !area) return
    const prior = this.data.workspace.grants.find((g) => g.userId === member.id)
    const actor = await input(
      '接续已有任务',
      '可填原项目的执行人代号，留空自动分配',
      prior ? prior.actor : '',
    )
    if (actor === null) return
    if (
      await ask(
        '更新任务权限',
        member.name +
          ' · ' +
          batch.name +
          ' · ' +
          area +
          '。将替换原权限，并允许查看本组指派给该代号的任务。',
      )
    )
      return this.send({ type: 'workspaceGrant', userId: member.id, batchId: batch.id, area, actor })
  },
  async revoke(e) {
    if (await ask('撤销权限', '已完成的记录会保留。'))
      return this.send({ type: 'workspaceGrant', userId: e.currentTarget.dataset.id, area: '' })
  },
  async install(project) {
    if (!project || project.format !== 'volunkit-project-1')
      return app.error(this, '请先用离线工具升级为项目交接文件')
    if (
      await ask(
        '导入同一团队的项目',
        String(project.title) +
          ' · 第 ' +
          project.revision +
          ' 版。先停止原端写入并保留备份，迁入后需重新授权。',
      )
    )
      return this.send({ type: 'workspaceInstall', project })
  },
  chooseFile() {
    if (!wx.chooseMessageFile) return app.error(this, '请升级微信或使用支持文件选择的设备')
    wx.chooseMessageFile({
      count: 1,
      type: 'file',
      extension: ['json'],
      success: (res) => {
        const file = res.tempFiles[0]
        if (!file || file.size > 800 * 1024) return app.error(this, '超过微信试点容量，请继续使用网页版')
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
    if (stage === 'done') operation.confirmedBy = row.confirmer
    const action = {
      claim: '认领任务',
      active: '开始执行',
      issue: '提交异常',
      done: '已与服务对象确认完成',
    }[stage]
    if (await ask(action, workspace.area + ' · ' + row.resource + ' × ' + row.units))
      return this.send({ type: 'workspaceAct', revision: workspace.revision, operation })
  },
})
