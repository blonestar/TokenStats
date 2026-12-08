import React from 'react'
import { UPDATE_INTERVAL_HOURS, type UpdateSettings, type UpdateState } from '../../../shared/contracts'
import { dateTimeLabel, updateIntervalLabel } from '../format'
import { hasUpdateAction, UpdateAction, updateStatusText } from '../update-action'
import { SettingRow, SettingsSection, Switch, useSaveError } from './controls'

export function UpdatesSection({ version, updateState, onUpdateAction, onCheckForUpdates, onChange }: { version: string | null; updateState: UpdateState; onUpdateAction: () => Promise<void>; onCheckForUpdates: () => Promise<void>; onChange: (changes: Partial<UpdateSettings>) => Promise<void> }): React.JSX.Element {
  const { error, save } = useSaveError()
  const failure = 'Update settings could not be saved. Try again.'
  const supported = updateState.status !== 'unsupported'
  const settings = updateState.settings
  const scheduled = supported && settings.enabled
  const action = hasUpdateAction(updateState)
    ? <UpdateAction state={updateState} onAction={onUpdateAction} />
    : <button className="secondary-button" type="button" onClick={() => void onCheckForUpdates()} disabled={!supported || updateState.status === 'checking'} aria-busy={updateState.status === 'checking'}>{updateState.status === 'checking' ? 'Checking…' : updateState.status === 'error' ? 'Try again' : 'Check for updates'}</button>
  return <SettingsSection title="Updates" description="TokenStats checks GitHub releases for a newer version. Downloads start only after you choose to download, and installation needs a separate restart." error={error}>
    <div className={`update-summary is-${updateState.status}`}>
      <div>
        <strong>TokenStats {version ? `v${version}` : ''}</strong>
        <p role="status">{updateStatusText(updateState)}</p>
      </div>
      {action}
    </div>
    <div className="settings-rows">
      <SettingRow disabled={!supported} title="Automatic update checks" description="Check GitHub for a new version in the background without downloading it." control={(id) => <Switch id={id} checked={scheduled} disabled={!supported} onChange={(enabled) => void save(() => onChange({ enabled }), failure)} />} />
      <SettingRow nested disabled={!scheduled} title="Check on startup" description="Run an update check each time TokenStats opens." control={(id) => <Switch id={id} checked={scheduled && settings.checkOnStartup} disabled={!scheduled} onChange={(checkOnStartup) => void save(() => onChange({ checkOnStartup }), failure)} />} />
      <SettingRow nested disabled={!scheduled} title="Check interval" description="Time between scheduled checks while TokenStats is running." control={(id) => <select id={id} value={settings.intervalHours} disabled={!scheduled} onChange={(event) => void save(() => onChange({ intervalHours: Number(event.target.value) as UpdateSettings['intervalHours'] }), failure)}>{UPDATE_INTERVAL_HOURS.map((hours) => <option key={hours} value={hours}>{updateIntervalLabel(hours)}</option>)}</select>} />
    </div>
    {supported && <dl className="settings-facts">
      <div><dt>Last checked</dt><dd>{dateTimeLabel(updateState.lastCheckedAt, 'Not checked yet')}</dd></div>
      <div><dt>Next scheduled check</dt><dd>{scheduled ? dateTimeLabel(updateState.nextCheckAt, 'Not scheduled yet') : 'Disabled'}</dd></div>
    </dl>}
  </SettingsSection>
}
