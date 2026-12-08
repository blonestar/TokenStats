import { parentPort, workerData } from 'node:worker_threads'
import { TokenDatabase } from './database'
import { summarizeError } from './error-log'
import { scanAllSources } from './scan'

const { databaseFile } = workerData as { databaseFile: string }
// A failure is sent as a summary (type, code, frames): a thrown error's message can contain file paths.
try {
  const database = new TokenDatabase(databaseFile)
  try {
    parentPort?.postMessage({ result: scanAllSources(database) })
  } finally {
    database.close()
  }
} catch (error) {
  parentPort?.postMessage({ failure: summarizeError(error) })
}
