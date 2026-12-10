import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DEFAULT_SOURCE_SETTINGS, type SourceSettings } from '../shared/contracts'

export const SOURCE_SETTINGS_FILE_NAME = 'source-settings.json'
const MAX_SOURCE_IDS = 64
const MAX_SOURCE_ID_LENGTH = 128

function parseSourceIds(value: unknown, knownSourceIds: readonly string[] | undefined): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_SOURCE_IDS) return null
  if (!value.every((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= MAX_SOURCE_ID_LENGTH)) return null
  const unique = [...new Set(value)]
  return knownSourceIds ? unique.filter((id) => knownSourceIds.includes(id)) : unique
}

/** Parses untrusted source visibility/inclusion settings; unknown source IDs are dropped when `knownSourceIds` is given. */
export function parseSourceSettings(value: unknown, knownSourceIds?: readonly string[]): SourceSettings | null {
  if (!value || typeof value !== 'object') return null
  const settings = value as Partial<Record<keyof SourceSettings, unknown>>
  const hiddenSourceIds = parseSourceIds(settings.hiddenSourceIds, knownSourceIds)
  const excludedSourceIds = parseSourceIds(settings.excludedSourceIds, knownSourceIds)
  if (!hiddenSourceIds || !excludedSourceIds) return null
  return { hiddenSourceIds, excludedSourceIds }
}

function readSettingsFile(userDataPath: string): unknown {
  try {
    return JSON.parse(readFileSync(join(userDataPath, SOURCE_SETTINGS_FILE_NAME), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Loads the saved settings. A source in `offByDefault` that the saved file has not seen yet (no file, or a file
 * written before the source existed) starts hidden and excluded; once saved, the user's choice is kept.
 */
export function loadSourceSettings(userDataPath: string, knownSourceIds?: readonly string[], offByDefault: readonly string[] = []): SourceSettings {
  const file = readSettingsFile(userDataPath)
  const settings = parseSourceSettings(file, knownSourceIds) ?? DEFAULT_SOURCE_SETTINGS
  const seen = settings === DEFAULT_SOURCE_SETTINGS ? [] : parseSourceIds((file as { seenSourceIds?: unknown }).seenSourceIds, undefined) ?? []
  const unseen = offByDefault.filter((id) => !seen.includes(id))
  if (!unseen.length) return settings
  return {
    hiddenSourceIds: [...new Set([...settings.hiddenSourceIds, ...unseen])],
    excludedSourceIds: [...new Set([...settings.excludedSourceIds, ...unseen])]
  }
}

/** Saves the settings; `seenSourceIds` records which sources the user has had a choice about. */
export function saveSourceSettings(userDataPath: string, settings: SourceSettings, seenSourceIds: readonly string[] = []): void {
  mkdirSync(userDataPath, { recursive: true })
  const path = join(userDataPath, SOURCE_SETTINGS_FILE_NAME)
  const temporaryPath = `${path}.tmp`
  writeFileSync(temporaryPath, `${JSON.stringify({ ...settings, seenSourceIds }, null, 2)}\n`, 'utf8')
  renameSync(temporaryPath, path)
}

