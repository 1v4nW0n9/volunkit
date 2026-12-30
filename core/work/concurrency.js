// A short server-owned history of write targets helps prove independence.
// It never travels in handoff files and contains neither form data nor names.
// Missing history is a reason to require a refresh, never to guess.
const { ensure, object } = require('../validate')
const { operations } = require('./fulfillment')
const WINDOW = 128

function effect(grant, cmd, revision) {
  const batchId = grant.role === 'admin' ? cmd.batchId : grant.batchId
  const head = { revision, batchId }
  if (['checkin', 'backfill', 'approve', 'correctAttendance'].includes(cmd.type))
    return { ...head, kind: 'attendance', person: cmd.person, shiftId: cmd.shiftId }
  if (cmd.type === 'submit' || (cmd.type === 'add' && cmd.kind === 'demands'))
    return { ...head, kind: 'register' }
  if (['assign', 'assignArea', 'claim', 'progress', ...operations].includes(cmd.type))
    return { ...head, kind: 'task' }
  return { ...head, kind: 'other' }
}
function independent(current, other) {
  if (current.batchId !== other.batchId) return true
  if (other.kind === 'other') return false
  if (current.kind === 'register') return true
  if (current.kind !== 'attendance') return false
  return (
    other.kind !== 'attendance' || current.shiftId !== other.shiftId || current.person !== other.person
  )
}
// All checks run after authorization, within the write transaction. Domain
// rules are evaluated again on the latest state even for independent writes.
function checkRevision(project, grant, revision, cmd, history = []) {
  object(cmd, '操作内容')
  if (grant.role === 'intake' || project.revision === revision) return
  const valid = Number.isSafeInteger(revision) && revision > 0 && revision < project.revision
  const target = effect(grant, cmd, project.revision + 1)
  const batch = project.batches.find((b) => b.id === target.batchId)
  if (valid && batch && !['brand', 'batch', 'configure', 'allocate'].includes(cmd.type)) {
    if (['claim', 'progress', 'assign', ...operations].includes(cmd.type)) {
      const row = batch.demands.find((r) => r.id === cmd.id)
      if (row && row.version <= revision) return
    } else {
      if (!project.audit.slice(revision).some((entry) => entry.batchId === batch.id)) return
      const changes = history.filter((e) => e.revision > revision)
      if (
        changes.length === project.revision - revision &&
        changes.every((e, i) => e.revision === revision + i + 1 && independent(target, e))
      )
        return
    }
  }
  ensure(false, 'STALE', '这项内容已有新版本。请刷新并核对记录，再决定是否重试')
}
module.exports = { effect, checkRevision, WINDOW }
