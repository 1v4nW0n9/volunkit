const { organization: ui } = require('../../client')
const { ask } = require('../../ui')
const app = getApp()
const config = app.site.config
const copy = (value) => JSON.parse(JSON.stringify(value))
module.exports = {
  loadDraft(draft) {
    this.setData({ edit: ui.editor(config, draft), preview: null })
  },
  restoreDraft() {
    this.loadDraft(this.data.org.policy)
    this.setData({ editing: -1, source: '' })
  },
  editPost(event) {
    const index = Number(event.currentTarget.dataset.index)
    this.setData({ editing: this.data.editing === index ? -1 : index })
  },
  addPost() {
    try {
      const draft = ui.addPosition(this.data.edit.draft)
      this.loadDraft(draft)
      this.setData({ editing: draft.positions.length - 1 })
    } catch (error) {
      app.error(this, error.message)
    }
  },
  async removePost(event) {
    const index = Number(event.currentTarget.dataset.index)
    const draft = this.data.edit.draft
    try {
      const next = ui.removePosition(draft, index)
      if (await ask('从草案删除岗位', draft.positions[index].name + ' · 保存前可重置草案。')) {
        this.loadDraft(next)
        this.setData({ editing: -1 })
      }
    } catch (error) {
      app.error(this, error.message)
    }
  },
  mode(event) {
    const { key, index } = event.currentTarget.dataset
    const draft = copy(this.data.edit.draft)
    const n = Number(event.detail.value)
    if (key === 'mode') draft.templates[index].mode = ui.CHOICES[n]
    else draft[key] = ui.MODES[n]
    this.loadDraft(draft)
  },
  binding(event) {
    const { rule, field } = event.currentTarget.dataset
    const edit = this.data.edit
    const draft = copy(edit.draft)
    const binding = edit.rules[rule].fields[field]
    draft.templates[rule][binding.key] = binding.options[Number(event.detail.value)].id
    this.loadDraft(draft)
  },
  postField(event) {
    const { index, key } = event.currentTarget.dataset
    const draft = copy(this.data.edit.draft)
    const p = draft.positions[index]
    const v = event.detail.value
    if (key === 'approver') p.approver = this.data.edit.posts[index].appointments[Number(v)].id
    else if (key === 'route') p.route = ui.ROUTES[Number(v)]
    else if (key === 'name') p.name = v.trim()
    else if (key === 'requires' || key === 'permissions') p[key] = v
    else p[key] = key === 'maximum' && v === '' ? null : Number(v)
    this.loadDraft(draft)
  },
  copyPolicy(event) {
    try {
      const draft = this.data.edit.draft
      ui.validatePolicy(config, draft)
      const data = event.currentTarget.dataset.mode === 'hints' ? ui.hints(config, draft) : draft
      wx.setClipboardData({ data: JSON.stringify(data) })
    } catch (error) {
      app.error(this, error.message)
    }
  },
  source(event) {
    this.setData({ source: event.detail.value })
  },
  importPolicy() {
    try {
      const draft = ui.importDraft(config, this.data.edit.draft, JSON.parse(this.data.source))
      this.loadDraft(draft)
      this.setData({ source: '' })
      wx.showToast({ title: '已载入草案，尚未生效', icon: 'none' })
    } catch (error) {
      app.error(this, error.code ? error.message : '建议或完整方案应为 JSON，请重新核对')
    }
  },
  async previewPolicy() {
    const { org, edit } = this.data
    if (edit.warning) return app.error(this, edit.warning)
    const changes = ui.changes(config, org.previousPolicy, edit.draft)
    if (!changes.length) return app.error(this, '当前规则没有变化')
    const reply = await app.run(
      this,
      { type: 'opsPreview', policy: edit.draft, opsVersion: org.version },
      '',
      ['FORBIDDEN', 'STALE'],
    )
    if (
      reply?.ok &&
      org.version === this.data.org?.version &&
      JSON.stringify(this.data.edit?.draft) === JSON.stringify(edit.draft)
    )
      this.setData({
        preview: {
          changes,
          ...reply.impact,
          ...ui.comparison(config, org.previousPolicy, edit.draft, reply.impact),
        },
      })
    else if (reply && !reply.ok) {
      app.error(this, reply.message)
      await this.refresh()
    }
  },
  async savePolicy() {
    const { org, edit, preview } = this.data
    if (!preview || this.sending) return
    const { risks, confirmChanges } = preview
    for (const [i, risk] of risks.entries()) {
      if (!(await ask('单独确认变更 ' + (i + 1) + '/' + risks.length, risk, '已核对'))) return
      if (this.data.preview !== preview) return app.error(this, '草案已变化，请重新预览')
    }
    const message =
      '将暂停 ' +
      preview.paused +
      ' 项任职，恢复 ' +
      preview.restored +
      ' 项，剩余 ' +
      preview.admins +
      ' 名有效业务管理员。现有活动保留原审批规则，任期长度仅适用于新任命。'
    return this.commit(
      { type: 'opsPolicy', policy: edit.draft, confirmChanges },
      '使 ' + preview.changes.length + ' 项变更生效',
      message,
      '发布规则',
      org.version,
    )
  },
}
