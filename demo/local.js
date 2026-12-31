const { initialize } = require('../core/organization/governance')
const { install, current, occupancy } = require('../core/organization/appointments')
const { post } = require('../core/organization/policy')
const { readOnly } = require('../core/operations')
const { emptyState, execute } = require('../core/engine')
const { request } = require('../core/request')
const { localTime, ensure } = require('../core/validate')

function people(team) {
  const t = team.terms
  return [
    { id: 'member', name: '林溪', role: t.member },
    { id: 'owner', name: '乔安', role: t.owner },
    { id: 'publisher', name: '石青', role: t.publisher },
    { id: 'guest', name: '小禾', role: '受邀访客' },
    { id: 'admin', name: '陆宁', role: t.admin },
    { id: 'newcomer', name: '夏天', role: '新成员' },
  ]
}

function demoContext(config, actorId, now) {
  return {
    actorId,
    admin: actorId === 'admin',
    bootstrap: 'admin',
    legacyAdmins: ['admin'],
    demo: true,
    now,
    config,
    token: () => 'demo-' + Math.random().toString(36).slice(2) + '-' + Date.now().toString(36),
    code: () => '628316',
  }
}

const sample = {
  family_tour: [
    '漫步河口，寻找白鹭',
    '青屿湿地 · 南门木栈道',
    '沿着河岸寻找白鹭的足迹，观察潮水涨落时的湿地。请自备饮用水、防晒帽和望远镜，提前 10 分钟到达集合点。',
  ],
  patrol: [
    '林间步道巡护',
    '松林步道 · 游客驿站',
    '分组巡查步道，记录沿途的物种与需要修复的设施。请穿防滑鞋，携带手套。',
  ],
  lecture: [
    '星空下的自然笔记',
    '社区书屋 · 一楼报告厅',
    '从城市夜空到身边的夜行动物，分享一次夜间观察的经历。活动面向成人，请提前入场。',
  ],
  training: [
    '新伙伴入门工作坊',
    '青屿社区 · 活动室',
    '一起熟悉活动分工、现场安全和服务记录。完成实操后，由负责人确认培训结果。',
  ],
}

// Isolated demo fixtures. Give the synthetic host and reviewer the actual
// posts required by the team's templates. No demo assignments ship to a team.
function setupPosts(state, config, now, host = 'owner') {
  if (!config.team.operations) return
  const qualifications = Object.fromEntries(
    Object.keys(config.team.qualifications).map((k) => [k, null]),
  )
  state.members.push({ id: 'admin', name: '陆宁', at: now, status: 'active', roles: [], qualifications })
  const ctx = demoContext(config, 'admin', now)
  initialize(state, ctx, { type: 'opsInitialize', requestId: 'initial-demo' })
  const org = state.organization
  for (const [field, userId] of [
    ['initiator', host],
    ['reviewer', 'admin'],
  ]) {
    for (const rule of org.policy.templates) {
      const p = post(org.policy, rule[field])
      if (!current(org, userId, p.id) && (p.maximum === null || occupancy(org, p, now) < p.maximum))
        install(state, ctx, userId, p, 'assign')
    }
  }
}

function seed(config, now) {
  let state = emptyState(config.team.key)
  const qualified = {}
  for (const key of Object.keys(config.team.qualifications)) qualified[key] = null
  const helpers = [
    { id: 'a', name: '江雨' },
    { id: 'b', name: '向南' },
  ]
  const highestMinimum = Math.max(...config.templates.map((t) => t.staff.minimum))
  while (helpers.length < highestMinimum - 1) {
    const n = helpers.length + 1
    helpers.push({ id: 'helper' + n, name: '伙伴 ' + n })
  }
  for (const person of [...people(config.team), ...helpers]) {
    if (['guest', 'admin'].includes(person.id)) continue
    const id = person.id
    state.members.push({
      id,
      name: person.name,
      at: now,
      status: 'active',
      roles: ['owner', 'publisher'].includes(id) ? [id] : [],
      qualifications: id === 'newcomer' ? {} : { ...qualified },
    })
  }
  setupPosts(state, config, now)
  let seq = 0
  function act(id, type, args) {
    const { state: next, result } = execute(state, demoContext(config, id, now), {
      ...(state.organization ? { opsVersion: state.organization.version } : {}),
      ...args,
      type,
      requestId: 'fixture_' + ++seq,
    })
    state = next
    return result.eventId
  }
  // Start on a future weekend in China Standard Time. No stale hard-coded dates.
  const day = 86400000
  const local = new Date(now + 8 * 3600000)
  const midnight =
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - 8 * 3600000
  const first = midnight + (6 - local.getUTCDay() + 7 * (local.getUTCDay() >= 5 ? 1 : 0)) * day
  config.templates.forEach((tpl, i) => {
    const example = sample[tpl.id]
    const [title, location, note] = example || [tpl.name + '体验日', '活动中心', '请按时到达集合点。']
    const start = localTime(
      first + (Math.floor(i / 2) * 7 + (i % 2)) * day + [9.5, 8, 19, 14][i % 4] * 3600000,
    )
    const eventId = act('owner', 'create', {
      templateId: tpl.id,
      templateVersion: tpl.version,
      title,
      location,
      note,
      start,
    })
    if (state.events[0].stage === 'pending') {
      if (state.organization && !current(state.organization, 'admin', state.events[0].approval.reviewer))
        return
      act('admin', 'review', { eventId, accept: true })
    }
    // Leave one place to fill in the guided example, including custom minimums.
    // Preload large rosters as fixtures to avoid hundreds of state copies on startup.
    const count = Math.max(i === 0 ? 0 : 1, tpl.staff.minimum - 1)
    if (count > 2) {
      const shift = state.events[0].shift
      for (const { id: userId } of helpers.slice(2, count)) {
        shift.participants.push({
          id: 'demo_' + eventId + '_' + userId,
          userId,
          at: now,
          status: 'confirmed',
          checkedAt: null,
          outcome: null,
        })
      }
    }
    for (const { id: userId } of helpers.slice(0, Math.min(2, count))) {
      if (tpl.staff.signup === 'assigned') act('owner', 'assign', { userId, eventId })
      else {
        act(userId, 'enroll', { eventId })
        if (tpl.staff.signup === 'review' && (tpl.audience || tpl.staff.minimum > 1))
          act('owner', 'decide', { eventId, userId, accept: true })
      }
    }
    if (i > 0 && tpl.audience && count >= tpl.staff.minimum) {
      for (const step of tpl.opening.approvals)
        act(step === 'event_owner' ? 'owner' : 'publisher', 'confirm', { eventId })
    }
  })
  state.messages = []
  return state
}

function requestId() {
  return Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 13)
}

// The demo adapter is not bundled into the cloud client. Storage is provided by
// the host, so the exact same fixture can run in a file:// page and in WeChat.
function localSession(config, storage, clock = Date.now) {
  const identities = people(config.team)
  const key = 'volunkit.demo.1.' + config.team.key
  const signature = JSON.stringify(config)
  let saved = storage.get(key)
  function reset() {
    saved = { signature, actor: 'member', token: '', state: seed(config, clock()) }
    storage.set(key, saved)
  }
  if (!saved || saved.signature !== signature) reset()
  function call(input) {
    const cmd = { ...input }
    if (!readOnly(cmd.type)) cmd.requestId = cmd.requestId || requestId()
    if (
      cmd.type !== 'report' &&
      !/^(?:ops|workspace|archive|restoreEvent)/.test(cmd.type) &&
      !cmd.token &&
      saved.token
    )
      cmd.token = saved.token
    const ctx = demoContext(config, saved.actor, clock())
    const { state, reply } = request(saved.state, ctx, cmd)
    if (state !== saved.state) {
      const next = { ...saved, state }
      storage.set(key, next)
      saved = next
    }
    return reply
  }
  function select(id, token = '') {
    ensure(
      identities.some((p) => p.id === id),
      'INVALID',
      '演示身份不存在',
    )
    saved = { ...saved, actor: id, token }
    storage.set(key, saved)
    return call({ type: 'view' }).view
  }
  return { call, identities, select, reset, actor: () => saved.actor }
}

module.exports = { seed, people, localSession, demoContext, setupPosts }
