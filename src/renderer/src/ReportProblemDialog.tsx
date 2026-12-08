import React, { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { DiagnosticsReport } from '../../shared/contracts'
import { buildIssueLink, formatProblemReport } from '../../shared/problem-report'

export const PRIVACY_NOTICE = 'This report contains only diagnostic metadata (app version, OS, source status, file counts, anonymized paths, error codes). It never includes your prompts, responses, file contents, or project names. Review everything below before sending.'

function linkBody(url: string): string {
  return new URL(url).searchParams.get('body') ?? ''
}

export function ReportProblemDialog({ open, onClose }: { open: boolean; onClose: () => void }): React.JSX.Element {
  const dialog = useRef<HTMLDialogElement>(null)
  const summaryId = useId()
  const detailsId = useId()
  const [summary, setSummary] = useState('')
  const [details, setDetails] = useState('')
  const [diagnostics, setDiagnostics] = useState<DiagnosticsReport | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [status, setStatus] = useState<string | null>(null)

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
    window.tokenStats.getDiagnostics().then((report) => { if (current) setDiagnostics(report) }, () => { if (current) setLoadError(true) })
    return () => { current = false }
  }, [open])

  const problem = useMemo(() => ({ summary, details }), [summary, details])
  const fullReport = useMemo(() => diagnostics ? formatProblemReport(problem, diagnostics) : '', [problem, diagnostics])
  const link = useMemo(() => diagnostics ? buildIssueLink(problem, diagnostics) : null, [problem, diagnostics])
  const ready = Boolean(link) && summary.trim().length > 0

  const copyText = (text: string): Promise<boolean> => window.tokenStats.copyToClipboard(text).catch(() => false)
  const copyFullReport = (): Promise<boolean> => copyText(fullReport)
  const openIssue = async (): Promise<void> => {
    if (!link || !ready) return
    if (link.mode === 'summary') {
      const copied = await copyFullReport()
      setStatus(copied ? 'GitHub opened with a summary. The full report is on your clipboard; paste it into the issue.' : 'GitHub opened with a summary. Use "Save report as file" and attach the file to the issue.')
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
  const copy = async (): Promise<void> => setStatus(await copyFullReport() ? 'Full report copied to the clipboard.' : 'The report could not be copied.')
  const save = async (): Promise<void> => {
    const result = await window.tokenStats.saveProblemReport(fullReport).catch(() => ({ ok: false, cancelled: false }))
    if (!result.cancelled) setStatus(result.ok ? 'Report saved.' : 'The report could not be saved.')
  }

  return <dialog ref={dialog} className="report-dialog" aria-labelledby={`${summaryId}-title`} onClose={onClose} onCancel={onClose}>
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
      {status && <p className="report-status" role="status">{status}</p>}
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
