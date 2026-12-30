// Called under BEGIN IMMEDIATE. Use server time and the authenticated invitation
// ID, never a self-reported name, client IP or user-agent. An accepted receipt
// may be replayed after either limit without reserving another slot.
const { ensure } = require('../core/validate')
const WINDOW = 60 * 1000
const PER_MINUTE = 60
const MAX_INTAKE = 500

function intakeBudget(db) {
  db.exec('CREATE TABLE IF NOT EXISTS intake_rate(link INTEGER PRIMARY KEY, attempts TEXT NOT NULL)')
  const replay = db.prepare('SELECT 1 FROM receipts WHERE link=? AND requestId=?')
  const accepted = db.prepare('SELECT COUNT(*) AS n FROM receipts WHERE link=?')
  const get = db.prepare('SELECT attempts FROM intake_rate WHERE link=?')
  const put = db.prepare('INSERT OR REPLACE INTO intake_rate(link,attempts) VALUES(?,?)')
  return (grant, requestId, now) => {
    if (grant.role !== 'intake') return false
    if (
      typeof requestId === 'string' &&
      /^[\w-]{8,80}$/.test(requestId) &&
      replay.get(grant.id, requestId)
    )
      return false
    const limit = grant.intakeLimit ?? MAX_INTAKE
    ensure(accepted.get(grant.id).n < limit, 'INTAKE_LIMIT', '此登记入口已达到总量上限，请联系负责人')
    const times = JSON.parse(get.get(grant.id)?.attempts || '[]').filter((t) => t > now - WINDOW)
    ensure(times.length < PER_MINUTE, 'RATE', '此入口登记较多，请一分钟后再试')
    times.push(now)
    put.run(grant.id, JSON.stringify(times))
    return true
  }
}
module.exports = { intakeBudget, MAX_INTAKE }
