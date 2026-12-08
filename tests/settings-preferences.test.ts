import { describe, expect, it } from 'vitest'
import { loadSettingsSection, saveSettingsSection } from '../src/renderer/src/settings/settings-preferences'

function createStorage(): Pick<Storage, 'getItem' | 'setItem'> {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, value) }
  }
}

describe('settings section preference', () => {
  it('restores the last selected settings section', () => {
    const storage = createStorage()

    saveSettingsSection('updates', storage)

    expect(loadSettingsSection(storage)).toBe('updates')
  })

  it('falls back to the harnesses section for missing or unknown values', () => {
    const storage = createStorage()
    expect(loadSettingsSection(storage)).toBe('harnesses')

    storage.setItem('tokenstats.settings-section', 'billing')
    expect(loadSettingsSection(storage)).toBe('harnesses')
  })

  it('falls back to the harnesses section when storage is unavailable', () => {
    const storage = { getItem: () => { throw new Error('denied') }, setItem: () => { throw new Error('denied') } }

    expect(() => saveSettingsSection('about', storage)).not.toThrow()
    expect(loadSettingsSection(storage)).toBe('harnesses')
  })
})
