const { parseTime } = require('./validate')

// A term ends at its deadline. A credential is valid through its last
// instant. Report the risk without blocking a future handover or renewal.
function coverageWarning(limit, end, personal = false) {
  if (!limit || (limit.term ? end < limit.at : end <= limit.at)) return ''
  return (
    (personal ? '你的' : '当前负责人的') +
    (limit.term ? '任期' : '岗位资质') +
    '无法覆盖本场结束时间，请提前安排' +
    (limit.term ? '续任' : '资质复核') +
    '或交接。'
  )
}
function formWarning(limit, start, minutes) {
  if (!limit || !Number.isFinite(minutes)) return ''
  const at = parseTime(start)
  return coverageWarning(limit, at + minutes * 60000, true)
}
module.exports = { coverageWarning, formWarning }
