const { html, modal, button, confirm, download, error, toast } = require('./base')
const { form, field } = require('./forms')

// Browser rehearsal uses the same admin commands as the WeChat client.
// Retain the versions the user saw until the action has been confirmed.
function archiveActions(session, render) {
  let catalog, detail
  const ref = (row) => ({ eventId: row.id, revision: row.revision })
  const paging = (result, action) =>
    result.pages > 1 &&
    html`<div class="actions">
 ${result.page > 0 && button(action, '上一页', 'light', null, result.page - 1)}
 <span>${result.page + 1} / ${result.pages}</span>
 ${result.page + 1 < result.pages && button(action, '下一页', 'light', null, result.page + 1)}
 </div>`
  function list(archived = false, page = 0) {
    catalog = session.call({ type: 'archiveList', archived, page }).catalog
    detail = null
    modal(
      '活动归档与恢复',
      html`
   <div class="flex wrap">
    ${button('archive-list', '待归档', archived ? 'light' : 'primary')}
    ${button('archive-stored', '已归档 · ' + catalog.archivedCount, archived ? 'primary' : 'light')}
   </div>
   <p class="small">${archived ? '只读档案仅管理员可见。恢复后回到历史列表，不会重复入账。' : '归档后从成员的历史列表移除。个人服务记录保留。本机演示数据会随重置清空。'}</p>
   ${!catalog.total && html`<p>${archived ? '尚未归档活动' : '暂无已结束或取消的活动'}</p>`}
   ${catalog.rows.map(
     (row, i) => html`<div class="list-row flex wrap">
    <div class="grow"><b>${row.title}</b><small>${row.start} · ${row.stage === 'closed' ? '已结束' : '已取消'}</small>
    <p>签到 ${row.checked} 人 · 核定 ${row.minutes} 分钟 · 确认参与 ${row.confirmed} / ${row.bookings} 单</p></div>
    ${row.blocked ? html`<small>须先核定签到人员的工时</small>` : archived ? html`${button('archive-view', '只读查阅', 'soft mini', null, i)}${button('archive-restore', '恢复到历史', 'light mini', null, i)}` : button('archive-save', '只读归档', 'soft mini', null, i)}
   </div>`,
   )}
   ${paging(catalog, 'archive-page')}`,
      true,
    )
  }
  function view(row, page = 0) {
    detail = session.call({ type: 'archiveView', ...ref(row), page }).archive
    modal(
      detail.title,
      html`
   ${button('archive-page', '返回档案列表', 'link', 'back', catalog.page)}
   <p>${detail.start} · 归档于 ${detail.archivedAt} · 共 ${detail.minutes} 分钟</p>
   ${detail.rows.map((item) => html`<div class="list-row"><b>${item.name} · ${item.kind}</b><small>${item.detail}</small></div>`)}
   ${!detail.total && html`<p>没有岗位或预约记录</p>`}
   ${paging(detail, 'archive-detail')}
   <p class="small">快照含有效预约和岗位。恢复原账本需完整集合备份。</p>
   ${button('archive-export', '导出活动交接快照', 'soft', 'download')}`,
      true,
    )
  }
  function submit(row, reason) {
    try {
      const restore = reason !== undefined
      session.call(
        restore ? { type: 'restoreEvent', ...ref(row), reason } : { type: 'archiveEvent', ...ref(row) },
      )
      render()
      list(!restore)
      toast(restore ? '活动已恢复' : '已归档')
    } catch (e) {
      error(e.message)
    }
  }
  return (action, value) => {
    const row = catalog?.rows[Number(value)]
    switch (action) {
      case 'archive-list':
        return list()
      case 'archive-stored':
        return list(true)
      case 'archive-page':
        return list(catalog.archived, Number(value))
      case 'archive-view':
        return view(row)
      case 'archive-detail':
        return view(detail, Number(value))
      case 'archive-export': {
        const reply = session.call({ type: 'archiveExport', ...ref(detail) })
        return download('VolunKit-活动交接.json', JSON.stringify(reply.project))
      }
      case 'archive-save':
        return confirm(
          '归档「' + row.title + '」',
          row.start + ' · 请先备份并核对培训结果。归档后仅管理员可查阅名单，个人工时保留。',
          '确认归档',
          () => submit(row),
        )
      case 'archive-restore':
        return form(
          '恢复「' + row.title + '」',
          html`<p class="small full">${row.start} · 保留原结束或取消状态，已核定工时不变。</p>${field('reason', '恢复原因', '', 'text', html`maxlength="100" autofocus`)}`,
          '确认恢复',
          (v) => submit(row, v.reason),
        )
    }
  }
}
module.exports = { archiveActions }
