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
// Activity commands that either rely on a governed decision or write to
// personnel records. Keep client forms, field validation and writes aligned.
const needsOpsVersion = (type) =>
  ['member', 'create', 'review', 'takeover', 'reviewHandoff', 'grant'].includes(type)
module.exports = { readOnly, needsOpsVersion }
