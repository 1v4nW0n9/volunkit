// Kept separate from the reducers so the cloud client ships no server logic.
const reads = [
  'view',
  'report',
  'projectExport',
  'workspaceView',
  'workspaceExport',
  'workspacePreview',
  'workspaceTransfer',
  'workspaceDispatch',
]
const readOnly = (type) => reads.includes(type)
module.exports = { readOnly }
