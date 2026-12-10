import type Database from 'better-sqlite3'
import type { SourceStatus, TokenUsage, Warning } from '../../shared/contracts'

export type UsageEvent = TokenUsage & {
  cacheWriteOneHourInputTokens?: number | null
  eventId: string
  sourceId: string
  sessionId: string
  occurredAt: string
  relativeFile: string
  byteOffset: number
  parserVersion: string
  model: string
  included?: boolean
  // Usage a harness reports only in session totals, not as a per-request record (for example Claude Code compaction calls).
  supplemental?: boolean
  // Count of server-side web search requests; stored for reference and not priced.
  webSearchRequests?: number | null
}

export type SourceDefinition = {
  sourceId: string
  providerId: string
  label: string
  /** Hidden and excluded until the user turns it on in Settings (experimental harnesses). */
  offByDefault?: boolean
  kind: string
}

export type ProviderScanResult = {
  files: number
  events: number
  warnings: Warning[]
  status?: SourceStatus
}

export type DiscoveryContext = {
  home: string
  env: NodeJS.ProcessEnv
  /** Defaults to `process.platform`; tests pass another OS to check its path shape. */
  platform?: NodeJS.Platform
}

export type ProviderSource = SourceDefinition & {
  parserVersion: string
  root: string
  scan: (store: IngestionStore, root: string) => ProviderScanResult
  // Counts the files a scan would read, for problem reports.
  countFiles: (root: string) => number
  relatedFiles?: Array<{ label: string; path: string }>
  // Per-folder counts for problem reports when one source reads several roots.
  locations?: (root: string) => ProviderLocation[]
  // Provider-specific facts for problem reports; labels and values must hold no content, paths, or IDs.
  details?: (root: string) => Array<{ label: string; value: string | number }>
}

/** Counts only; `sessionFolders` and `transcriptFolders` are null where the layout has no session folders. */
export type ProviderLocation = { label: string; path: string; transcripts: number; unreadable: number; sessionFolders: number | null; transcriptFolders: number | null }

export type ProviderMigration = {
  id: string
  version: number
  // When this returns true, the database creates and verifies a backup before running the migration.
  requiresBackup?: (database: Database.Database) => boolean
  migrate: (database: Database.Database) => void
}

// Usage and time of an event written by an earlier parser version, used to carry timestamps over during a rebuild.
export type LegacyUsage = Pick<UsageEvent, 'inputTokens' | 'outputTokens' | 'cachedInputTokens' | 'cacheWriteInputTokens' | 'reasoningOutputTokens' | 'totalTokens' | 'occurredAt'>

export interface IngestionStore {
  providerMigrationPending(id: string, version: number): boolean
  transaction<T>(work: () => T): T
  legacyEvents(sourceId: string, sessionId: string, parserVersion: string): LegacyUsage[]
  deleteLegacyEvents(sourceId: string, sessionId: string, parserVersion: string): number
  getCursor(sourceId: string, relativeFile: string): number
  getFileSignature(sourceId: string, relativeFile: string): string | null
  setFileSignature(sourceId: string, relativeFile: string, signature: string): void
  resetFileTracking(sourceId: string, relativeFile: string): void
  findEvents(sourceId: string, eventIds: readonly string[]): UsageEvent[]
  deleteEvents(sourceId: string, eventIds: readonly string[]): number
  sessionEvents(sourceId: string, sessionId: string): UsageEvent[]
  writeFile(sourceId: string, relativeFile: string, cursor: number, events: UsageEvent[], updateExisting?: boolean): number
  reconcileSnapshot(sourceId: string, relativeFile: string, cursor: number, events: UsageEvent[]): number
  activateFile(sourceId: string, relativeFile: string): number
  deactivatePreferredFile(sourceId: string, relativeFile: string): number
  reconcilePreferredFile(sourceId: string, relativeFile: string): { removedFallback: number; activeEvents: number; completeEvents: number }
}
