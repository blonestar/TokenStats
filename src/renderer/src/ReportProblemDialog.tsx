import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { DiagnosticsReport } from '../../shared/contracts'
import { buildIssueLink, formatProblemReport } from '../../shared/problem-report'

export const PRIVACY_NOTICE = 'This report contains only diagnostic metadata (app version, OS, source status, file counts, anonymized paths, error codes). It never includes your prompts, responses, file contents, or project names. Review everything below before sending.'

function linkBody(url: string): string {
  return new URL(url).searchParams.get('body') ?? ''
}

const PASTE_SHORTCUT = navigator.platform.toLowerCase().includes('mac') ? '⌘V' : 'Ctrl+V'

export function ReportProblemDialog({ open, onClose, onCaptureScreenshot }: { open: boolean; onClose: () => void; onCaptureScreenshot: () => Promise<string | null> }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const summaryId = useId()
  const detailsId = useId()
  const [summary, setSummary] = useState('')
  const [details, setDetails] = useState('')
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [status, setStatus] = useState<string | null>(null)
  const [screenshot, setScreenshot] = useState<string | null>(null)
  const [capturing, setCapturing] = useState(false)
  const [shareConsent, setShareConsent] = useState(false)

  useEffect(() => {
    const element = dialog.current
    if (!element) return
    if (open && !element.open) element.showModal()
    if (!open && element.open) element.close()
    if (!open) return
    let current = true
    setDiagnostics(null)
    setLoadError(false)
    setStatus(null)
    setScreenshot(null)
    setShareConsent(false)
    window.tokenStats.getDiagnostics().then((report) => { if (current) setDiagnostics(report) }, () => { if (current) setLoadError(true) })
    return () => {
      current = false
      void window.tokenStats.discardScreenshot().catch(() => undefined)
    }
  }, [open])

  const problem = useMemo(() => ({ summary, details, screenshot: Boolean(screenshot) && shareConsent }), [summary, details, screenshot, shareConsent])
  const fullReport = useMemo(() => diagnostics ? formatProblemReport(problem, diagnostics) : '', [problem, diagnostics])
  const link = useMemo(() => diagnostics ? buildIssueLink(problem, diagnostics) : null, [problem, diagnostics])
  const ready = Boolean(link) && summary.trim().length > 0

  const copyText = (text: string): Promise<boolean> => window.tokenStats.copyToClipboard(text).catch(() => false)
  const copyFullReport = (): Promise<boolean> => copyText(fullReport)
  const openIssue = async (): Promise<void> => {
    if (!link || !ready) return
    const screenshotHint = screenshot && shareConsent ? ' Then use "Copy screenshot" and paste it into the issue too.' : ''
    if (link.mode === 'summary') {
      const copied = await copyFullReport()
      setStatus(copied ? `GitHub opened with a summary. The full report is on your clipboard; paste it into the issue.${screenshotHint}` : `GitHub opened with a summary. Use "Save report as file" and attach the file to the issue.${screenshotHint}`)
    } else if (screenshot && shareConsent && await window.tokenStats.copyScreenshot().catch(() => false)) {
      setStatus(`GitHub opened in your browser. The screenshot is on your clipboard: in the issue, select the line under "Screenshot" and press ${PASTE_SHORTCUT}, then submit the issue.`)
    } else {
      setStatus('GitHub opened in your browser. Review the issue there and submit it.')
    }
    window.open(link.url, '_blank', 'noopener')
  }
  const copyLink = async (): Promise<void> => {
    if (!link || !ready) return
    const copied = await copyText(link.url)
    if (!copied) setStatus('The issue link could not be copied.')
    else setStatus(link.mode === 'summary' ? 'Issue link copied. Paste it into any browser. The link holds only a summary, so also use "Copy full report" or "Save report as file" and add the full report to the issue.' : 'Issue link copied. Paste it into any browser where you are signed in to GitHub.')
  }
  const takeScreenshot = async (): Promise<void> => {
    setCapturing(true)
    try {
      const preview = await onCaptureScreenshot().catch(() => null)
      setScreenshot(preview)
      setShareConsent(false)
      setStatus(preview ? null : 'The screenshot could not be taken.')
    } finally {
      setCapturing(false)
    }
  }
  const copyScreenshot = async (): Promise<void> => setStatus(await window.tokenStats.copyScreenshot().catch(() => false) ? `Screenshot copied. Paste it into the GitHub issue with ${PASTE_SHORTCUT}.` : 'The screenshot could not be copied.')
  const saveScreenshot = async (): Promise<void> => {
    const result = await window.tokenStats.saveScreenshot().catch(() => ({ ok: false, cancelled: false }))
    if (!result.cancelled) setStatus(result.ok ? 'Screenshot saved. Drag the file into the GitHub issue to attach it.' : 'The screenshot could not be saved.')
  }
  const removeScreenshot = (): void => {
    setScreenshot(null)
    setShareConsent(false)
    void window.tokenStats.discardScreenshot().catch(() => undefined)
  }
  const copy = async (): Promise<void> => setStatus(await copyFullReport() ? 'Full report copied to the clipboard.' : 'The report could not be copied.')
  const save = async (): Promise<void> => {
    const result = await window.tokenStats.saveProblemReport(fullReport).catch(() => ({ ok: false, cancelled: false }))
    if (!result.cancelled) setStatus(result.ok ? 'Report saved.' : 'The report could not be saved.')
  }

  return <dialog ref={dialog} className={`report-dialog${capturing ? ' is-capturing' : ''}`} aria-labelledby={`${summaryId}-title`} onClose={onClose} onCancel={onClose}>
    <form method="dialog" className="report-dialog-body" onSubmit={(event) => { event.preventDefault(); void openIssue() }}>
      <header>
        <p className="section-kicker">Support</p>
        <h2 id={`${summaryId}-title`}>Report a problem</h2>
        <p className="report-privacy">{PRIVACY_NOTICE}</p>
      </header>
      <label htmlFor={summaryId}>What went wrong? <span className="report-required">Required</span></label>
      <textarea id={summaryId} rows={4} value={summary} required onChange={(event) => setSummary(event.target.value)} placeholder="For example: the dashboard shows zero for Claude Code although I use it every day." />
      <label htmlFor={detailsId}>Steps, expected and actual behavior <span className="report-optional">Optional</span></label>
      <textarea id={detailsId} rows={3} value={details} onChange={(event) => setDetails(event.target.value)} placeholder="What did you do, what did you expect, and what happened instead?" />
      {loadError && <p className="settings-error" role="alert">Diagnostics could not be collected. Close this dialog and try again.</p>}
      {!diagnostics && !loadError && <p className="settings-footnote" role="status">Collecting diagnostics…</p>}
      {link && <>
        {link.mode === 'summary' && <p className="report-notice" role="status">The full report is too long for a GitHub link. The issue will open with a summary{link.truncatedDescription ? ' and a shortened description' : ''}; the full report is copied to your clipboard so you can paste it, or you can save it as a file and attach it.</p>}
        <details className="report-preview">
          <summary>{link.mode === 'full' ? 'Preview the report sent to GitHub' : 'Preview the summary sent to GitHub'} ({linkBody(link.url).length.toLocaleString('en-US')} characters)</summary>
          <pre>{linkBody(link.url)}</pre>
        </details>
        {link.mode === 'summary' && <details className="report-preview">
          <summary>Preview the full report for the clipboard or file ({fullReport.length.toLocaleString('en-US')} characters)</summary>
          <pre>{fullReport}</pre>
        </details>}
      </>}
      <section className="report-screenshot" aria-label="Screenshot">
        <div className="report-screenshot-text">
          <strong>Screenshot <span className="report-optional">Optional</span></strong>
          <p>Shows your dashboard, including token totals, model names, and estimated costs. It is never added automatically: you paste or attach it in the GitHub issue yourself.</p>
        </div>
        {screenshot ? <div className="report-screenshot-preview">
          <img src={screenshot} alt="Preview of the dashboard screenshot" />
          <div className="report-screenshot-actions">
            <label className="report-consent">
              <input type="checkbox" checked={shareConsent} onChange={(event) => setShareConsent(event.target.checked)} />
              <span>I agree to share this screenshot. GitHub issues are public.</span>
            </label>
            <button type="button" className="secondary-button" onClick={() => void copyScreenshot()} disabled={!shareConsent}>Copy screenshot</button>
            <button type="button" className="secondary-button" onClick={() => void saveScreenshot()} disabled={!shareConsent}>Save screenshot</button>
            <button type="button" className="link-button" onClick={removeScreenshot}>Remove</button>
          </div>
        </div> : <button type="button" className="secondary-button" onClick={() => void takeScreenshot()} disabled={capturing} aria-busy={capturing}>{capturing ? 'Taking screenshot…' : 'Take dashboard screenshot'}</button>}
      </section>
      {status && <p className="report-status" role="status">{status}</p>}
      <p className="report-account">Submitting the issue requires a free GitHub account.</p>
      <footer className="report-actions">
        <button type="button" className="secondary-button" onClick={() => void copy()} disabled={!diagnostics}>Copy full report</button>
        <button type="button" className="secondary-button" onClick={() => void save()} disabled={!diagnostics}>Save report as file</button>
        <span className="report-actions-spacer" />
        <button type="button" className="secondary-button" onClick={onClose}>Cancel</button>
        <button type="button" className="secondary-button" onClick={() => void copyLink()} disabled={!ready}>Copy issue link</button>
        <button type="submit" className="scan-button" disabled={!ready}>Open GitHub issue</button>
      </footer>
    </form>
  </dialog>
}
