import React from 'react'
import tokenStatsIcon from '../../../../assets/icons/64x64.png'
import { SettingsSection } from './controls'

const PROJECT_URL = 'https://github.com/blonestar/TokenStats'

export function AboutSection({ version, updatesSupported }: { version: string | null; updatesSupported: boolean }): React.JSX.Element {
  return <SettingsSection title="About" description="Local-first token usage dashboard for AI coding assistants.">
    <div className="about-identity">
      <img src={tokenStatsIcon} alt="" width="56" height="56" />
      <div><strong>TokenStats</strong><span>Version {version ?? '…'} · by Bojan</span></div>
    </div>
    <dl className="settings-facts is-stacked">
      <div><dt>Privacy</dt><dd>Only token usage metadata is imported. Prompt and response content is never stored.</dd></div>
      <div><dt>Local data</dt><dd>The usage database, backups, and settings stay in the TokenStats application data folder of the current OS user. Nothing is uploaded.</dd></div>
      <div><dt>Cost estimates</dt><dd>Costs are API-equivalent estimates from reviewed pricing snapshots, not observed bills. Subscription usage is not converted into a bill.</dd></div>
      <div><dt>Updates</dt><dd>{updatesSupported ? 'In-app updates are enabled for this packaged Linux AppImage.' : 'In-app updates are available only in the packaged Linux AppImage. Other builds are updated from GitHub releases.'}</dd></div>
      <div><dt>Project</dt><dd><span className="selectable">{PROJECT_URL}</span></dd></div>
    </dl>
  </SettingsSection>
}
