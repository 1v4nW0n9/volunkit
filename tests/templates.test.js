const { test } = require('node:test')
const assert = require('node:assert/strict')
const { defaults, fixture } = require('./fixture')
const { validateConfig } = require('../core/config')
const { localTime, parseTime } = require('../core/validate')
const { localSession } = require('../demo/local')

test('patrol has no public enrollment, tracks only actual attendance', () => {
  const f = fixture(),
    id = f.patrol
  f.act('member', 'enroll', {}, id)
  assert.equal(f.event('owner', id).status.opening, 'none')
  f.throws(() => f.act('owner', 'confirm', {}, id), 'FORBIDDEN')
  f.act('owner', 'start', {}, id)
  f.act('member', 'checkin', { code: '628316' }, id)
  f.kickoff(id)
  f.throws(() => f.act('owner', 'grant', { userId: 'member' }, id), 'POLICY')
  f.act('owner', 'settle', { userId: 'member', minutes: 100 }, id)
  assert.equal(f.view('member').totalMinutes, 100)
})

test('lecture distinguishes reviewed workers and one-person guest reservations', () => {
  const f = fixture(),
    id = f.lecture
  const e = f.event('owner', id)
  assert.equal(e.status.opening, 'open')
  const token = e.shareToken
  assert.ok(token)
  f.act('newcomer', 'enroll', {}, id)
  assert.equal(f.event('newcomer', id).myParticipation.status, 'pending')
  f.throws(() => f.act('admin', 'decide', { userId: 'newcomer', accept: true }, id), 'FORBIDDEN')
  f.act('owner', 'decide', { userId: 'newcomer', accept: true }, id)
  assert.equal(f.event('owner', id).status.staff.confirmed, 2)
  f.throws(() => f.act('guest', 'book', { name: '访客', adults: 2, children: 0, token }, id), 'INVALID')
  f.act('guest', 'book', { name: '访客', adults: 1, children: 0, token }, id)
  assert.equal(f.event('owner', id).status.audience.peopleLeft, 29)
  assert.equal(f.event('guest', id).staffVisible, false)
})

test('internal training credits a qualification after attendance but no hours', () => {
  const f = fixture(),
    id = f.training
  f.act('newcomer', 'enroll', {}, id)
  f.act('owner', 'decide', { userId: 'a', accept: false }, id)
  f.throws(() => f.act('owner', 'start', {}, id), 'SHORTAGE')
  f.act('owner', 'decide', { userId: 'newcomer', accept: true }, id)
  f.act('owner', 'start', {}, id)
  f.act('newcomer', 'checkin', { code: '628316' }, id)
  f.throws(() => f.act('owner', 'grant', { userId: 'newcomer' }, id), 'STAGE')
  f.kickoff(id)
  f.throws(() => f.act('owner', 'settle', { userId: 'newcomer', minutes: 30 }, id), 'POLICY')
  f.act('owner', 'grant', { userId: 'newcomer' }, id)
  f.throws(() => f.act('owner', 'grant', { userId: 'newcomer' }, id), 'DUPLICATE')
  assert.equal(f.view('newcomer').me.qualifications.trained, null)
  assert.equal(f.view('newcomer').totalMinutes, 0)
  f.act('newcomer', 'enroll')
})

test('manual assignments still enforce membership and qualifications', () => {
  const c = defaults()
  c.templates[0].staff.signup = 'assigned'
  const f = fixture(c)
  f.throws(() => f.act('member', 'enroll'), 'SIGNUP_FLOW')
  f.throws(() => f.act('owner', 'assign', { userId: 'newcomer' }), 'INELIGIBLE')
  f.throws(() => f.act('admin', 'assign', { userId: 'member' }), 'FORBIDDEN')
  assert.ok(f.event().candidates.some((m) => m.id === 'member'))
  f.act('owner', 'assign', { userId: 'member' })
  assert.equal(f.event().status.staff.confirmed, 3)
  assert.equal(f.view('member').unread, 1)
  f.act('member', 'withdraw')
})

test('a configured upper limit is enforced at approval even with pending applications', () => {
  const c = defaults()
  c.templates[3].staff.maximum = 1
  const f = fixture(c),
    id = f.training
  f.act('newcomer', 'enroll', {}, id)
  f.act('owner', 'decide', { userId: 'a', accept: true }, id)
  f.throws(() => f.act('owner', 'decide', { userId: 'newcomer', accept: true }, id), 'FULL')
  f.act('a', 'withdraw', {}, id)
  f.act('owner', 'decide', { userId: 'newcomer', accept: true }, id)
})

test('zero confirmations automatically reopens after restaffing, optional people cap', () => {
  const c = defaults()
  c.templates[0].opening.approvals = []
  c.templates[0].audience.capacity.people = null
  const f = fixture(c)
  f.act('member', 'enroll')
  const token = f.event().shareToken
  f.reserve(token, 'guest', { adults: 18, children: 4 })
  f.act('member', 'withdraw')
  assert.equal(f.event().status.opening, 'paused')
  f.act('member', 'enroll')
  assert.equal(f.event().shareToken, token)
  assert.equal(f.event().status.audience.remaining, 4)
})

test('membership decisions are server-side, roles do not imply training and apply cannot self-authorize', () => {
  const f = fixture()
  f.throws(() => f.send('guest', 'apply', { name: '星星', roles: ['owner'] }), 'INVALID')
  f.send('guest', 'apply', { name: '星星' })
  assert.equal(f.view('guest').me.status, 'applying')
  f.throws(
    () =>
      f.send('guest', 'member', { userId: 'guest', status: 'active', roles: [], qualifications: {} }),
    'FORBIDDEN',
  )
  f.change('guest', { status: 'declined' })
  f.send('guest', 'apply', { name: '星星' })
  f.change('guest', { status: 'active', roles: ['publisher'] })
  f.throws(() => f.act('guest', 'enroll'), 'INELIGIBLE')
  f.throws(() => f.change('guest', { roles: ['admin'] }), 'INVALID')
  f.throws(() => f.change('owner', { status: 'suspended' }), 'OWNER_BUSY')
  assert.equal(f.view('member').members, undefined)
})

test('changing a deployment key fails closed and local simulations are isolated', () => {
  const f = fixture()
  f.config.team.key = 'other'
  assert.throws(
    () => f.view('member'),
    (e) => e.code === 'DEPLOYMENT',
  )
  const map = new Map(),
    storage = { get: (k) => map.get(k), set: (k, v) => map.set(k, v) }
  const one = localSession(defaults(), storage),
    c = defaults()
  c.team.key = 'second'
  const two = localSession(c, storage)
  const id = one.call({ type: 'view' }).view.events[0].id
  one.call({ type: 'enroll', eventId: id })
  assert.equal(two.call({ type: 'view' }).view.events[0].status.staff.confirmed, 2)
  assert.equal(
    localSession(defaults(), storage).call({ type: 'view' }).view.events[0].status.staff.confirmed,
    3,
  )
  one.reset()
  assert.equal(one.call({ type: 'view' }).view.events[0].status.staff.confirmed, 2)
})

test('dates respect UTC+8 and reject normalized dates, signup stops at scheduled start', () => {
  assert.equal(localTime(0), '1970-01-01 08:00')
  assert.equal(parseTime('1970-01-01 08:00'), 0)
  for (const date of ['2027-02-29 12:00', '2027-12-01 24:00', '2027-1-2', 'yesterday']) {
    assert.throws(
      () => parseTime(date),
      (e) => e.code === 'INVALID',
    )
  }
  const f = fixture(),
    token = f.open()
  f.tick(parseTime(f.event().start) - f.now())
  f.throws(() => f.act('publisher', 'enroll'), 'CLOSED')
  f.throws(() => f.reserve(token), 'CLOSED')
})

test('invalid configurations and policy injection are rejected', () => {
  const mutations = [
    (c) => (c.team.key = '../escape'),
    (c) => (c.team.brand.logo = 'https://invalid.example'),
    (c) => (c.team.theme.primary = 'red"'),
    (c) => (c.team.theme.radius = -1),
    (c) => (c.team.secret = 'oops'),
    (c) => c.templates[0].opening.approvals.reverse(),
    (c) => (c.templates[1].opening.approvals = ['event_owner']),
    (c) => (c.templates[0].staff.requires = ['absent']),
    (c) => (c.templates[0].staff.minimum = 0),
    (c) => (c.templates[0].staff.maximum = 2),
    (c) => (c.templates[0].staff.signup = 'eval'),
    (c) => (c.templates[1].id = c.templates[0].id),
    (c) => (c.templates[0].settlement.grant = 'trained'),
    (c) => (c.templates[0].audience.capacity.people = -1),
    (c) => (c.templates[0].publication.review = 'yes'),
  ]
  for (const change of mutations) {
    const config = defaults()
    change(config)
    assert.throws(
      () => validateConfig(config),
      (e) => e.code === 'INVALID',
    )
  }
  const f = fixture()
  for (const overrides of [
    { review: false },
    { maximum: null },
    { minimum: 0 },
    { children: 0 },
    { people: '8' },
  ]) {
    f.throws(() => f.send('owner', 'create', { templateId: 'family_tour', overrides }), 'INVALID')
  }
  f.throws(() => f.send('member', 'constructor', {}), 'UNKNOWN')
})

test('administrative CSV report protects cells and contains no WeChat identifiers', () => {
  const f = fixture()
  f.throws(() => f.send('member', 'report'), 'FORBIDDEN')
  const { eventId } = f.send('owner', 'create', {
    templateId: 'patrol',
    start: '2027-07-07 08:00',
    title: '=1+2, "文字"',
    location: '西侧',
    overrides: { minimum: 1 },
  })
  f.act('admin', 'review', { accept: true }, eventId)
  f.act('member', 'enroll', {}, eventId)
  f.act('owner', 'start', {}, eventId)
  f.act('member', 'checkin', { code: '628316' }, eventId)
  f.kickoff(eventId)
  f.act('owner', 'settle', { userId: 'member', minutes: 30 }, eventId)
  const { csv } = f.send('admin', 'report')
  assert.ok(csv.startsWith('\uFEFF'))
  assert.match(csv, /"'=1\+2, ""文字"""/)
  assert.doesNotMatch(csv, /628316|member|userId|OPENID/)
})

test('a high custom minimum can be completed in the demo by a single user', () => {
  for (const mode of ['instant', 'assigned', 'review']) {
    const c = defaults()
    c.templates = [c.templates[0]]
    c.templates[0].staff.minimum = 12
    c.templates[0].staff.signup = mode
    const f = fixture(c)
    assert.equal(f.event().status.staff.confirmed, 11)
    if (mode === 'assigned') f.act('owner', 'assign', { userId: 'member' })
    else f.act('member', 'enroll')
    if (mode === 'review') f.act('owner', 'decide', { userId: 'member', accept: true })
    assert.equal(f.event().status.opening, 'event_owner')
    assert.equal(f.event().status.staff.confirmed, 12)
  }
})

test('stale clients cannot accidentally create an event under a newer template', () => {
  const f = fixture()
  const { createForm } = require('../client/present')
  const input = createForm(f.config.templates[0], {
    title: '户外观察',
    location: '南门',
    date: '2027-07-07',
    time: '09:00',
    minutes: '90',
    minimum: '3',
    children: '6',
    people: '12',
    note: '',
  })
  assert.equal(input.templateVersion, 1)
  f.config.templates[0].version = 2
  f.throws(() => f.send('owner', 'create', input), 'TEMPLATE')
  const { eventId } = f.send('owner', 'create', { ...input, templateVersion: 2 })
  assert.equal(f.event('owner', eventId).version, 2)
  assert.equal(f.event().version, 1)
})
