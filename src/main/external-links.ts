import { PROJECT_URL } from '../shared/contracts'

const project = new URL(PROJECT_URL)

export function isAllowedExternalUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.host === project.host && (url.pathname === project.pathname || url.pathname.startsWith(`${project.pathname}/`))
  } catch {
    return false
  }
}
