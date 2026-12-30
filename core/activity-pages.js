const { keys, ensure, oneOf, integer, object } = require('./validate')
const PAGE_SIZE = 20
function requestedScreen(screen) {
  if (screen === undefined) return
  object(screen, '查看范围')
  const kind = oneOf(screen.kind, ['home', 'event', 'compose', 'members'], '查看范围')
  const index = (value) => integer(value === undefined ? 0 : value, '页码', 0, 100000)
  if (kind === 'home') {
    keys(screen, ['kind', 'filter', 'events', 'messages', 'records'], '首页范围')
    return {
      kind,
      filter: oneOf(
        screen.filter === undefined ? 'all' : screen.filter,
        ['all', 'archive', 'mine', 'task'],
        '活动筛选',
      ),
      events: index(screen.events),
      messages: index(screen.messages),
      records: index(screen.records),
    }
  }
  if (kind === 'members') {
    keys(screen, ['kind', 'members'], '成员范围')
    return { kind, members: index(screen.members) }
  }
  if (kind === 'event') {
    keys(screen, ['kind', 'id'], '活动详情')
    ensure(
      typeof screen.id === 'string' && /^[a-zA-Z0-9_-]{1,64}$/.test(screen.id),
      'INVALID',
      '请选择活动',
    )
    return { kind, id: screen.id }
  }
  keys(screen, ['kind'], '发起活动')
  return { kind }
}

function paginate(view, key, items, screen, format) {
  const total = items.length
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const page = Math.min(screen[key], pages - 1)
  view.paging[key] = { page, pages, total }
  const rows = items.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE)
  view[key] = format ? rows.map(format) : rows
}

function agenda(view, cards, screen) {
  view.historyCount = cards.filter((e) => e.archived).length
  view.filter = screen.filter === 'archive' && !view.historyCount ? 'all' : screen.filter
  view.activeOnly = view.filter === 'all'
  view.currentCount = cards.length - view.historyCount
  view.enrolled = cards.filter((e) => e.enrolled).length
  view.tasks = cards.filter((e) => e.task).length
  const selected = cards.filter((e) => {
    if (view.filter === 'mine') return e.enrolled || e.own
    if (view.filter === 'archive') return e.archived
    if (view.filter === 'task') return e.task
    return !e.archived
  })
  // Keep upcoming events first and the most recent past event at the top
  // of the history section, including when both appear in "my events".
  selected.sort((a, b) =>
    a.archived !== b.archived
      ? Number(a.archived) - Number(b.archived)
      : (a.archived ? -1 : 1) * a.start.localeCompare(b.start),
  )
  paginate(view, 'events', selected, screen)
}
module.exports = { requestedScreen, paginate, agenda }
