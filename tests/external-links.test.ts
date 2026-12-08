import { describe, expect, it } from 'vitest'
import { isAllowedExternalUrl, isAllowedIssueUrl } from '../src/main/external-links'

const issue = 'https://github.com/blonestar/TokenStats/issues/new'

describe('external link allowlist', () => {
  it('allows the project repository and its pages', () => {
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats')).toBe(true)
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats/releases')).toBe(true)
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats/releases/tag/v0.1.14')).toBe(true)
  })

  it('rejects other hosts, paths, protocols, and malformed values', () => {
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStatsEvil')).toBe(false)
    expect(isAllowedExternalUrl('https://github.com/someone/else')).toBe(false)
    expect(isAllowedExternalUrl('https://github.com.evil.test/blonestar/TokenStats')).toBe(false)
    expect(isAllowedExternalUrl('https://user:secret@github.com/blonestar/TokenStats')).toBe(false)
    expect(isAllowedExternalUrl('http://github.com/blonestar/TokenStats')).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('not a url')).toBe(false)
  })

  it('rejects query strings on project pages other than the issue form', () => {
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats/releases?redirect=https://evil.test')).toBe(false)
  })

  it('allows the prefilled issue form with only title, body, and labels', () => {
    expect(isAllowedIssueUrl(`${issue}?title=Problem&labels=bug&body=Details`)).toBe(true)
    expect(isAllowedExternalUrl(`${issue}?title=Problem&body=Details`)).toBe(true)
    expect(isAllowedExternalUrl(issue)).toBe(true)
  })

  it('rejects other issue form parameters, duplicates, fragments, other repositories, and oversized URLs', () => {
    expect(isAllowedExternalUrl(`${issue}?title=Problem&assignees=someone`)).toBe(false)
    expect(isAllowedExternalUrl(`${issue}?title=Problem&template=bug.yml`)).toBe(false)
    expect(isAllowedExternalUrl(`${issue}?title=One&title=Two`)).toBe(false)
    expect(isAllowedExternalUrl(`${issue}?title=Problem#body`)).toBe(false)
    expect(isAllowedExternalUrl('https://github.com/someone/else/issues/new?title=Problem')).toBe(false)
    expect(isAllowedExternalUrl(`${issue}/extra?title=Problem`)).toBe(false)
    expect(isAllowedExternalUrl(`${issue}?body=${'a'.repeat(8000)}`)).toBe(false)
  })
})
