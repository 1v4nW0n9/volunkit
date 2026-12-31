// Resolve references from the record shown when the form opened. Never
// substitute a fresher version in a confirmation dialog or a retry.
const { localTime, parseTime } = require('../core/validate')

// The editor shows a date; a verified roster can include a more precise
// timestamp. An unrelated role change must not silently extend that expiry.
function qualificationDeadline(previous, date) {
  if (!date) return null
  if (Number.isSafeInteger(previous) && localTime(previous).slice(0, 10) === date) return previous
  return parseTime(date + ' 23:59') + 59999
}

function references(event, type, fields) {
  if (!event) return {}
  if (type === 'confirm') return { openingVersion: event.openingVersion ?? 0 }
  if (type === 'offerHandoff' || type === 'takeover')
    return { proposal: event.proposalVersion ?? event.handoff?.version ?? 0 }
  if (type === 'review' || type === 'resubmit') return { reviewVersion: event.reviewVersion ?? 0 }
  if (type === 'decide')
    return {
      participationId: event.roster?.find((p) => p.userId === fields.userId && p.status === 'pending')
        ?.id,
    }
  if (type === 'withdraw') return { participationId: event.myParticipation?.id }
  if (type === 'release') return { bookingId: event.myBooking?.id }
  if (type === 'deliver')
    return {
      receiptVersion: event.reservations?.find((b) => b.id === fields.bookingId)?.receiptVersion ?? 0,
    }
  return {}
}
module.exports = { references, qualificationDeadline }
