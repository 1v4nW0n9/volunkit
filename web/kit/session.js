const { app, dialog, toast } = require('../base')
const { advance } = require('../../core/work/delta')
const { RuleError, parseTime } = require('../../core/validate')

// The credential exists only in this page. Late replies from an old session
// cannot replace the current view, even when the network returns out of order.
function connect(ui, { clear, adopt, render }) {
  let credential = ''
  let generation = 0
  let uncertain = null
  function login(key) {
    credential = key
    uncertain = null
    generation++
  }
  function fragment() {
    const params = new URLSearchParams(location.hash.slice(1))
    const value = params.get('access') || params.get('join')
    if (value) history.replaceState(null, '', '/')
    return value
  }
  async function send(body) {
    const base = ui.role === 'admin' && ['apply', 'view'].includes(body.op) ? ui.project : null
    const payload = JSON.stringify(
      base ? { ...body, baseline: { id: base.id, revision: base.revision, cursor: ui.cursor } } : body,
    )
    const key = credential,
      nonce = generation
    for (let i = 0; i < 2; ++i) {
      const controller = new AbortController()
      const timer = window.setTimeout(
        () => controller.abort(),
        body.op === 'sync' ? 8000 : payload.length > 64 * 1024 ? 135000 : 45000,
      )
      try {
        const response = await fetch('/api', {
          method: 'POST',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
          body: payload,
        })
        const reply = await response.json()
        if (nonce !== generation) throw new RuleError('CANCELLED', '访问身份已切换，已忽略旧请求')
        if (!reply.ok) throw new RuleError(reply.code, reply.message)
        if (reply.view?.delta) {
          reply.view.project = advance(base, reply.view.delta)
          delete reply.view.delta
        }
        if (reply.result?.session) login(reply.result.session)
        return reply
      } catch (error) {
        if (error instanceof RuleError) throw error
        if (nonce !== generation && body.op !== 'logout')
          throw new RuleError('CANCELLED', '已忽略旧连接')
        if (i || body.op !== 'apply')
          throw new RuleError('NETWORK', '连接暂时中断，请刷新并核对操作结果')
      } finally {
        window.clearTimeout(timer)
      }
    }
  }

  let busy = 0,
    polling = false
  function status(text) {
    const active = app.querySelector('[data-sync]')
    if (active) active.textContent = text
  }
  function rejected(error, view = false) {
    if (error.code === 'AUTH' || (view && error.code === 'ACCESS' && ui.role !== 'admin')) clear()
    if (error.code === 'STALE' || error.code === 'FROZEN') status('有新版本，请刷新核对')
  }
  async function request(body) {
    busy++
    try {
      if (ui.role === 'admin' && body.op !== 'view') body = { cursor: ui.cursor, ...body }
      // If the server committed but both responses were lost, a manual retry
      // on the same form must ask for the original receipt, not write twice.
      if (
        body.op === 'apply' &&
        uncertain &&
        (body.revision === uncertain.revision || ui.role === 'intake') &&
        JSON.stringify(body.data) === JSON.stringify(uncertain.data)
      )
        body = uncertain
      const reply = await send(body)
      if (body === uncertain) uncertain = null
      if (reply.view && (!ui.cursor || reply.cursor >= ui.cursor)) adopt(reply)
      return reply.result
    } catch (error) {
      if (body.op === 'apply' && error.code === 'NETWORK') {
        uncertain = body
        throw new RuleError(
          'NETWORK',
          '未收到回执。请保持内容不变，再提交一次核对结果，或联系负责人确认',
        )
      }
      rejected(error, body.op === 'view')
      throw error
    } finally {
      busy--
    }
  }
  async function refresh(op = 'view') {
    await request({ op })
    dialog.close()
    render()
  }
  // Never replace open forms, pending submissions, or an unfinished search.
  // Always recheck the grant, including when a modal stays open for a long time.
  function editing() {
    return (
      dialog.open ||
      busy ||
      app.querySelector('#submit') ||
      document.activeElement?.matches('input,textarea,select') ||
      (app.querySelector('#task-search [name=search]')?.value ?? ui.search) !== ui.search
    )
  }
  async function poll() {
    if (!ui.role || polling || document.hidden) return
    polling = true
    try {
      const previous = ui.cursor
      const { cursor, now } = await send({ op: 'sync' })
      if (previous !== ui.cursor) return
      const expired = ui.role === 'admin' && ui.links.some((g) => g.expires <= now)
      const intake = ui.role === 'intake' && !ui.sent ? ui.remote : null
      const opened =
        intake &&
        !intake.open &&
        intake.reason === '尚未到登记时间' &&
        intake.from &&
        now >= parseTime(intake.from) &&
        (!intake.until || now < parseTime(intake.until))
      if (intake?.open && intake.until && now >= parseTime(intake.until)) {
        status('登记已截止 · 已保留当前输入，请联系组织者')
        return
      }
      if (cursor === previous && !expired && !opened) {
        if (ui.role === 'intake') return
        status('第 ' + (ui.project?.revision ?? ui.remote.revision) + ' 版 · 自动更新中')
        return
      }
      if (editing()) {
        status('有新动态 · 已保留当前输入')
        return
      }
      const reply = await send({ op: 'view' })
      if (!editing() && previous === ui.cursor) {
        adopt(reply)
        render()
      }
    } catch (error) {
      rejected(error, true)
      if (error.code === 'AUTH') toast('访问已结束，请重新登录或联系管理员')
      if (error.code === 'NETWORK') status('连接中断 · 将自动重试')
    } finally {
      polling = false
    }
  }

  async function logout() {
    const operation = send({ op: 'logout' })
    clear()
    try {
      await operation
    } catch (error) {
      if (error.code === 'NETWORK') toast('本页已退出，服务端会话将在到期时失效')
    }
  }
  async function start() {
    window.setInterval(poll, 4000)
    document.addEventListener('visibilitychange', poll)
    window.addEventListener('pageshow', poll)
    const key = fragment()
    if (key) {
      login(key)
      await refresh()
    }
  }
  return { request, refresh, login, logout, start }
}
module.exports = { connect }
