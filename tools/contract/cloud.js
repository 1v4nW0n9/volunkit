const cloud = require('wx-server-sdk')
const { probe } = require('./probe')
const { storageProbe } = require('./storage')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
// Test-console invocation only. Input never supplies the target, tenant,
// database, document ID, identity or concurrency.
exports.main = async () => {
  const environment = process.env.TCB_ENV
  const backend = process.env.VOLUNKIT_CONTRACT_BACKEND
  const scenario = process.env.VOLUNKIT_CONTRACT_CASE || 'bookings'
  if (
    cloud.getWXContext().OPENID ||
    !environment ||
    process.env.VOLUNKIT_CONTRACT_ENV !== environment ||
    !['document', 'pg-document'].includes(backend) ||
    !['bookings', 'shards'].includes(scenario)
  )
    return { passed: false, code: 'NOT_CONFIGURED' }
  try {
    const db = cloud.database({ throwOnNotFound: false })
    if (scenario === 'shards') {
      const shards = await storageProbe(db)
      return { backend, passed: shards.passed, shards }
    }
    const lastPlace = await probe(db, 12, 1)
    const openPlaces = await probe(db, 30, 30)
    return { backend, passed: lastPlace.passed && openPlaces.passed, lastPlace, openPlaces }
  } catch {
    return { backend, passed: false, code: 'CONTRACT_FAILED' }
  }
}
