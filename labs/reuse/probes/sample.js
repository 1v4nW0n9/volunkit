// Save the unmodified ExcelJS experiment output for manual interoperability checks.
// Always use the project's fake records, never read private/ or a user-supplied path.
const fs = require('node:fs/promises')
const path = require('node:path')
const { fixture } = require('../../../tests/fixture')
const { exportExample } = require('./records')

async function sample() {
  const f = fixture()
  const token = f.open()
  f.reserve(token)
  f.reserve(token, 'second', { name: '已取消', adults: 2, children: 1 })
  f.act('second', 'release')
  const event = f.state().events.find((item) => item.id === f.family)
  f.tick(event.startsAt - f.now())
  f.act('owner', 'start')
  f.act('member', 'checkin', { code: '628316' })
  f.tick(105 * 60000)
  f.act('owner', 'settle', { userId: 'member', minutes: 105 })
  return exportExample(f.event('owner'), f.send('admin', 'report').csv)
}

if (require.main === module) {
  const output = path.join(__dirname, '../../../dist/reuse-example.xlsx')
  sample().then(async (bytes) => {
    await fs.mkdir(path.dirname(output), { recursive: true })
    await fs.writeFile(output, bytes, { flag: 'wx' })
    console.log('虚构样表  dist/reuse-example.xlsx')
  })
}
