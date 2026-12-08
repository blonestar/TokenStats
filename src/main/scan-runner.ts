/// <reference types="electron-vite/node" />
import type { ScanResult } from '../shared/contracts'
import type { ErrorSummary } from '../shared/contracts'
import { errorFromSummary } from './error-log'
import createScanWorker from './scan-worker?nodeWorker'

// Scanning reads every source file synchronously; a worker keeps the main process free to answer dashboard IPC meanwhile.
export function scanInWorker(databaseFile: string): Promise<ScanResult> {
  return new Promise((resolve, reject) => {
    let settled = false
    const worker = createScanWorker({ workerData: { databaseFile } })
    worker.once('message', (message: { result: ScanResult } | { failure: ErrorSummary }) => { settled = true; if ('result' in message) resolve(message.result); else reject(errorFromSummary(message.failure)) })
    worker.once('error', (error) => { settled = true; reject(error) })
    worker.once('exit', (code) => { if (!settled) reject(errorFromSummary({ name: 'ScanWorkerExit', code: `WORKER_EXIT_${code}`, syscall: null, exitCode: code, frames: [] })) })
  })
}
