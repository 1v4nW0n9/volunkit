const { ask } = require('./ui')

// Keep the target displayed in both confirmations, and send exactly the
// version that the operator saw before opening the first dialog.
async function changeManager(page, version, member, action) {
  const transfer = action === 'opsOffer'
  const renew = action === 'opsRenew'
  const grant = action === 'opsAppoint' || renew
  const identity = member.name + '\n' + (member.userId || member.id)
  const title = transfer
    ? '移交超级管理员'
    : renew
      ? '续任业务管理员'
      : grant
        ? '任命业务管理员'
        : '撤销业务管理员'
  const consequence = transfer
    ? '接收前原权限不变，24 小时内可以取消。接收后你将退出管理，接任人保管管理权。双方的在册状态、资质和业务岗位保留。'
    : grant
      ? '资质和任期有效时可管理成员、审核活动、查看并导出业务记录。无权任免管理员，不自动取得领队或资质。'
      : '下一次请求即失去管理权限。保留在册状态、业务岗位和单独授予的协作项目权限。涉及该账号的待接收移交将取消。'
  if (!(await ask('请核对成员身份', identity + '\n已与本人当面或通过可信渠道核对账号？', '已核对')))
    return
  if (
    !(await ask(
      title,
      identity + '\n' + consequence,
      transfer ? '发起移交' : renew ? '确认续任' : grant ? '确认任命' : '确认撤销',
    ))
  )
    return
  const reply = await getApp().run(
    page,
    {
      type: action,
      confirmed: true,
      opsVersion: version,
      userId: member.userId || member.id,
      ...(transfer ? {} : { position: 'admin' }),
    },
    transfer ? '已发起，等待对方接收' : renew ? '已续任' : grant ? '已任命' : '已撤销',
  )
  await page.refresh()
  return reply
}

module.exports = { changeManager }
