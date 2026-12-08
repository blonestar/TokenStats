import Database from 'better-sqlite3'
import { existsSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

export type DatabaseDataCounts = {
  events: number
  cursors: number
  fileSignatures: number
  scanRuns: number
  sources: number
}

export type BackupPaths = { database: string; metadata: string; name: string }

export const dataTables = ['usage_events', 'source_cursors', 'source_file_signatures', 'scan_runs', 'sources'] as const

export function dataCounts(database: Database.Database): DatabaseDataCounts {
  const count = (table: (typeof dataTables)[number]): number => Number(database.prepare(`SELECT count(*) FROM ${table}`).pluck().get())
  return { events: count('usage_events'), cursors: count('source_cursors'), fileSignatures: count('source_file_signatures'), scanRuns: count('scan_runs'), sources: count('sources') }
}

export function verifyDatabaseBackup(file: string, expected: DatabaseDataCounts): boolean {
  let backup: Database.Database | undefined
  try {
    backup = new Database(file, { readonly: true, fileMustExist: true })
    if (backup.pragma('integrity_check', { simple: true }) !== 'ok') return false
    return JSON.stringify(dataCounts(backup)) === JSON.stringify(expected)
  } catch {
    return false
  } finally {
    backup?.close()
  }
}

export function tryRemove(file: string | undefined): void {
  if (!file) return
  try { unlinkSync(file) } catch { /* best-effort cleanup of a failed backup */ }
}

export function backupPaths(userData: string, now = new Date(), kind = 'reset'): BackupPaths {
  const directory = join(userData, 'backups')
  mkdirSync(directory, { recursive: true })
  const timestamp = now.toISOString().replaceAll(':', '-').replaceAll('.', '-')
  const prefix = `tokenstats-${kind}-${timestamp}`
  let suffix = 0
  while (true) {
    const name = `${prefix}${suffix === 0 ? '' : `-${suffix}`}.sqlite`
    const database = join(directory, name)
    const metadata = `${database}.json`
    if (!existsSync(database) && !existsSync(metadata)) return { database, metadata, name }
    suffix += 1
  }
}

// Synchronous so it can run inside the database constructor, before a destructive provider migration.
export function createMigrationBackup(database: Database.Database, migration: { id: string; version: number }, now = new Date()): string {
  if (database.memory || database.name === '' || database.name === ':memory:') throw new Error('An in-memory database cannot be backed up before a migration.')
  const counts = dataCounts(database)
  const paths = backupPaths(dirname(database.name), now, `migration-${migration.id}-${migration.version}`)
  try {
    database.prepare('VACUUM INTO ?').run(paths.database)
    if (!verifyDatabaseBackup(paths.database, counts)) throw new Error('The migration backup could not be verified.')
    const schemaVersion = Number(database.prepare('SELECT max(version) FROM schema_migrations').pluck().get() ?? 0)
    writeFileSync(paths.metadata, `${JSON.stringify({ format: 'tokenstats-database-backup', formatVersion: 1, createdAt: now.toISOString(), reason: 'provider-migration', migration: `${migration.id}@${migration.version}`, schemaVersion, dataCounts: counts }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    return paths.name
  } catch (error) {
    tryRemove(paths.database)
    tryRemove(paths.metadata)
    throw error
  }
}
