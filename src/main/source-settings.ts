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

export function loadSourceSettings(userDataPath: string, knownSourceIds?: readonly string[]): SourceSettings {
  try {
    return parseSourceSettings(JSON.parse(readFileSync(join(userDataPath, SOURCE_SETTINGS_FILE_NAME), 'utf8')), knownSourceIds) ?? DEFAULT_SOURCE_SETTINGS
  } catch {
    return DEFAULT_SOURCE_SETTINGS
  }
}

export function saveSourceSettings(userDataPath: string, settings: SourceSettings): void {
  mkdirSync(userDataPath, { recursive: true })
  const path = join(userDataPath, SOURCE_SETTINGS_FILE_NAME)
  const temporaryPath = `${path}.tmp`
  writeFileSync(temporaryPath, `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  renameSync(temporaryPath, path)
}

