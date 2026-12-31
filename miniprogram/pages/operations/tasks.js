const { input } = require('../../ui')
const app = getApp()

module.exports = {
  async assign(event) {
    const org = this.data.org
    const term = org.terms.rows[event.currentTarget.dataset.index]
    const title = await input('分派任务', '写明具体工作，不填个人敏感信息')
    if (!title) return
    return this.commit(
      { type: 'opsAssign', userId: term.userId, position: term.position, title },
      '请核对执行人',
      term.positionName + ' · ' + term.name + '\n' + term.userId + '\n' + title,
      '分派',
      org.version,
    )
  },
  async task(event) {
    const { index, type, decision } = event.currentTarget.dataset
    const org = this.data.org
    const t = org.tasks.rows[index]
    const cmd = { type, taskId: t.id }
    let title = '接收运营任务'
    let message = t.title + ' · ' + t.name
    if (type === 'opsSubmit') {
      title = '提交他人核定'
      cmd.outcome = await input('实际完成的工作', '填写结果，避免写入隐私信息')
      if (!cmd.outcome) return
      const minutes = await input('申报服务分钟', '不计工时请填 0')
      if (minutes === null) return
      if (!/^\d{1,4}$/.test(minutes) || Number(minutes) > 1440)
        return app.error(this, '请填写 0 至 1440 的整数分钟')
      cmd.minutes = Number(minutes)
      message += '\n' + cmd.outcome + ' · ' + minutes + ' 分钟'
    } else if (type === 'opsReassign') {
      title = '转派运营任务'
      cmd.userId = await input('接任人账号', '同一岗位的在任成员账号，重新任职后可重派给本人')
      if (!cmd.userId) return
      message += '\n转派给 ' + cmd.userId + '，原执行人退出。'
    } else if (type === 'opsVerify' || type === 'opsCloseTask') {
      const cancel = type === 'opsCloseTask'
      if (!cancel) cmd.accept = decision === 'yes'
      title = cancel ? '终止任务' : cmd.accept ? '核定工作与工时' : '退回重填'
      if (cmd.accept) message += '\n' + t.outcome + '\n核定 ' + t.minutes + ' 分钟，不能重复入账。'
      else {
        cmd.reason = await input(title, '请填写原因')
        if (!cmd.reason) return
        message += '\n' + cmd.reason
      }
    }
    return this.commit(cmd, title, message, '确认', org.version)
  },
}
