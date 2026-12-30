const { html, site, button, modal, dialog, download, toast } = require('../base')
const { grid, check, form, select, pill, block } = require('./parts')
const { header } = require('./home')
const { ensure, localTime } = require('../../core/validate')
const travel = require('../../core/work/transfer')
const { modes, manifest } = travel
const mode = site.online ? 'web' : 'offline'
const newId = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')

async function digest(payload) {
  ensure(crypto.subtle, 'CRYPTO', '请在本机文件、localhost 或 HTTPS 下使用带校验的迁移文件')
  const bytes = new TextEncoder().encode(travel.signingText(payload))
  const result = await crypto.subtle.digest('SHA-256', bytes)
  return Array.from(new Uint8Array(result), (b) => b.toString(16).padStart(2, '0')).join('')
}
function hop(ui, to) {
  return travel.checkpoint(ui.project, ui.travel?.trail || [], {
    id: newId(),
    from: mode,
    to,
    at: Date.now(),
  })
}
async function packet(ui, pending) {
  const payload = travel.outgoing(ui.project, ui.travel?.trail || [], pending)
  return { ...payload, sha256: await digest(payload) }
}
async function examine(raw, ui, request) {
  const payload = travel.unpack(raw)
  let computed = await digest(raw)
  if (!raw.encoding && raw.sha256 !== computed) computed = await digest(payload)
  travel.verify(payload, raw.sha256, computed)
  const last = payload.history.at(-1)
  if (!site.online && !ui.travel?.pending && last.from === 'offline' && last.to !== mode) {
    // Re-open the exact file that left this offline device as a paused source.
    return {
      project: payload.project,
      travel: { trail: payload.history.slice(0, -1), pending: last },
      paused: true,
    }
  }
  const returning = !!ui.travel?.pending
  const next = travel.receive(payload, mode, returning ? ui.project : null, ui.travel)
  if (site.online) await request({ op: 'preflight', data: raw })
  return next
}
function report(p, before) {
  const { totals, batches } = manifest(p)
  const prior = before ? manifest(before) : null
  const value = (n, old) =>
    old === undefined || n === old ? n : html`<span class="delta">${old} → ${n}</span>`
  return html`<div class="stack">
    <div><h3>${p.title}</h3><p>${p.team} · ${p.teamKey} · 第 ${value(p.revision, prior?.revision)} 版</p><small>项目编号 ${p.id}</small></div>
    ${grid(
      ['批次', '有效 / 总数', '用量', '待核对', '候补', '已完成', '异常', '核定分钟'],
      batches.map((b, i) => {
        const show = (k) => value(b[k], prior?.batches[i]?.[k])
        return [
          b.name,
          html`${show('ready')} / ${show('total')}`,
          show('units'),
          show('issues'),
          show('waiting'),
          show('done'),
          show('open'),
          show('minutes'),
        ]
      }),
    )}
    ${
      totals.split &&
      html`<h3>分批交付核对</h3>
    ${grid(
      ['批次', '需求', '承诺', '待认领', '待发', '在途', '实收', '尚未实收'],
      batches
        .filter((b) => b.split)
        .map((b) => [
          b.name,
          ...['target', 'pledged', 'unclaimed', 'unshipped', 'inTransit', 'received', 'unreceived'].map(
            (k) => value(b.split[k], prior?.batches[b.id - 1]?.split?.[k]),
          ),
        ]),
    )}
    <small>仅统计有分批记录的需求，整单另计。</small>`
    }
    <small>原始需求 ${totals.total} 条 · 已排除 ${totals.excluded} 条 · 已分工 ${totals.assigned} 条 · 志愿者记录 ${totals.volunteers} 条 · ${totals.shifts} 个班次 · 已签到 ${totals.checkins} 人次 · 已核定 ${totals.minutes} 分钟</small>
  </div>`
}
function history(trail) {
  if (!trail?.length) return ''
  return html`<details><summary>查看 ${trail.length} 次交接</summary>
    ${grid(
      ['来源', '目标', '版本', '时间', '交接编号'],
      [...trail]
        .reverse()
        .map((h) => [
          modes[h.from],
          modes[h.to],
          h.revision,
          localTime(h.at),
          html`<code>${h.id}</code>`,
        ]),
    )}
  </details>`
}
function details(raw) {
  const last = raw.history.at(-1)
  return html`<div class="stack">
    <div class="note"><b>${modes[last.from]} → ${modes[last.to]} · 文件校验通过</b>
      <p>交接编号 <code>${last.id}</code></p><small>SHA-256 <code>${raw.sha256}</code></small>
    </div>
    ${history(raw.history)}
    <small>请通过可信渠道核对发送人和校验值。校验只能识别文件变化，无法确认发送人身份。</small>
  </div>`
}
function paused(ui) {
  const h = ui.travel.pending
  return html`${header(site.online ? html`${button('refresh', '刷新', 'link', 'reset')}${button('logout', '退出', 'link')}` : button('home', '首页', 'link', 'back'))}
  <main class="frame transfer stack">
    <div class="flex between wrap"><div><div class="eyebrow">${modes[h.from]} → ${modes[h.to]}</div><h1>原项目已暂停写入</h1></div>${pill('等待接收端确认', true)}</div>
    ${block(
      '核对交接',
      html`<div class="stack">
      <p>交接编号 <code>${h.id}</code> · ${localTime(h.at)}（北京时间）</p>
      ${report(ui.project)}
      <p>${site.online ? '所有协作入口和成员会话已撤销。' : '请保留迁出文件，关闭本页后可用这份文件重新打开暂停中的来源端。'}请交由接收端管理员核对，在目标端重新设置权限。</p>
      <div class="flex wrap">${button('getTransfer', '下载迁移文件', 'primary', 'download')}
      ${button('returnFile', '接回更新后的项目', 'light', 'upload')}</div>
    </div>`,
    )}
    <div class="note">目标端启用后请保持来源端暂停。需要切回时，先在目标端将项目迁回${modes[h.from]}，再选「接回更新后的项目」。</div>
    <div class="flex between wrap"><span>接收未成功或已在目标端撤回？</span>${button('cancelTransfer', '取消迁出', 'light warn')}</div>
  </main>`
}
function banner(ui) {
  const t = ui.travel
  if (!t?.canUndo && !t?.trail?.length) return ''
  const last = t.trail.at(-1)
  return html`<div class="note flex between wrap">
    <div>${last ? '已从' + modes[last.from] + '接续 · ' + last.id.slice(0, 8) : '已从项目文件启用'}
    ${t.canUndo && html`<small>请先核对数据。首次授权、迁出或修改后，不能再撤回本次迁入。</small>`}</div>
    ${t.canUndo && button('undoTransfer', '撤回迁入', 'light mini', 'back')}
  </div>`
}
function transferActions(ui, request, render, open) {
  const getTransfer = async () => {
    const file = site.online
      ? (await request({ op: 'download' })).file
      : await packet(ui, ui.travel.pending)
    download(
      'VolunKit-迁移-' +
        ui.travel.pending.to +
        '-v' +
        file.project.revision +
        '-' +
        ui.travel.pending.id.slice(0, 8) +
        '.json',
      JSON.stringify(file),
    )
    ui.dirty = false
    modal(
      '核对下载的迁移文件',
      html`<div class="stack">
      ${details(file)}
      <p>明文文件含业务明细。请在受控目录保存原件，单独交给接收端管理员，勿发到群内。</p>
      ${button('dismiss', '知道了', 'primary', 'check')}
    </div>`,
    )
  }
  return {
    getTransfer,
    returnFile: open,
    transfer: async () => {
      if (site.online) {
        await request({ op: 'view' })
        render()
      }
      if (ui.travel?.pending || !ui.project) return
      if (ui.project.sample) {
        modal(
          '迁移预览 · 虚构样例',
          html`<div class="stack">
          ${report(ui.project)}
          <div class="note">正式项目可以在离线、网页和小程序间接续。迁出时会暂停写入，接收端检查交接编号、校验值和上表数据，成员权限留在原端。虚构样例仅供预览。</div>
          ${button('new', '新建正式项目', 'primary', 'plus')}
        </div>`,
          true,
        )
        return
      }
      form(
        '迁移项目',
        html`<div class="stack">
        ${report(ui.project)}
        ${history(ui.travel?.trail)}
        <small>迁往微信前，请确认小程序的团队标识为 ${ui.project.teamKey}，协作项目不超过 2 MiB。</small>
        ${select(
          'to',
          '接收端',
          Object.entries(modes).filter(([id]) => mode !== 'offline' || id !== mode),
          site.online ? 'offline' : 'web',
        )}
        <div class="warning">${site.online ? '暂停后全部协作入口和成员登录码将失效，取消迁出也需重新授权。' : '暂停仅作用于本页，请通知所有持有旧副本的人停止录入。'}迁移文件为明文，仅交给接收端管理员。</div>
        ${check('ready', '我已保存备份，并确认只有接收端会继续写入')}
      </div>`,
        '暂停写入并下载',
        async (f) => {
          ensure(f.ready, 'SAVE', '请先确认备份与写入安排')
          if (site.online)
            await request({ op: 'pause', revision: ui.project.revision, data: { to: f.to } })
          else {
            ensure(crypto.subtle, 'CRYPTO', '迁移需要本机文件、localhost 或 HTTPS')
            ui.travel = { trail: ui.travel?.trail || [], pending: hop(ui, f.to) }
          }
          dialog.close()
          render(true)
          await getTransfer()
        },
        true,
      )
    },
    cancelTransfer: () =>
      form(
        '恢复来源端写入',
        html`<div class="stack">
      <p>请先核实目标端没有继续操作。如已有新记录，请改用接回更新后的项目。旧授权不会恢复。</p>
      ${check('ready', '目标端尚未启用或已撤回，旧迁移文件已收回')}
    </div>`,
        '恢复写入',
        async (f) => {
          ensure(f.ready, 'CHECK', '请先核实目标端状态')
          if (site.online)
            await request({
              op: 'resume',
              revision: ui.project.revision,
              data: { id: ui.travel.pending.id },
            })
          else ui.travel = { trail: ui.travel.trail, pending: null }
          dialog.close()
          render(true)
        },
      ),
    undoTransfer: () =>
      form(
        '撤回本次迁入',
        html`<div class="stack">
      <p>将恢复到接收前的空实例或暂停状态。请先保留原始文件，随后通知来源端处理。</p>
      ${check('ready', '我已核对原文件仍可用，确认撤回本次迁入')}
    </div>`,
        '确认撤回',
        async (f) => {
          ensure(f.ready, 'CHECK', '请核对原文件')
          await request({ op: 'rollback', revision: ui.project.revision, cursor: ui.cursor })
          dialog.close()
          render(true)
          toast('已恢复至迁入前状态')
        },
      ),
  }
}
module.exports = {
  transferActions,
  paused,
  banner,
  examine,
  details,
  report,
  backup: (ui) => packet(ui, hop(ui, 'offline')),
}
