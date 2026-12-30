const { restore } = require('../core/work/portable')

// Persisted rows are immutable. Reuse an in-process snapshot only while no
// other connection has committed. Keep pending writes out of the committed cache.
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child)
    Object.freeze(value)
  }
  return value
}
function projects(db) {
  const generation = db.prepare('PRAGMA data_version')
  const fetch = db.prepare('SELECT data FROM workspace WHERE id=1')
  let current, pending
  function read() {
    if (pending) return pending.project
    const version = generation.get().data_version
    if (current?.version !== version) {
      const data = fetch.get()?.data
      current = { version, project: data ? freeze(restore(JSON.parse(data))) : null }
    }
    return current.project
  }
  function persist(project, encoded) {
    if (project)
      db.prepare('INSERT OR REPLACE INTO workspace VALUES(1,?)').run(encoded ?? JSON.stringify(project))
    else db.exec('DELETE FROM workspace')
    pending = { project: freeze(project), version: generation.get().data_version }
  }
  return {
    read,
    persist,
    commit() {
      if (pending) current = pending
      pending = undefined
    },
    abort() {
      pending = undefined
    },
  }
}
module.exports = { projects }
