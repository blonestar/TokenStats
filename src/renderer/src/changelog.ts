export const CHANGE_TYPES = ['New', 'Improved', 'Fixed', 'Pricing', 'Platform'] as const
export type ChangeType = typeof CHANGE_TYPES[number]
export type ChangelogEntry = { type: ChangeType; text: string }
export type ChangelogRelease = { version: string; date: string; entries: ChangelogEntry[] }

const isChangeType = (value: string): value is ChangeType => CHANGE_TYPES.includes(value as ChangeType)

export function parseChangelog(markdown: string): ChangelogRelease[] {
  const releases: ChangelogRelease[] = []
  let type: ChangeType | null = null
  for (const [index, rawLine] of markdown.split('\n').entries()) {
    const line = rawLine.trimEnd()
    const release = /^## \[(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\] - (\d{4}-\d{2}-\d{2})$/.exec(line)
    if (release) {
      releases.push({ version: release[1], date: release[2], entries: [] })
      type = null
      continue
    }
    if (line.startsWith('## ')) throw new Error(`Line ${index + 1}: release headings must look like "## [1.2.3] - YYYY-MM-DD"`)
    const heading = /^### (.+)$/.exec(line)
    if (heading) {
      if (!isChangeType(heading[1])) throw new Error(`Line ${index + 1}: unknown change type "${heading[1]}"; use ${CHANGE_TYPES.join(', ')}`)
      type = heading[1]
      continue
    }
    if (line.startsWith('- ') && releases.length > 0) {
      if (!type) throw new Error(`Line ${index + 1}: entry is not under a change type heading`)
      releases[releases.length - 1].entries.push({ type, text: line.slice(2).replaceAll('`', '') })
    }
  }
  return releases
}
