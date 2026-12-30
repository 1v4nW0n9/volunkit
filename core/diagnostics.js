// Do not pass names, messages, credentials, SDK objects or user-supplied
// operations through to logs. A missing log sink must not mask a response.
const names = ['Error', 'TypeError', 'RangeError', 'SyntaxError', 'RuleError']
const codes = [
  'ERR_SQLITE_ERROR',
  'ERR_SQLITE_BUSY',
  'ETIMEDOUT',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENOSPC',
  'DATABASE_TRANSACTION_CONFLICT',
  'STORAGE',
  'BUSY',
  'SERVER',
]
function diagnostic(log, error, op, known, fallback) {
  if (typeof log !== 'function') return
  const name = names.includes(error?.name) ? error.name : 'Error'
  const code = [error?.code, error?.errCode].find((v) => codes.includes(v)) || fallback
  try {
    log({ name, operation: known.includes(op) ? op : 'unknown', code })
  } catch {
    /* Do not retry a write if its log sink is unavailable. */
  }
}
module.exports = { diagnostic }
