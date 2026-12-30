const cloud = require('wx-server-sdk')
const { probe } = require('./probe')
cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV, throwOnNotFound: false })
// Test-console invocation only. Input never supplies the target, tenant,
// database, document ID, identity or concurrency.
exports.main = async () => {
  const environment = process.env.TCB_ENV
  const backend = process.env.VOLUNKIT_CONTRACT_BACKEND
  if (
    cloud.getWXContext().OPENID ||
    !environment ||
    process.env.VOLUNKIT_CONTRACT_ENV !== environment ||
    !['document', 'pg-document'].includes(backend)
  )
    return { passed: false, code: 'NOT_CONFIGURED' }
  try {
    const db = cloud.database({ throwOnNotFound: false })
    const lastPlace = await probe(db, 12, 1)
    const openPlaces = await probe(db, 30, 30)
    return { backend, passed: lastPlace.passed && openPlaces.passed, lastPlace, openPlaces }
  } catch {
    return { backend, passed: false, code: 'CONTRACT_FAILED' }
  }
}
