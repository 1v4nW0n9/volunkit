const { ensure, object, keys, text, integer, oneOf, identifier, copy } = require('./validate')
const org = require('./organization/policy')

const ART = ['estuary', 'forest', 'night', 'meadow']
const TERMS = ['owner', 'admin', 'publisher', 'member', 'household', 'individual']
const NAV = ['events', 'inbox', 'profile']

function fields(value, names, label, limit) {
  keys(value, names, label)
  for (const name of names) text(value[name], label + '.' + name, limit)
}

function image(value, choices, label, packed = false) {
  if (
    choices.includes(value) ||
    (packed && typeof value === 'string' && /^image_[a-f0-9]{16}$/.test(value))
  )
    return
  ensure(
    typeof value === 'string' &&
      value.length <= 280000 &&
      /^data:image\/(?:png;base64,iVBORw0KGgo|jpeg;base64,\/9j\/)[A-Za-z0-9+/]+={0,2}$/.test(value) &&
      Math.floor((value.split(',')[1].replace(/=+$/, '').length * 3) / 4) <= 200 * 1024,
    'INVALID',
    label + '只能用内置插图或不超过 200 KB 的 PNG、JPEG',
  )
}

function validateTeam(t) {
  keys(
    t,
    [
      'schemaVersion',
      'key',
      'brand',
      'theme',
      'terms',
      'navigation',
      'inviteTitle',
      'card',
      'qualifications',
      'operations',
    ],
    'team',
  )
  ensure(t.schemaVersion === 1, 'INVALID', '团队配置版本不支持')
  identifier(t.key, '部署标识')
  keys(t.brand, ['name', 'team', 'headline', 'tagline', 'logo', 'cover'], '品牌')
  text(t.brand.name, '产品名', 20)
  text(t.brand.team, '团队名', 32)
  text(t.brand.headline, '首页标题', 30)
  text(t.brand.tagline, '标语', 80)
  image(t.brand.logo, ['sprout'], '标志')
  image(t.brand.cover, ART, '封面')
  keys(t.theme, ['primary', 'accent', 'font', 'radius', 'layout'], '主题')
  for (const color of [t.theme.primary, t.theme.accent]) {
    ensure(
      typeof color === 'string' && /^#[a-f0-9]{6}$/i.test(color),
      'INVALID',
      '颜色需采用六位十六进制格式',
    )
  }
  oneOf(t.theme.font, ['sans', 'serif'], '字体')
  integer(t.theme.radius, '圆角', 0, 28)
  oneOf(t.theme.layout, ['cover', 'compact'], '布局')
  fields(t.terms, TERMS, '称谓', 12)
  fields(t.navigation, NAV, '导航', 6)
  text(t.inviteTitle, '邀请标题', 56)
  ensure(t.inviteTitle.includes('{title}'), 'INVALID', '邀请标题需保留 {title}')
  keys(t.card, ['name', 'prefix'], '纪念卡')
  text(t.card.name, '纪念卡名称', 20)
  ensure(
    typeof t.card.prefix === 'string' && /^[A-Z0-9-]{1,12}$/.test(t.card.prefix),
    'INVALID',
    '编号前缀应为 1 到 12 位大写字母、数字或短横线',
  )
  object(t.qualifications, '资质')
  ensure(Object.keys(t.qualifications).length <= 16, 'INVALID', '最多设置 16 种资质')
  for (const key of Object.keys(t.qualifications)) {
    identifier(key, '资质标识')
    text(t.qualifications[key], '资质名称', 18)
  }
  if (t.operations !== undefined) org.validateOrganization(t, t.operations)
  return t
}

function validateTemplate(t, team, packed = false) {
  keys(
    t,
    [
      'id',
      'version',
      'name',
      'art',
      'minutes',
      'publication',
      'staff',
      'audience',
      'opening',
      'settlement',
    ],
    '模板',
  )
  identifier(t.id, '模板标识')
  integer(t.version, '模板版本', 1, 999999)
  text(t.name, '模板名称', 18)
  image(t.art, ART, '模板插画', packed)
  integer(t.minutes, '计划时长', 1, 1440)
  org.publication(t.publication)
  const s = t.staff
  keys(s, ['role', 'minimum', 'maximum', 'signup', 'requires'], '招募规则')
  text(s.role, '岗位名称', 12)
  integer(s.minimum, '最低人数', 1, 500)
  if (s.maximum !== null) integer(s.maximum, '人数上限', s.minimum, 500)
  oneOf(s.signup, ['instant', 'review', 'assigned'], '报名方式')
  const certs = Object.keys(team.qualifications)
  ensure(
    Array.isArray(s.requires) && new Set(s.requires).size === s.requires.length,
    'INVALID',
    '资质列表无效',
  )
  for (const key of s.requires) oneOf(key, certs, '所需资质')
  keys(t.opening, ['approvals', 'leadMinutes'], '开放规则')
  if (t.opening.leadMinutes !== undefined) {
    ensure(t.audience, 'INVALID', '无外部预约时无需设置开放时间')
    integer(t.opening.leadMinutes, '提前开放分钟', 1, 525600)
  }
  const steps = t.opening.approvals
  ensure(
    Array.isArray(steps) &&
      steps.every((x) => typeof x === 'string') &&
      [[], ['event_owner'], ['publisher'], ['event_owner', 'publisher']].some(
        (v) => JSON.stringify(v) === JSON.stringify(steps),
      ),
    'INVALID',
    '开放顺序应为自动、本人确认、转发人确认或依次确认',
  )
  if (t.audience === null) {
    ensure(steps.length === 0, 'INVALID', '无外部报名时不能设置对外确认')
  } else {
    keys(t.audience, ['unit', 'capacity'], '预约规则')
    const { unit, capacity } = t.audience
    oneOf(unit, ['household', 'individual'], '报名单位')
    if (unit === 'household') {
      keys(capacity, ['children', 'people'], '家庭容量')
      integer(capacity.children, '儿童名额')
      if (capacity.people !== null) integer(capacity.people, '总人数上限', 2, 2000)
    } else {
      keys(capacity, ['people'], '个人容量')
      integer(capacity.people, '听众名额')
    }
  }
  keys(t.settlement, ['hours', 'grant'], '结算规则')
  oneOf(t.settlement.hours, ['approved_minutes', 'none'], '工时规则')
  if (t.settlement.grant !== null) oneOf(t.settlement.grant, certs, '培训资质')
  ensure(
    t.settlement.grant === null || t.settlement.hours === 'none',
    'INVALID',
    '授予资质的场次不记服务工时',
  )
  return t
}

function validateConfig(config) {
  keys(config, ['team', 'templates'], '配置')
  validateTeam(config.team)
  ensure(
    Array.isArray(config.templates) && config.templates.length > 0 && config.templates.length <= 16,
    'INVALID',
    '请提供 1 到 16 个活动模板',
  )
  const ids = new Set()
  for (const item of config.templates) {
    validateTemplate(item, config.team)
    ensure(!ids.has(item.id), 'INVALID', '模板标识重复 ' + item.id)
    ids.add(item.id)
  }
  org.validatePolicy(config, org.policyFromConfig(config))
  return config
}

// Only expose explicit per-event parameters, never accept a client-supplied policy.
function snapshot(config, templateId, overrides = {}, version) {
  const tpl = config.templates.find((t) => t.id === templateId)
  ensure(tpl, 'TEMPLATE', '找不到该活动模板，请刷新后重试')
  ensure(
    version === undefined || tpl.version === version,
    'TEMPLATE',
    '模板已更新，请打开最新版本的小程序再发起活动',
  )
  const rules = copy(tpl)
  const allowed = ['minutes', 'minimum']
  if (rules.audience) allowed.push('people')
  if (rules.audience && rules.audience.unit === 'household') allowed.push('children')
  keys(overrides, allowed, '本场参数')
  if ('minutes' in overrides) rules.minutes = overrides.minutes
  if ('minimum' in overrides) rules.staff.minimum = overrides.minimum
  for (const key of ['people', 'children']) {
    if (key in overrides) rules.audience.capacity[key] = overrides[key]
  }
  return validateTemplate(rules, config.team, true)
}

module.exports = { ART, TERMS, NAV, validateTeam, validateTemplate, validateConfig, snapshot }
