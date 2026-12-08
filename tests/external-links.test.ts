import { describe, expect, it } from 'vitest'
import { isAllowedExternalUrl } from '../src/main/external-links'

describe('external link allowlist', () => {
  it('allows the project repository and its pages', () => {
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats')).toBe(true)
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStats/releases')).toBe(true)
  })

  it('rejects other hosts, paths, protocols, and malformed values', () => {
    expect(isAllowedExternalUrl('https://github.com/blonestar/TokenStatsEvil')).toBe(false)
    expect(isAllowedExternalUrl('https://github.com/someone/else')).toBe(false)
    expect(isAllowedExternalUrl('https://github.com.evil.test/blonestar/TokenStats')).toBe(false)
    expect(isAllowedExternalUrl('http://github.com/blonestar/TokenStats')).toBe(false)
    expect(isAllowedExternalUrl('file:///etc/passwd')).toBe(false)
    expect(isAllowedExternalUrl('not a url')).toBe(false)
  })
})
