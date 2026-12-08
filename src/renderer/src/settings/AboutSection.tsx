import React from 'react'
import { PROJECT_URL } from '../../../shared/contracts'
import tokenStatsIcon from '../../../../assets/icons/64x64.png'
import { SettingsSection } from './controls'

export function AboutSection({ version, updatesSupported }: { version: string | null; updatesSupported: boolean }): React.JSX.Element {
  return <SettingsSection title="About" description="Local-first token usage dashboard for AI coding assistants.">
    <div className="about-identity">
      <img src={tokenStatsIcon} alt="" width="56" height="56" />
      <div>
        <strong>TokenStats</strong>
        <span>Version {version ?? '…'} · by Bojan · <a href={PROJECT_URL} target="_blank" rel="noreferrer">GitHub repository</a></span>
      </div>
    </div>
    <dl className="about-list">
      <div><dt>Privacy</dt><dd>Only token usage metadata is imported. Prompt and response content is never stored.</dd></div>
      <div><dt>Local data</dt><dd>The usage database, backups, and settings stay in the TokenStats application data folder of the current OS user. Nothing is uploaded.</dd></div>
      <div><dt>Cost estimates</dt><dd>Costs are API-equivalent estimates from reviewed pricing snapshots, not observed bills. Subscription usage is not converted into a bill.</dd></div>
      <div><dt>Updates</dt><dd>{updatesSupported ? 'In-app updates are enabled for this packaged Linux AppImage.' : 'In-app updates are available only in the packaged Linux AppImage. Other builds are updated from GitHub releases.'}</dd></div>
    </dl>
  </SettingsSection>
}
