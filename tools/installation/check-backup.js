const path = require('node:path')
require('../check-backup').main(path.join(__dirname, 'cloudfunctions/volunkit/deployment.json'))
