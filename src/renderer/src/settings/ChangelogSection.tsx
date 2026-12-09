import React, { useId, useMemo, useState } from 'react'
import changelogMarkdown from '../../../../CHANGELOG.md?raw'
import { PROJECT_URL } from '../../../shared/contracts'
import { CHANGE_TYPES, parseChangelog, type ChangelogRelease } from '../changelog'
import { SettingsSection } from './controls'

const releaseDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const formatDate = (value: string): string => {
  const [year, month, day] = value.split('-').map(Number)
  return releaseDate.format(new Date(year, month - 1, day))
}
const typeCounts = (release: ChangelogRelease): Array<{ type: string; count: number }> => CHANGE_TYPES.map((type) => ({ type, count: release.entries.filter((entry) => entry.type === type).length })).filter((item) => item.count > 0)

export function ChangelogSection({ version }: { version: string | null }): React.JSX.Element {
  const releases = useMemo(() => parseChangelog(changelogMarkdown), [])
  const initiallyOpen = releases.some((release) => release.version === version) ? version : releases[0]?.version
  const [openVersions, setOpenVersions] = useState<ReadonlySet<string>>(() => new Set(initiallyOpen ? [initiallyOpen] : []))
  const toggle = (releaseVersion: string): void => setOpenVersions((current) => {
    const next = new Set(current)
    if (!next.delete(releaseVersion)) next.add(releaseVersion)
    return next
  })
  return <SettingsSection title="Changelog" description="What changed in each TokenStats version, newest first. Not every version is published as a GitHub release.">
    <ol className="changelog">
      {releases.map((release) => <ChangelogItem key={release.version} release={release} installed={release.version === version} open={openVersions.has(release.version)} onToggle={() => toggle(release.version)} />)}
    </ol>
    <a className="changelog-releases" href={`${PROJECT_URL}/releases`} target="_blank" rel="noreferrer">Published releases on GitHub</a>
  </SettingsSection>
}

function ChangelogItem({ release, installed, open, onToggle }: { release: ChangelogRelease; installed: boolean; open: boolean; onToggle: () => void }): React.JSX.Element {
  const panelId = useId()
  const entries = [...release.entries].sort((left, right) => CHANGE_TYPES.indexOf(left.type) - CHANGE_TYPES.indexOf(right.type))
  return <li className={`changelog-release${open ? ' is-open' : ''}`}>
    <button type="button" className="changelog-toggle" aria-expanded={open} aria-controls={panelId} onClick={onToggle}>
      <svg className="changelog-chevron" viewBox="0 0 16 16" aria-hidden="true"><path d="m6 4 4 4-4 4" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
      <span className="changelog-version">v{release.version}</span>
      {installed && <span className="changelog-installed">Installed</span>}
      <time dateTime={release.date}>{formatDate(release.date)}</time>
      <span className="changelog-counts">{typeCounts(release).map(({ type, count }) => <span key={type} className={`change-badge is-${type.toLowerCase()}`}>{count} {type}</span>)}</span>
    </button>
    {open && <div className="changelog-panel" id={panelId}>
      <ul>
        {entries.map((entry, index) => <li key={index}><span className={`change-badge is-${entry.type.toLowerCase()}`}>{entry.type}</span><span>{entry.text}</span></li>)}
      </ul>
    </div>}
  </li>
}
