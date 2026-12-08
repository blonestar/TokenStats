import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseChangelog } from '../src/renderer/src/changelog'

const root = join(__dirname, '..')
const changelog = readFileSync(join(root, 'CHANGELOG.md'), 'utf8')
const packageVersion = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version as string

describe('CHANGELOG.md', () => {
  const releases = parseChangelog(changelog)

  it('starts with the current package.json version', () => {
    expect(releases[0]?.version, 'Add a CHANGELOG.md section for the new version when bumping package.json').toBe(packageVersion)
  })

  it('lists unique versions from newest to oldest, each with at least one entry', () => {
    const versions = releases.map((release) => release.version)
    expect(new Set(versions).size).toBe(versions.length)
    const sorted = [...versions].sort((left, right) => right.localeCompare(left, 'en', { numeric: true }))
    expect(versions).toEqual(sorted)
    for (const release of releases) expect(release.entries.length, release.version).toBeGreaterThan(0)
  })
})

describe('changelog parser', () => {
  it('groups entries by release and change type', () => {
    expect(parseChangelog('# Changelog\n\n## [1.0.1] - 2026-01-02\n\n### Fixed\n- A `bug`.\n\n### New\n- A feature.\n\n## [1.0.0] - 2026-01-01\n\n### Platform\n- First build.\n')).toEqual([
      { version: '1.0.1', date: '2026-01-02', entries: [{ type: 'Fixed', text: 'A bug.' }, { type: 'New', text: 'A feature.' }] },
      { version: '1.0.0', date: '2026-01-01', entries: [{ type: 'Platform', text: 'First build.' }] }
    ])
  })

  it('rejects unknown change types and malformed release headings', () => {
    expect(() => parseChangelog('## [1.0.0] - 2026-01-01\n### Misc\n- x\n')).toThrow(/unknown change type "Misc"/)
    expect(() => parseChangelog('## Unreleased\n### New\n- x\n')).toThrow(/release headings/)
  })
})
