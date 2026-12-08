import { writeFileSync } from 'node:fs'
import type { ResetDatabaseResult } from '../shared/contracts'
import { backupPaths, tryRemove, verifyDatabaseBackup } from './database-backup'
import type { TokenDatabase } from './database'

export { backupPaths } from './database-backup'

export async function backupAndClearDatabase(database: TokenDatabase, options: { userData: string; appVersion: string; now?: Date }): Promise<ResetDatabaseResult> {
  let backupFile: string | undefined
  let metadataFile: string | undefined
  let backupVerified = false
  try {
    const counts = database.getDataCounts()
    const paths = backupPaths(options.userData, options.now)
    backupFile = paths.database
    metadataFile = paths.metadata
    await database.backup(backupFile)
    if (!verifyDatabaseBackup(backupFile, counts)) {
      tryRemove(backupFile)
      return { ok: false, error: 'The database backup could not be verified. Existing data was kept.' }
    }
    backupVerified = true
    writeFileSync(metadataFile, `${JSON.stringify({ format: 'tokenstats-database-backup', formatVersion: 1, createdAt: (options.now ?? new Date()).toISOString(), appVersion: options.appVersion, schemaVersion: database.schemaVersion(), dataCounts: counts }, null, 2)}\n`, { encoding: 'utf8', flag: 'wx' })
    database.clearImportedData()
    return { ok: true, backupName: paths.name, eventsBackedUp: counts.events }
  } catch {
    if (!backupVerified) {
      tryRemove(backupFile)
      tryRemove(metadataFile)
    }
    return { ok: false, error: 'The database could not be reset. Existing data was kept.' }
  }
}
