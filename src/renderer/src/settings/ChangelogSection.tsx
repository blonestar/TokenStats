import React, { useMemo } from 'react'
import changelogMarkdown from '../../../../CHANGELOG.md?raw'
import { PROJECT_URL } from '../../../shared/contracts'
import { CHANGE_TYPES, parseChangelog } from '../changelog'
import { SettingsSection } from './controls'

const releaseDate = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
const formatDate = (value: string): string => {
  const [year, month, day] = value.split('-').map(Number)
  return releaseDate.format(new Date(year, month - 1, day))
}

export function ChangelogSection({ version }: { version: string | null }): React.JSX.Element {
  const releases = useMemo(() => parseChangelog(changelogMarkdown), [])
  return <SettingsSection title="Changelog" description="What changed in each TokenStats release, newest first.">
    <ol className="changelog">
      {releases.map((release) => {
        const entries = [...release.entries].sort((left, right) => CHANGE_TYPES.indexOf(left.type) - CHANGE_TYPES.indexOf(right.type))
        return <li className="changelog-release" key={release.version}>
          <header>
            <h3>v{release.version}</h3>
            {release.version === version && <span className="changelog-installed">Installed</span>}
            <time dateTime={release.date}>{formatDate(release.date)}</time>
            <a href={`${PROJECT_URL}/releases/tag/v${release.version}`} target="_blank" rel="noreferrer">Release on GitHub</a>
          </header>
          <ul>
            {entries.map((entry, index) => <li key={index}><span className={`change-badge is-${entry.type.toLowerCase()}`}>{entry.type}</span><span>{entry.text}</span></li>)}
          </ul>
        </li>
      })}
    </ol>
  </SettingsSection>
}
