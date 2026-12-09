import React from 'react'
import { SettingsSection } from './controls'

export function ResetSection({ busy, resetting, onReset }: { busy: boolean; resetting: boolean; onReset: () => Promise<void> }): React.JSX.Element {
  const action = <button className="danger-button" type="button" onClick={() => void onReset()} disabled={busy} aria-busy={resetting}>{resetting ? 'Resetting and re-importing…' : 'Reset database & re-import'}</button>
  return <SettingsSection danger title="Reset imported data" description="Rebuild the local database from the source logs. Use this when imported history looks wrong after an update or a parser change." actions={action}>
    <ol className="reset-steps">
      <li><strong>Back up</strong><span>Creates and verifies a timestamped SQLite backup of the current database.</span></li>
      <li><strong>Clear</strong><span>Removes imported events, cursors, scan history, and source status.</span></li>
      <li><strong>Re-import</strong><span>Scans the local sources again so the dashboard is rebuilt from the source logs.</span></li>
    </ol>
    <p className="settings-footnote">Codex, Claude Code & Desktop, GitHub Copilot, and Antigravity CLI source files are never changed. Harness, refresh, and update settings are kept.</p>
  </SettingsSection>
}
