// Compare the organization's last approved policy with a draft. Deployment
// files describe defaults, not decisions already made by an organization.
const { MODES, post, publication } = require('./policy')

function weaker(next, old) {
  return MODES.indexOf(next) < MODES.indexOf(old)
}

function summary(row, team) {
  const { mode, initiator, reviewer, exempt } = row
  return {
    mode: mode === 'inherit' ? team.defaultMode : mode,
    inherit: mode === 'inherit',
    initiator,
    reviewer,
    exempt,
  }
}

function positionRisks(before, after) {
  const changes = []
  if (weaker(after.minimum, before.minimum) || weaker(after.defaultMode, before.defaultMode)) {
    const limits = (p) => ({ minimum: p.minimum, defaultMode: p.defaultMode })
    changes.push({ scope: 'team', previous: limits(before), proposed: limits(after) })
  }
  for (const p of after.positions) {
    const old = post(before, p.id)
    if (
      (p.route === 'claim' && old?.route !== 'claim') ||
      (old &&
        (old.approver !== p.approver ||
          old.requires.some((k) => !p.requires.includes(k)) ||
          (old.route === 'review' && p.route !== 'review')))
    ) {
      changes.push({ scope: 'position', id: p.id, previous: old || null, proposed: p })
    }
  }
  return changes
}

function policyImpact(config, before, after) {
  const bindings = []
  const confirmChanges = positionRisks(before, after)
  for (const t of config.templates) {
    const old = before.templates.find((row) => row.id === t.id)
    const next = after.templates.find((row) => row.id === t.id)
    const rebind = old?.version !== t.version
    const previous = old ? summary(old, before) : null
    const declared = summary(publication(t.publication), after)
    const proposed = summary(next, after)
    const roles = ['initiator', 'reviewer', 'exempt']
    const changedPosts = roles.some((k) => (previous || declared)[k] !== proposed[k])
    if (
      !rebind &&
      !changedPosts &&
      previous.mode === proposed.mode &&
      previous.inherit === proposed.inherit
    )
      continue
    const change = {
      scope: 'template',
      id: t.id,
      version: t.version,
      previousVersion: old?.version ?? null,
      previous,
      declared,
      teamDefault: after.defaultMode,
      proposed,
    }
    bindings.push(change)
    if (
      changedPosts ||
      (previous && weaker(proposed.mode, previous.mode)) ||
      (rebind && weaker(proposed.mode, declared.mode))
    )
      confirmChanges.push(change)
  }
  return { bindings, confirmChanges }
}
module.exports = { policyImpact }
