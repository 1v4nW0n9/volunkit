// A transfer has exactly one terminal result. Expiry is effective at the
// deadline even without traffic. Reads never write; the first successful
// organization change after the deadline records it in the same journal row.
const { notify } = require('../event-helpers')

const reasons = {
  member_suspended: '接任人的成员资格已暂停',
  admin_revoked: '接任人的业务管理任职已解除',
  cancelled: '原管理人已取消',
  expired: '超过 24 小时未接收',
  recovery: '部署方已办理应急恢复',
}

function finishOffer(state, ctx, reason) {
  const org = state.organization
  const offer = org.offer
  if (!offer) return null
  const recovery = reason === 'recovery'
  if (offer.expires <= ctx.now) reason = 'expired'
  if (!reason) return null
  org.offer = null
  const result = reason === 'accepted' ? 'accepted' : reason === 'expired' ? 'expired' : 'cancelled'
  const endedOffer = { id: offer.id, reason, result }
  // A successful acceptance has its own confirmation with the resulting
  // permissions. Do not mix it with an automatic termination message.
  if (reason !== 'accepted') {
    const message =
      '超级管理员移交 #' +
      offer.id +
      (reason === 'expired' ? ' 已到期。' : ' 已中止。') +
      reasons[reason] +
      '。' +
      (recovery ? '' : '原管理人不变。')
    const linked = ['member_suspended', 'admin_revoked'].includes(reason)
    notify(
      state,
      ctx,
      offer.from,
      null,
      linked ? '超级管理员移交 #' + offer.id + ' 已中止，管理人不变。请到变更记录核对。' : message,
    )
    if (!linked) notify(state, ctx, offer.to, null, message)
  }
  return { offer, endedOffer }
}
module.exports = { finishOffer }
