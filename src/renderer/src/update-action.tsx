import React from 'react'
import type { UpdateState } from '../../shared/contracts'

const ACTIVE_UPDATE_STATUSES: ReadonlyArray<UpdateState['status']> = ['available', 'downloading', 'downloaded', 'installing']

export const hasUpdateAction = (state: UpdateState): boolean => ACTIVE_UPDATE_STATUSES.includes(state.status)

export function updateStatusText(state: UpdateState): string {
  if (state.status === 'unsupported') return 'Automatic updates are currently available only when TokenStats is running from a packaged Linux AppImage.'
  if (state.status === 'checking') return 'Checking for a compatible update…'
  if (state.status === 'available') return `Version ${state.version ?? 'new'} is available. Download it when you are ready.`
  if (state.status === 'downloading') return `Downloading ${state.version ? `version ${state.version}` : 'the update'}… ${state.progress ?? 0}%`
  if (state.status === 'downloaded') return state.message ?? `Version ${state.version ?? 'the update'} is downloaded and ready to install.`
  if (state.status === 'installing') return state.message ?? 'Installing the update and restarting TokenStats…'
  if (state.status === 'error') return state.message ?? 'Update check unavailable. Try again.'
  if (!state.settings.enabled) return 'Automatic update checks are disabled. You can still check manually.'
  return 'No compatible update is available.'
}

function UpdateIcon({ status }: { status: UpdateState['status'] }): React.JSX.Element {
  if (status === 'downloaded' || status === 'installing') return <svg className="update-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 11a8.1 8.1 0 0 0-14.8-4.3L3 9" /><path d="M3 4v5h5" /><path d="M4 13a8.1 8.1 0 0 0 14.8 4.3L21 15" /><path d="M21 20v-5h-5" /></svg>
  return <svg className="update-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 21h14" /></svg>
}

export function UpdateAction({ state, onAction }: { state: UpdateState; onAction: () => Promise<void> }): React.JSX.Element | null {
  if (!hasUpdateAction(state)) return null
  const label = state.status === 'available' ? `New update available${state.version ? ` · v${state.version}` : ''}` : state.status === 'downloading' ? `Downloading update · ${state.progress ?? 0}%` : state.status === 'downloaded' ? state.canInstall ? 'Restart to install new version' : 'Waiting to install…' : 'Installing update…'
  const disabled = state.status === 'downloading' || state.status === 'installing' || (state.status === 'downloaded' && !state.canInstall)
  return <button type="button" className={`update-button is-${state.status}`} onClick={() => void onAction()} disabled={disabled} aria-busy={state.status === 'downloading' || state.status === 'installing'} aria-label={label} title={label}><UpdateIcon status={state.status} /><span>{label}</span></button>
}
