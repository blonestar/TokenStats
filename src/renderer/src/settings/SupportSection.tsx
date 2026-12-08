import React from 'react'
import { SettingsSection } from './controls'

export function SupportSection({ onReportProblem }: { onReportProblem: () => void }): React.JSX.Element {
  const action = <button className="scan-button" type="button" onClick={onReportProblem}>Report a problem</button>
  return <SettingsSection title="Report a problem" description="Describe what went wrong and open a prefilled GitHub issue. You review the full report before anything leaves this computer, and you submit it yourself on GitHub." actions={action}>
    <dl className="about-list">
      <div><dt>Included</dt><dd>App, Electron, and OS versions, locale and time zone, source status and parser versions, anonymized source folders, file and event counts, recent scan results and warnings, recent critical errors (error type, code, and code location only), names of top-level folders in known app data locations, and your TokenStats settings.</dd></div>
      <div><dt>Never included</dt><dd>Prompts, responses, file contents, error messages, file or project names, session IDs, environment variable values, tokens, credentials, or your OS user name.</dd></div>
      <div><dt>Submission</dt><dd>TokenStats opens the GitHub issue form in your browser. Nothing is sent automatically, and a GitHub account is needed to submit the issue.</dd></div>
    </dl>
  </SettingsSection>
}
