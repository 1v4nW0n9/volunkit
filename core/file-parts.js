// Bound the *escaped* JSON field, even when it contains a serialized project.
// Mini program runtimes do not all expose TextEncoder or Buffer.
const PART_BYTES = 72 * 1024
const MAX_PARTS = 64
const fileReads = ['workspaceExport', 'workspaceTransfer', 'projectExport', 'archiveExport', 'report']
function split(text) {
  const parts = []
  let start = 0,
    bytes = 0
  for (let i = 0; i < text.length; i++) {
    const c = text.codePointAt(i)
    const length =
      c < 32 ? 6 : c === 34 || c === 92 ? 2 : c < 128 ? 1 : c < 2048 ? 2 : c <= 65535 ? 3 : 4
    if (bytes + length > PART_BYTES) {
      parts.push(text.slice(start, i))
      start = i
      bytes = 0
    }
    bytes += length
    if (c > 65535) i++
  }
  parts.push(text.slice(start))
  return parts
}
module.exports = { split, PART_BYTES, MAX_PARTS, fileReads }
