const { html, dialog, download, toast } = require('../base')
const { form, field, check, date, textArea } = require('./parts')
const { ensure, RuleError } = require('../../core/validate')
const { forms, openings, strategies } = require('../../core/work/plan')
const { identity } = require('../../core/work/project')
const { method, readMethod, freshPlan } = require('../../core/work/template')

function summary({ plan, strategy, restricted }) {
  const limit = (n) => n || '不限'
  return html`<div class="note"><b>${forms[plan.form].name} · ${strategies[strategy]}</b>
 <p>全批上限 ${limit(plan.limit)} · 每户或每位 ${limit(plan.perAccount)} ${plan.children ? ' · 儿童上限 ' + plan.children : ''}</p>
 <p>${openings[plan.opening || 'independent']} · ${plan.shifts ? '启用排班' : '无排班'} · ${plan.hours ? '核定工时' : '无工时'}${restricted ? ' · 需新名册' : ''}</p></div>`
}
function shareMethod(batch) {
  const file = method(batch.plan)
  form(
    '给其他团队复制规则',
    html`<div class="stack">${summary(readMethod(file))}
 <p>只复制以上参数。团队标识、名称、清单、通知、时间窗、人员、授权、排班和全部业务记录都会移除。</p>
 <small>接收方在自己的 VolunKit 中点「打开项目」，选择此 JSON，绑定团队后重新填写。继续原工作请使用「迁移项目」。</small></div>`,
    '下载协作模板',
    () => {
      download('VolunKit-协作模板.json', JSON.stringify(file, null, 2))
      dialog.close()
      toast('已导出协作模板，原项目仍需单独保存')
    },
  )
}
function complete(seed, team, run, batch = false) {
  const timed = seed.strategy !== 'queue'
  form(
    '核对保留规则和待填项',
    html`<div class="stack">
 <b>${team.team} · ${team.teamKey}</b>${summary(seed)}
 <small>登记时间、名册、须知与问答须重新设置。岗位联动需新排班。请在开放前核对分组、资源与配额。</small>
 ${field('name', '本批名称', seed.name || '', { required: true, limit: 120 })}
 <div class="fields">${date('from', '开始时间（北京时间）')}${date('until', timed ? '新截止时间（必填，北京时间）' : '截止时间（北京时间）')}</div>
 ${timed && html`<small>沿用${strategies[seed.strategy]}，须设未来截止时间，原抽签结果与次序不带入。</small>`}
 ${seed.restricted && textArea('roster', '本队新名册（必填）', '', '每行一个代号')}
 </div>`,
    batch ? '新增空白批次' : '建立空白项目',
    (f) => {
      const plan = freshPlan(
        seed,
        {
          from: f.from.replace('T', ' '),
          until: f.until.replace('T', ' '),
          roster: (f.roster || '')
            .split(/\r?\n/)
            .map((x) => x.trim())
            .filter(Boolean),
        },
        Date.now(),
      )
      return run({ ...(!batch ? team : {}), name: f.name, plan })
    },
    true,
  )
}
function bindMethod(file, run, existing) {
  const seed = readMethod(file)
  form(
    '先绑定接收团队',
    html`<div class="stack">
 <p>协作模板不含原团队标识和数据。${existing ? '将为当前项目增加一个空白批次。' : '请使用接收团队的标识，与自己的微信环境保持一致。建立项目后不可更换。'}</p>
 ${
   existing
     ? html`<div class="note">${existing.team} · ${existing.teamKey} · ${existing.title}</div>`
     : html`<div class="fields">
 ${field('team', '接收团队名称', '', { required: true, limit: 32 })}
 ${field('teamKey', '接收团队标识', '', { required: true, limit: 40, placeholder: '小写字母开头' })}
 ${field('title', '新项目名称', '', { required: true })}
 ${field('color', '主题色', '#146755', { type: 'color' })}</div>`
 }
 ${check('confirmed', '已核对接收团队标识')}
 </div>`,
    '绑定并查看规则',
    (f) => {
      ensure(f.confirmed, 'TEAM', '请核对接收团队标识')
      complete(seed, identity(existing || f), run, !!existing)
    },
  )
}
function importMethod(project, run) {
  form(
    '从模板增加批次',
    html`<label class="field">选择协作模板 JSON<input name="template" type="file" accept=".json" required></label>`,
    '检查文件',
    async (f, target) => {
      ensure(f.template.size <= 8192, 'SIZE', '仅支持协作模板，请检查文件类型')
      let file
      try {
        file = JSON.parse(await f.template.text())
      } catch {
        throw new RuleError('FORMAT', '无法读取协作模板')
      }
      if (dialog.open && target.isConnected) bindMethod(file, run, project)
    },
  )
}
module.exports = { shareMethod, complete, bindMethod, importMethod }
