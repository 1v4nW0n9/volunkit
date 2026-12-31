const { ensure, integer, text, copy, bool } = require('../validate')
const { holds, hasPermission, memberOf, personFor } = require('./authority')
const { post } = require('./policy')
const { journal, current } = require('./appointments')
const { notify, nextId } = require('../event-helpers')

// Position and account alone do not identify a particular term. Pre-upgrade
// assignments and terms both use 0, never assigned to a new appointment.
function assigned(state, task, person) {
  const term = current(state.organization, task.userId, task.position)
  return (
    !!term &&
    (task.appointmentId ?? 0) === (term.appointmentId ?? 0) &&
    task.userId === person.id &&
    person.status === 'active' &&
    holds(person, task.position)
  )
}

function coordinate(org, actor) {
  ensure(hasPermission(org, actor, 'coordinate'), 'FORBIDDEN', '需要运营任务管理权限')
}
function recordService(state, ctx, task) {
  if (!task.minutes) return
  const id = nextId(state, 'r')
  const { prefix, name } = ctx.config.team.card
  state.records.unshift({
    id,
    kind: 'operations',
    eventId: 'operations',
    taskId: task.id,
    userId: task.userId,
    title: task.title,
    template: '组织运营 · ' + (task.positionName || post(state.organization.policy, task.position).name),
    name: memberOf(state, task.userId).name,
    startsAt: task.assignedAt,
    acceptedAt: task.acceptedAt,
    submittedAt: task.submittedAt,
    minutes: task.minutes,
    approvedBy: ctx.actorId,
    approvedAt: ctx.now,
    cardName: name,
    number: prefix + '-' + id.slice(1).toUpperCase().padStart(6, '0'),
  })
}
function duty(state, ctx, cmd, actor) {
  const org = state.organization
  if (cmd.type === 'opsAssign' || cmd.type === 'opsReassign') {
    coordinate(org, actor)
    const old = org.tasks.find((t) => t.id === cmd.taskId)
    if (cmd.type === 'opsReassign')
      ensure(
        old &&
          old.status !== 'submitted' &&
          (old.userId !== cmd.userId ||
            (old.appointmentId ?? 0) !== (current(org, cmd.userId, old.position)?.appointmentId ?? 0)),
        'STAGE',
        '请先处理待核定结果或选择其他接任人',
      )
    else ensure(org.tasks.length < 100, 'LIMIT', '请先处理未结任务')
    const position = old?.position || cmd.position
    const member = personFor(state, cmd.userId, ctx.now)
    ensure(
      post(org.policy, position) && member.status === 'active' && holds(member, position),
      'INELIGIBLE',
      '接任人当前未在该岗位有效任职',
    )
    const task = {
      id: old?.id || nextId(state, 't'),
      title: old?.title || text(cmd.title, '任务', 60),
      position,
      positionName: post(org.policy, position).name,
      appointmentId: current(org, member.id, position).appointmentId ?? 0,
      userId: member.id,
      assignedAt: ctx.now,
      assignedBy: actor.id,
      status: 'assigned',
    }
    if (old) {
      org.tasks = org.tasks.filter((t) => t !== old)
      if (old.userId !== member.id)
        notify(state, ctx, old.userId, null, '组织运营任务「' + task.title + '」已转派，请停止办理。')
    }
    org.tasks.push(task)
    journal(state, ctx, cmd, member.id, old || null, task)
    notify(state, ctx, member.id, null, '收到组织运营任务「' + task.title + '」，请核对后接单。')
    return
  }
  const task = org.tasks.find((t) => t.id === cmd.taskId)
  ensure(task, 'STAGE', '任务已处理或不存在')
  const before = copy(task)
  if (cmd.type === 'opsVerify' || cmd.type === 'opsCloseTask') {
    coordinate(org, actor)
    if (cmd.type === 'opsCloseTask') {
      ensure(task.status !== 'submitted', 'STAGE', '请先处理任务核定')
      const reason = text(cmd.reason, '终止原因', 80)
      org.tasks = org.tasks.filter((t) => t !== task)
      journal(state, ctx, cmd, task.userId, before, { reason }, 'cancelled')
      notify(state, ctx, task.userId, null, '组织运营任务已终止。' + reason)
      return
    }
    ensure(actor.id !== task.userId, 'FORBIDDEN', '不得核定本人任务或工时')
    ensure(task.status === 'submitted', 'STAGE', '仅可核定已提交的工作')
    bool(cmd.accept, '核定结果')
    if (cmd.accept) {
      // Fulfilment was checked against a live appointment at submission.
      // Finishing the review after the term ends must not erase past work.
      recordService(state, ctx, task)
      org.tasks = org.tasks.filter((t) => t !== task)
      journal(state, ctx, cmd, task.userId, before, { status: 'completed', minutes: task.minutes })
      notify(
        state,
        ctx,
        task.userId,
        null,
        '运营任务「' + task.title + '」核定完成，计入 ' + task.minutes + ' 分钟。',
      )
    } else {
      task.status = 'accepted'
      task.feedback = text(cmd.reason, '退回原因', 80)
      journal(state, ctx, cmd, task.userId, before, task, 'returned')
      notify(state, ctx, task.userId, null, '运营任务已退回。' + task.feedback)
    }
    return
  }
  ensure(assigned(state, task, actor), 'FORBIDDEN', '请由在任的任务执行人办理')
  if (cmd.type === 'opsStartTask') {
    ensure(task.status === 'assigned', 'STAGE', '任务已接收')
    task.status = 'accepted'
    task.acceptedAt = ctx.now
  } else {
    ensure(task.status === 'accepted', 'STAGE', '请先接收任务')
    task.positionName ??= post(org.policy, task.position).name
    task.status = 'submitted'
    task.outcome = text(cmd.outcome, '实际工作结果', 160)
    task.submittedAt = ctx.now
    task.minutes = integer(cmd.minutes, '申报分钟', 0, 1440)
    delete task.feedback
  }
  journal(state, ctx, cmd, actor.id, before, task)
}
module.exports = { duty, assigned }
