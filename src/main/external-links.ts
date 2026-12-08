import { PROJECT_URL } from '../shared/contracts'
import { ISSUE_URL_PARAMETERS, ISSUE_URL_PATH, MAX_ISSUE_URL_LENGTH } from '../shared/problem-report'

const project = new URL(PROJECT_URL)
const issuePath = `${project.pathname}${ISSUE_URL_PATH}`
const issueParameters: ReadonlySet<string> = new Set(ISSUE_URL_PARAMETERS)

function isProjectOrigin(url: URL): boolean {
  return url.protocol === 'https:' && url.host === project.host && url.username === '' && url.password === ''
}

/** The prefilled "Report a problem" issue form: only title, body, and labels, within the URL length limit. */
export function isAllowedIssueUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (!isProjectOrigin(url) || url.pathname !== issuePath || url.hash !== '' || value.length > MAX_ISSUE_URL_LENGTH) return false
    const keys = [...url.searchParams.keys()]
    return keys.every((key) => issueParameters.has(key)) && new Set(keys).size === keys.length
  } catch {
    return false
  }
}

export function isAllowedExternalUrl(value: string): boolean {
  try {
    const url = new URL(value)
    if (!isProjectOrigin(url)) return false
    if (url.pathname === issuePath) return isAllowedIssueUrl(value)
    return url.search === '' && (url.pathname === project.pathname || url.pathname.startsWith(`${project.pathname}/`))
  } catch {
    return false
  }
}
