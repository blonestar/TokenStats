import React from 'react'
import { REFRESH_INTERVAL_MINUTES, type DashboardSource, type RefreshSettings } from '../../../shared/contracts'
import { dateTimeLabel, refreshIntervalLabel } from '../format'
import { SettingRow, SettingsSection, Switch, useSaveError } from './controls'

const latestScan = (sources: DashboardSource[]): string | null => sources.reduce<string | null>((latest, source) => source.lastSuccessfulScan && (!latest || source.lastSuccessfulScan > latest) ? source.lastSuccessfulScan : latest, null)

export function RefreshSection({ sources, refreshSettings, busy, scanning, onScan, onChange }: { sources: DashboardSource[]; refreshSettings: RefreshSettings; busy: boolean; scanning: boolean; onScan: () => Promise<void>; onChange: (changes: Partial<RefreshSettings>) => Promise<void> }): React.JSX.Element {
  const { error, save } = useSaveError()
  const failure = 'Refresh settings could not be saved. Try again.'
  const action = <button className="secondary-button" type="button" onClick={() => void onScan()} disabled={busy} aria-busy={scanning}>{scanning ? 'Refreshing…' : 'Refresh now'}</button>
  return <SettingsSection title="Data refresh" description="TokenStats imports usage metadata from local source logs at startup and keeps the dashboard current in the background. Source content is never stored." actions={action} error={error}>
    <div className="settings-rows">
      <SettingRow title="Automatic refresh" description="Refresh local sources while TokenStats is running, including when the window is hidden in the tray." control={(id) => <Switch id={id} checked={refreshSettings.enabled} onChange={(enabled) => void save(() => onChange({ enabled }), failure)} />} />
      <SettingRow nested disabled={!refreshSettings.enabled} title="Refresh interval" description="Time to wait after the previous refresh finishes." control={(id) => <select id={id} value={refreshSettings.intervalMinutes} disabled={!refreshSettings.enabled} onChange={(event) => void save(() => onChange({ intervalMinutes: Number(event.target.value) as RefreshSettings['intervalMinutes'] }), failure)}>{REFRESH_INTERVAL_MINUTES.map((minutes) => <option key={minutes} value={minutes}>{refreshIntervalLabel(minutes)}</option>)}</select>} />
    </div>
    <dl className="settings-facts">
      <div><dt>Last successful refresh</dt><dd>{dateTimeLabel(latestScan(sources), 'Not refreshed yet')}</dd></div>
      <div><dt>Schedule</dt><dd>{refreshSettings.enabled ? refreshIntervalLabel(refreshSettings.intervalMinutes) : 'Manual only'}</dd></div>
    </dl>
  </SettingsSection>
}
