const app = getApp()
module.exports = {
  importPanel() {
    const certs = Object.entries(this.data.team.qualifications).map(([id, name]) => ({
      id,
      name,
      date: '',
      checked: false,
    }))
    this.setData({ importing: !this.data.importing, batch: false, certs, roster: '' })
  },
  toggleBatch() {
    this.setData({ batch: !this.data.batch, roster: '' })
  },
  certificate(event) {
    const { index } = event.currentTarget.dataset
    this.setData({ ['certs[' + index + '].checked']: !!event.detail.value })
  },
  expiry(event) {
    const { index } = event.currentTarget.dataset
    this.setData({ ['certs[' + index + '].date']: event.detail?.value || '' })
  },
  rosterText(event) {
    this.setData({ roster: event.detail.value })
  },
  verified(event) {
    const { userId, name, basis } = event.detail.value
    const qualifications = {}
    const selected = this.data.certs.filter((c) => c.checked)
    for (const c of selected)
      qualifications[c.id] = c.date ? Date.parse(c.date + 'T23:59:59+08:00') : null
    const row = { userId: userId.trim(), name: name.trim(), basis: basis.trim(), qualifications }
    if (!row.userId || !row.name || !row.basis) return app.error(this, '请填写账号、称呼和核验依据编号')
    const certs = selected.map((c) => c.name + ' · ' + (c.date || '长期有效')).join('\n')
    return this.commit(
      { type: 'opsImport', rows: [row] },
      '核对已验证档案',
      row.name +
        ' · ' +
        row.userId +
        '\n' +
        (certs || '未授予专业资质') +
        '\n依据 ' +
        row.basis +
        '\n仅登记在册，不授予任职。',
      '登记',
    )
  },
  importRoster() {
    let rows
    try {
      rows = JSON.parse(this.data.roster)
      if (
        !Array.isArray(rows) ||
        !rows.length ||
        rows.length > 20 ||
        !rows.every((r) => r?.userId && r.name && r.qualifications && r.basis)
      )
        throw Error()
    } catch {
      return app.error(
        this,
        '请粘贴 1 至 20 条已核实的名册 JSON 数组，含账号、称呼、资质及核验依据编号。',
      )
    }
    const names = rows.map((r) => r.name + ' · ' + r.userId).join('\n')
    return this.commit(
      { type: 'opsImport', rows },
      '核对 ' + rows.length + ' 名成员',
      names + '\n已核验成员资质和依据，仅建立在册档案，不授予任职。',
      '导入',
    )
  },
}
