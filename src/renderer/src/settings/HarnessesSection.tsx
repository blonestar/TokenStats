import React from 'react'
import type { DashboardSource, SourceSettings } from '../../../shared/contracts'
import { dateTimeLabel, exact, sourceIndicatorClass, sourceStatusNote } from '../format'
import { SettingsSection, Switch, useSaveError } from './controls'

export function HarnessesSection({ sources, sourceSettings, onToggleVisible, onToggleIncluded }: { sources: DashboardSource[]; sourceSettings: SourceSettings; onToggleVisible: (sourceId: string) => Promise<void>; onToggleIncluded: (sourceId: string) => Promise<void> }): React.JSX.Element {
  const { error, save } = useSaveError()
  const failure = 'Harness settings could not be saved. Try again.'
  return <SettingsSection title="Harnesses" description="Choose which harnesses appear on the dashboard and which ones count toward statistics, cost estimates, and the tray summary. Hidden and excluded harnesses keep being imported, so turning one back on restores its full history." error={error}>
    <div className="harness-table" role="table" aria-label="Harnesses">
      <div className="harness-row is-head" role="row">
        <span role="columnheader">Harness</span>
        <span role="columnheader">Status</span>
        <span role="columnheader">Last scan</span>
        <span role="columnheader">Show on dashboard</span>
        <span role="columnheader">Include in statistics</span>
      </div>
      {sources.map((source) => {
        const visible = !sourceSettings.hiddenSourceIds.includes(source.sourceId)
        const included = visible && !sourceSettings.excludedSourceIds.includes(source.sourceId)
        return <div className={`harness-row${visible ? '' : ' is-hidden'}`} role="row" key={source.sourceId}>
          <span className="harness-name" role="cell">
            <strong>{source.label}</strong>
            <small>{sourceStatusNote(source.status)}</small>
            {source.warnings.map((warning, index) => <small className="harness-warning" key={`${warning.message}-${index}`}>{warning.message}{warning.count > 1 ? ` (${warning.count})` : ''}</small>)}
          </span>
          <span role="cell"><span className={sourceIndicatorClass(source.status)}>{source.status}</span></span>
          <span className="harness-scan" role="cell">
            <span>{dateTimeLabel(source.lastSuccessfulScan, 'Not scanned yet')}</span>
            <small>{exact(source.filesScanned)} files · {exact(source.eventsImported)} new events</small>
          </span>
          <span role="cell"><Switch checked={visible} label={`Show ${source.label} on the dashboard`} onChange={() => void save(() => onToggleVisible(source.sourceId), failure)} /></span>
          <span role="cell"><Switch checked={included} disabled={!visible} label={`Include ${source.label} in statistics`} onChange={() => void save(() => onToggleIncluded(source.sourceId), failure)} /></span>
        </div>
      })}
    </div>
    <p className="settings-footnote">Claude Code &amp; Desktop reads Claude Code transcripts, including Claude Desktop Code-tab sessions, plus the Cowork and local chat sessions that Claude Desktop stores on this computer. Ordinary claude.ai chats run on Anthropic's servers and keep no local usage records, so they are not counted.</p>
    <p className="settings-footnote">Experimental harnesses are off until you turn them on here.</p>
    <p className="settings-footnote">A hidden harness is always left out of statistics. Clicking a source card at the bottom of the dashboard also toggles “Include in statistics”.</p>
  </SettingsSection>
}
