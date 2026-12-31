const { keys, ensure, object } = require('./validate')
const { actorFor } = require('./organization/authority')
const { organizationOperations, operation } = require('./organization/request')
const { requestedScreen } = require('./activity-pages')
const { execute } = require('./engine')
const { project, serviceReport } = require('./view')
const { fromActivity } = require('./work/activity')
const archive = require('./archive')
const { actions, requestWork } = require('./work/wechat')

const fields = {
  create: [
    'opsVersion',
    'templateId',
    'templateVersion',
    'title',
    'location',
    'note',
    'start',
    'overrides',
  ],
  resubmit: ['title', 'location', 'note', 'start'],
  review: ['opsVersion', 'accept', 'reason'],
  cancel: ['reason'],
  takeover: ['opsVersion', 'userId', 'previous', 'ownerVersion', 'reason'],
  offerHandoff: ['userId', 'reason'],
  reviewHandoff: ['opsVersion', 'proposal', 'accept'],
  substitute: ['userId', 'out', 'reason'],
  delay: ['until', 'reason'],
  abort: ['reason'],
  backfill: ['userId', 'actual', 'reason'],
  begin: [],
  enroll: [],
  decide: ['userId', 'accept'],
  assign: ['userId'],
  withdraw: [],
  confirm: [],
  book: ['name', 'adults', 'children', 'parties'],
  deliver: ['bookingId', 'stage', 'note', 'confirmedBy', 'correct'],
  release: [],
  start: [],
  openPaper: ['reason'],
  beginPaper: ['actual', 'reason'],
  renewCode: [],
  checkin: ['code'],
  settle: ['userId', 'minutes'],
  grant: ['userId'],
  close: [],
  apply: ['name'],
  member: ['opsVersion', 'userId', 'status', 'roles', 'qualifications'],
  read: [],
  maintain: [],
}

// Protocol shared by the standalone simulator, the local app and CloudBase.
function request(state, ctx, input) {
  object(input, '请求')
  const { type, token } = input
  if (state.organization) ctx = { ...ctx, admin: actorFor(state, ctx).admin }
  if (organizationOperations.includes(type)) return operation(state, ctx, input)
  if (archive.operations.includes(type)) return archive.archiveRequest(state, ctx, input)
  if (typeof type === 'string' && Object.prototype.hasOwnProperty.call(actions, type))
    return requestWork(state, ctx, input)
  if (type === 'projectExport') {
    keys(input, ['type', 'eventId', 'token'], '交接')
    return { state, reply: { ok: true, project: fromActivity(state, ctx, input.eventId) } }
  }
  if (token !== undefined) ensure(typeof token === 'string' && token.length <= 96, 'INVALID', '无效邀请')
  if (type === 'report') {
    keys(input, ['type'], '导出')
    return { state, reply: { ok: true, csv: serviceReport(state, ctx) } }
  }
  // Response preferences do not change a business operation's identity.
  const screen = requestedScreen(input.screen)
  if (screen) {
    input = { ...input }
    delete input.screen
  }
  if (type === 'view') {
    keys(input, ['type', 'token', 'activeOnly'], '查看')
    ensure(
      input.activeOnly === undefined || typeof input.activeOnly === 'boolean',
      'INVALID',
      '请选择查看范围',
    )
    ensure(!screen || input.activeOnly === undefined, 'INVALID', '请选择一种查看范围')
    return { state, reply: { ok: true, view: project(state, ctx, token, input.activeOnly, screen) } }
  }
  ensure(
    typeof type === 'string' && Object.prototype.hasOwnProperty.call(fields, type),
    'UNKNOWN',
    '不支持此操作',
  )
  const scoped = !['apply', 'member', 'read', 'create', 'maintain'].includes(type)
  keys(
    input,
    ['type', 'requestId', ...(scoped ? ['eventId', 'ownerVersion'] : []), 'token', ...fields[type]],
    '操作',
  )
  if (input.ownerVersion !== undefined)
    ensure(
      Number.isSafeInteger(input.ownerVersion) && input.ownerVersion >= 0,
      'INVALID',
      '负责人版本无效',
    )
  if (scoped) ensure(typeof input.eventId === 'string', 'INVALID', '请选择活动')
  for (const key of ['userId', 'eventId'])
    if (key in input) {
      ensure(
        typeof input[key] === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(input[key]),
        'INVALID',
        '无效标识',
      )
    }
  const outcome = execute(state, ctx, input)
  return {
    state: outcome.state,
    reply: {
      ...outcome.result,
      replayed: outcome.replayed,
      view: project(outcome.state, ctx, token, false, screen),
    },
  }
}

const operations = [
  ...organizationOperations,
  ...archive.operations,
  ...Object.keys(fields),
  ...Object.keys(actions),
  'view',
  'report',
  'projectExport',
]
module.exports = { request, operations }
