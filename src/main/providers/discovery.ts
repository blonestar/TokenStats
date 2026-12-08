import nodePath from 'node:path'

export type PathApi = Pick<typeof nodePath, 'isAbsolute' | 'join'>

export function sourceRoot(override: string | undefined, fallback: string, path: PathApi = nodePath): string {
  return override && path.isAbsolute(override) ? override : fallback
}
