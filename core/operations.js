// Kept separate from the reducers so the cloud client ships no server logic.
const reads = [
  'opsView',
  'opsLog',
  'opsPreview',
  'view',
  'report',
  'archiveList',
  'archiveView',
  'archiveExport',
  'projectExport',
  'workspaceView',
  'workspaceExport',
  'workspacePreview',
  'workspaceTransfer',
  'workspaceDispatch',
]
const readOnly = (type) => reads.includes(type)
module.exports = { readOnly }
