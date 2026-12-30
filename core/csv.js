function csv(rows) {
  function quote(cell) {
    const value = String(cell ?? '')
    // oxlint-disable-next-line no-control-regex -- detect leading controls before formula markers
    const risky = /^[\s\u0000-\u001f\u007f\u200b]*[=+@-]|^[\t\r\n]/.test(value.normalize('NFKC'))
    return '"' + (risky ? "'" : '') + value.replace(/"/g, '""') + '"'
  }
  return '\uFEFF' + rows.map((line) => line.map(quote).join(',')).join('\r\n') + '\r\n'
}
module.exports = { csv }
