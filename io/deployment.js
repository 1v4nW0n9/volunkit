const { zipSync, unzipSync, strFromU8, strToU8 } = require('fflate')
const { validateConfig, ART } = require('../core/config')
const { ensure, copy } = require('../core/validate')
const { defaults, policy } = require('../core/work/plan')
function fillShell(shell, data) {
  const marker = 'id="site">null</script>'
  ensure(shell.includes(marker), 'BUILD', '请重新下载完整的离线工具包')
  // Use a callback so "$&", "$'" and similar user-entered text stay literal.
  return shell.replace(
    marker,
    () => 'id="site">' + JSON.stringify(data).replace(/</g, '\\u003c') + '</script>',
  )
}
// Only reusable settings cross the boundary. Do not copy the work session,
// roster, time window, notices, assignments, history or project identity.
function starter({ teamKey, team, title, color }, { name, plan }) {
  const settings = defaults(plan.form)
  for (const key of [
    'areaLabel',
    'role',
    'resource',
    'shifts',
    'hours',
    'limit',
    'perAccount',
    'children',
    'areas',
    'resources',
  ])
    settings[key] = plan[key]
  if (plan.opening) settings.opening = plan.opening
  return {
    teamKey,
    team,
    title,
    color,
    name,
    plan: policy(settings),
    strategy: plan.strategy,
    restricted: !!plan.roster.length,
  }
}
function decode(text) {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
}
function configure(config, identity) {
  const result = copy(config)
  if (identity) {
    const t = result.team
    t.key = identity.teamKey
    t.brand.team = identity.team
    t.theme.primary = identity.color
  }
  return validateConfig(result)
}
// The shell comes only from the local build. Its JSON and embedded assets
// are the only mutable parts. No application data goes into the ZIP file.
async function wechat(shell, config, appId, envId) {
  ensure(/^wx[a-f0-9]{16}$/.test(appId), 'CLOUD', '请检查小程序 AppID')
  ensure(/^[a-z0-9][a-z0-9_-]{2,62}$/i.test(envId), 'CLOUD', '请使用云环境 ID')
  const packed = configure(config)
  const files = unzipSync(decode(shell))
  const get = (path) => JSON.parse(strFromU8(files[path]).replace(/^module\.exports = /, ''))
  const set = (path, value, js = false) => {
    files[path] = strToU8((js ? 'module.exports = ' : '') + JSON.stringify(value) + '\n')
  }
  const project = get('project.config.json')
  const site = get('miniprogram/site.js')
  const navigation = get('miniprogram/app.json')
  const assets = new Map()
  async function image(value) {
    if (['sprout', ...ART].includes(value)) return value
    if (assets.has(value)) return assets.get(value)
    const type = value.startsWith('data:image/png') ? 'png' : 'jpg'
    // Match tools/build.js and the packed template validator. Using the
    // file's content keeps existing event references stable across rebuilds.
    ensure(globalThis.crypto?.subtle, 'CONFIG', '请用现代浏览器在本机打开 HTML 以准备自定义插图')
    const bytes = decode(value.split(',')[1])
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
    const id = 'image_' + Array.from(digest.slice(0, 8), (n) => n.toString(16).padStart(2, '0')).join('')
    const location = '/assets/' + id + '.' + type
    files['miniprogram' + location] = bytes
    site.images[id] = location
    assets.set(value, id)
    return id
  }
  const { team } = packed
  for (const key of ['logo', 'cover']) team.brand[key] = await image(team.brand[key])
  for (const tpl of packed.templates) tpl.art = await image(tpl.art)
  set('project.config.json', { ...project, appid: appId, projectname: team.key })
  set('miniprogram/site.js', { ...site, config: packed, demo: false, envId }, true)
  set('miniprogram/app.json', { ...navigation, navigationBarTitleText: team.brand.name })
  set('cloudfunctions/volunkit/deployment.json', { appId, config: packed })
  const bytes = Object.entries(files).reduce(
    (n, [k, v]) => n + (k.startsWith('miniprogram/') ? v.length : 0),
    0,
  )
  ensure(bytes < 2 * 1024 * 1024, 'SIZE', '小程序主包超过 2 MB，请压缩插图')
  return zipSync(files, { level: 5, mtime: new Date(2020, 0, 1) })
}
module.exports = { configure, decode, wechat, fillShell, starter }
