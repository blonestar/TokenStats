export const SETTINGS_SECTIONS = ['harnesses', 'refresh', 'updates', 'data', 'changelog', 'support', 'about'] as const
export type SettingsSectionId = typeof SETTINGS_SECTIONS[number]
type PreferenceStorage = Pick<Storage, 'getItem' | 'setItem'>

const STORAGE_KEY = 'tokenstats.settings-section'
const DEFAULT_SECTION: SettingsSectionId = 'harnesses'

const isSection = (value: unknown): value is SettingsSectionId => typeof value === 'string' && SETTINGS_SECTIONS.includes(value as SettingsSectionId)

export function loadSettingsSection(storage: PreferenceStorage = window.localStorage): SettingsSectionId {
  try {
    const stored = storage.getItem(STORAGE_KEY)
    return isSection(stored) ? stored : DEFAULT_SECTION
  } catch {
    return DEFAULT_SECTION
  }
}

export function saveSettingsSection(section: SettingsSectionId, storage: PreferenceStorage = window.localStorage): void {
  try {
    storage.setItem(STORAGE_KEY, section)
  } catch {
    // Storage can be unavailable; the section choice is only a convenience.
  }
}
