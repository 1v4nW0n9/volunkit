const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { defaults, fixture } = require('./fixture')

const root = path.resolve(__dirname, '..')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const documents = [
  'README.md',
  'CONTRIBUTING.md',
  'SECURITY.md',
  'docs/toolkit.md',
  'docs/web.md',
  'docs/migration.md',
  'docs/roadmap.md',
  'docs/configuration.md',
  'docs/architecture.md',
  'docs/deploy.md',
  'docs/cloud-contract.md',
  'docs/review-04.md',
  'docs/pilot-review.md',
  'tests/fixtures/compat/README.md',
  'docs/positions.md',
  'docs/reuse.md',
  'labs/reuse/README.md',
]

test('research pages and the source register cite the same immutable repositories', () => {
  const sources = JSON.parse(read('labs/reuse/sources.json'))
  const report = read('docs/reuse.md')
  assert.equal(new Set(sources.map((s) => s.repo)).size, 12)
  assert.equal(sources.filter((s) => s.license === 'MIT').length, 9)
  assert.equal(sources.filter((s) => !s.licenseFile).length, 2)
  for (const { repo, rev, licenseFile, evidence } of sources) {
    assert.match(rev, /^[a-f0-9]{40}$/)
    const root = 'https://github.com/' + repo
    assert.ok(report.includes(root + '/tree/' + rev), repo)
    if (licenseFile) assert.ok(report.includes(root + '/blob/' + rev + '/' + licenseFile), repo)
    assert.ok(
      Object.values(evidence).some((file) => report.includes(root + '/blob/' + rev + '/' + file)),
      repo,
    )
  }
})

test('repository documentation links resolve and command names match the package', () => {
  const scripts = Object.keys(JSON.parse(read('package.json')).scripts)
  for (const name of documents) {
    const doc = read(name)
    for (const [, link] of doc.matchAll(/\]\(([^)]+)\)/g)) {
      const [target] = link.split(/[?#]/)
      if (target.startsWith('https://') || !target) continue
      assert.ok(fs.existsSync(path.resolve(root, path.dirname(name), target)), name + ' → ' + link)
    }
    for (const [, script] of doc.matchAll(/npm run ([a-z:-]+)/g))
      assert.ok(scripts.includes(script), script)
  }
})

test('the configuration guide includes a working custom template with one approval', () => {
  const sample = read('docs/configuration.md').match(/```json\s*([\s\S]*?)```/)
  assert.ok(sample)
  const config = defaults()
  config.templates = JSON.parse(sample[1])
  const f = fixture(config)
  assert.equal(f.event().status.staff.minimum, 5)
  f.act('member', 'enroll')
  f.act('owner', 'confirm')
  assert.equal(f.event().status.opening, 'open')
  f.reserve(f.event().shareToken)
  assert.equal(f.event().status.audience.remaining, 6)
})
