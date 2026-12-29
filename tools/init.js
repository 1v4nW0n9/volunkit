const fs = require('node:fs')
const path = require('node:path')

function init(root) {
  const folder = path.join(root, 'private')
  fs.mkdirSync(folder, { recursive: true })
  for (const file of ['team.json', 'templates.json']) {
    const target = path.join(folder, file)
    if (!fs.existsSync(target))
      fs.copyFileSync(path.join(root, 'examples', file), target, fs.constants.COPYFILE_EXCL)
  }
}

if (require.main === module) {
  init(path.resolve(__dirname, '..'))
  console.log('已初始化 private/team.json 和 private/templates.json，保留已有配置。')
}
module.exports = { init }
