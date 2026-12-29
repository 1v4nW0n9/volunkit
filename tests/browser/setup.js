const path = require('node:path')
const fs = require('node:fs')
const { build } = require('../../tools/build')

// Never use a team's dist/ in screenshots, traces, or the test runner.
module.exports = async function setup() {
  const root = path.resolve(__dirname, '../..')
  const base = path.join(root, '.local')
  fs.mkdirSync(base, { recursive: true })
  const out = fs.mkdtempSync(path.join(base, 'ui-test-'))
  const cleanup = () => fs.rmSync(out, { recursive: true, force: true })
  try {
    build({ out, dir: path.join(root, 'examples') })
    process.env.VOLUNKIT_UI_BUILD = out
    return cleanup
  } catch (error) {
    cleanup()
    throw error
  }
}
