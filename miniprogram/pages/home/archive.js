const { ask, input, exportProject } = require('../../ui')
const app = getApp()
function clearArchive() {
  this.setData({ catalog: null, archive: null })
}
async function archiveList(event) {
  const { mode, page } = event.currentTarget.dataset
  if (mode === 'close') return this.clearArchive()
  const archived = mode === 'stored' || (!mode && this.data.catalog?.archived === true)
  const result = await app.run(this, { type: 'archiveList', archived, page: Number(page || 0) })
  if (result?.catalog && this.data.view.me.admin && this.data.tab === 'profile')
    this.setData({ catalog: result.catalog, archive: null })
}
async function archiveAction(event) {
  const { index, action, page } = event.currentTarget.dataset
  const { catalog, archive } = this.data
  if (!catalog || this.sending || !this.data.view.me.admin) return
  if (action === 'back') return this.setData({ archive: null })
  const row = index === undefined ? archive : catalog.rows[index]
  if (!row) return
  const ref = { eventId: row.id, revision: row.revision }
  if (action === 'view') {
    const reply = await app.run(this, { type: 'archiveView', ...ref, page: Number(page || 0) })
    if (reply?.archive && this.data.catalog === catalog) this.setData({ archive: reply.archive })
    return
  }
  if (action === 'export') return exportProject(this, { type: 'archiveExport', ...ref })
  const restoring = action === 'restore'
  const cmd = { type: restoring ? 'restoreEvent' : 'archiveEvent', ...ref }
  if (restoring) {
    const reason = await input('填写恢复原因', '恢复到历史列表，不重新开放或入账')
    if (reason === null) return
    cmd.reason = reason
  } else if (action !== 'save' || row.blocked) return
  const tip = restoring
    ? '将恢复原结束或取消状态，已核定工时保持不变。'
    : '将从成员活动列表移除。管理员可查阅和恢复，个人服务记录保留。请先核对培训结果并备份。'
  if (
    !(await ask(restoring ? '恢复到历史列表' : '只读归档', row.title + ' · ' + row.start + '\n' + tip))
  )
    return
  const reply = await app.run(this, cmd, restoring ? '活动已恢复' : '已归档')
  if (!reply?.catalog) return
  await this.refresh()
  if (this.data.view.me.admin && this.data.tab === 'profile' && !this.data.error)
    this.setData({ catalog: reply.catalog, archive: null })
}
module.exports = { clearArchive, archiveList, archiveAction, onHide: clearArchive }
