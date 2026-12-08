import React, { useEffect, useState } from 'react'
import type { DashboardSource, RefreshSettings, SourceSettings, UpdateSettings, UpdateState } from '../../../shared/contracts'
import { hasUpdateAction } from '../update-action'
import { AboutSection } from './AboutSection'
import { ChangelogSection } from './ChangelogSection'
import { HarnessesSection } from './HarnessesSection'
import { RefreshSection } from './RefreshSection'
import { ResetSection } from './ResetSection'
import { SupportSection } from './SupportSection'
import { loadSettingsSection, saveSettingsSection, type SettingsSectionId } from './settings-preferences'
import { UpdatesSection } from './UpdatesSection'

export type SettingsPageProps = {
  version: string | null
  sources: DashboardSource[]
  sourceSettings: SourceSettings
  onToggleSourceVisible: (sourceId: string) => Promise<void>
  onToggleSourceIncluded: (sourceId: string) => Promise<void>
  refreshSettings: RefreshSettings
  onRefreshSettings: (changes: Partial<RefreshSettings>) => Promise<void>
  scanning: boolean
  resetting: boolean
  onScan: () => Promise<void>
  onReset: () => Promise<void>
  updateState: UpdateState
  onUpdateAction: () => Promise<void>
  onCheckForUpdates: () => Promise<void>
  onUpdateSettings: (changes: Partial<UpdateSettings>) => Promise<void>
  onReportProblem: () => void
}

const NAV: Array<{ id: SettingsSectionId; label: string }> = [
  { id: 'harnesses', label: 'Harnesses' },
  { id: 'refresh', label: 'Data refresh' },
  { id: 'updates', label: 'Updates' },
  { id: 'data', label: 'Data & reset' },
  { id: 'changelog', label: 'Changelog' },
  { id: 'support', label: 'Report a problem' },
  { id: 'about', label: 'About' }
]

export function SettingsPage(props: SettingsPageProps): React.JSX.Element {
  const [section, setSection] = useState<SettingsSectionId>(() => loadSettingsSection())
  useEffect(() => { saveSettingsSection(section) }, [section])
  const busy = props.scanning || props.resetting
  const badge = (id: SettingsSectionId): boolean => id === 'updates' && hasUpdateAction(props.updateState)
  return <div className="settings-layout">
    <nav className="settings-nav" aria-label="Settings sections">
      <p className="section-kicker">Settings</p>
      {NAV.map((item) => <button key={item.id} type="button" onClick={() => setSection(item.id)} aria-current={section === item.id ? 'page' : undefined}>
        <span>{item.label}</span>{badge(item.id) && <span className="settings-nav-badge" aria-label="Update available" />}
      </button>)}
    </nav>
    <div className="settings-content">
      {section === 'harnesses' && <HarnessesSection sources={props.sources} sourceSettings={props.sourceSettings} onToggleVisible={props.onToggleSourceVisible} onToggleIncluded={props.onToggleSourceIncluded} />}
      {section === 'refresh' && <RefreshSection sources={props.sources} refreshSettings={props.refreshSettings} busy={busy} scanning={props.scanning} onScan={props.onScan} onChange={props.onRefreshSettings} />}
      {section === 'updates' && <UpdatesSection version={props.version} updateState={props.updateState} onUpdateAction={props.onUpdateAction} onCheckForUpdates={props.onCheckForUpdates} onChange={props.onUpdateSettings} />}
      {section === 'data' && <ResetSection busy={busy} resetting={props.resetting} onReset={props.onReset} />}
      {section === 'changelog' && <ChangelogSection version={props.version} />}
      {section === 'support' && <SupportSection onReportProblem={props.onReportProblem} />}
      {section === 'about' && <AboutSection version={props.version} updatesSupported={props.updateState.status !== 'unsupported'} />}
    </div>
  </div>
}
