// Shared by the native summary and the full local detail. Buttons and task
// counts should not disagree when a closed event still needs approval.
function staffActions(e, row) {
  const payable =
    e.own && row.checkedAt != null && !row.outcome && ['running', 'closed'].includes(e.stage)
  return {
    decide: e.own && row.status === 'pending' && e.status.live,
    settle: payable && e.hourPolicy === 'approved_minutes',
    grant: payable && !!e.grantName,
  }
}
function needsAction(e, hasPending) {
  return !!(
    e.can.beginPaper ||
    e.can.openPaper ||
    e.can.begin ||
    e.can.reviewHandoff ||
    e.can.confirm ||
    e.can.review ||
    e.can.needsOwner ||
    e.can.resubmit ||
    e.can.checkin ||
    hasPending ||
    (e.own && e.urgent)
  )
}
function card(e, participants) {
  const pending =
    e.own &&
    participants.some((row) => {
      const { decide, settle, grant } = staffActions(e, row)
      return decide || settle || grant
    })
  const { id, title, location, stage, art, template, start, end, signup, interrupted, urgent, own } = e
  const { live, opening, recruiting } = e.status
  return {
    id,
    title,
    location,
    stage,
    art,
    template,
    start,
    end,
    signup,
    interrupted,
    urgent,
    own,
    status: { live, opening, recruiting, ...(e.status.paused ? { paused: true } : {}) },
    can: { confirm: e.can.confirm },
    myBooking: !!e.myBooking,
    myParticipation: e.myParticipation ? { status: e.myParticipation.status } : null,
    task: needsAction(e, pending),
    enrolled: !!e.myParticipation || !!e.myBooking,
    archived: ['closed', 'cancelled'].includes(stage),
  }
}
module.exports = { staffActions, needsAction, card }
