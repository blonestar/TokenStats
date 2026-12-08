export type PathContext = {
  platform: NodeJS.Platform
  home: string
  // Environment variables whose values are replaced by their name, e.g. `$CLAUDE_CONFIG_DIR` or `%APPDATA%`.
  anchors?: Record<string, string | undefined>
}

const USER_TOKEN = '<user>'
const USER_PARENT_SEGMENTS = new Set(['home', 'users'])

const isWindows = (context: PathContext): boolean => context.platform === 'win32'

function normalize(path: string, windows: boolean): string {
  const separated = windows ? path.replaceAll('/', '\\') : path
  const separator = windows ? '\\' : '/'
  let end = separated.length
  while (end > 1 && separated[end - 1] === separator && !(windows && /^[A-Za-z]:\\$/.test(separated.slice(0, end)))) end -= 1
  return separated.slice(0, end)
}

function isAbsolutePath(path: string, windows: boolean): boolean {
  // A leading backslash covers UNC paths and paths rooted on the current drive.
  return windows ? /^[A-Za-z]:\\/.test(path) || path.startsWith('\\') : path.startsWith('/')
}

function isFilesystemRoot(path: string, windows: boolean): boolean {
  return windows ? /^[A-Za-z]:\\?$/.test(path) || path === '\\' || /^\\\\[^\\]*\\?[^\\]*$/.test(path) : path === '/'
}

function userName(home: string, windows: boolean): string {
  const segments = normalize(home, windows).split(windows ? '\\' : '/').filter(Boolean)
  return segments.at(-1) ?? ''
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Removes the home folder, known override folders, and the OS user name from text such as a warning message. */
export function redactUserText(text: string, context: PathContext): string {
  const windows = isWindows(context)
  const name = userName(context.home, windows)
  const home = normalize(context.home, windows)
  const placeholder = '\u0000'
  let output = home.length > 1 ? text.replace(new RegExp(escapeRegExp(home), windows ? 'gi' : 'g'), placeholder) : text
  if (name.length >= 3) output = output.replace(new RegExp(escapeRegExp(name), 'gi'), USER_TOKEN)
  return output.replaceAll(placeholder, windows ? '%USERPROFILE%' : '~')
}

/**
 * Converts an absolute path into a shareable form: known override variables and the home folder become
 * `$NAME`/`%NAME%` and `~`/`%USERPROFILE%`, and every remaining occurrence of the OS user name becomes `<user>`.
 */
export function anonymizePath(path: string, context: PathContext): string {
  const windows = isWindows(context)
  const separator = windows ? '\\' : '/'
  const compare = (value: string): string => windows ? value.toLowerCase() : value
  const target = normalize(path, windows)
  const anchors = Object.entries(context.anchors ?? {})
    .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && isAbsolutePath(normalize(entry[1], windows), windows))
    .map(([name, value]) => ({ token: windows ? `%${name}%` : `$${name}`, value: normalize(value, windows) }))
  anchors.push({ token: windows ? '%USERPROFILE%' : '~', value: normalize(context.home, windows) })
  anchors.sort((left, right) => right.value.length - left.value.length)

  let output = target
  for (const anchor of anchors) {
    if (isFilesystemRoot(anchor.value, windows)) continue
    const prefix = compare(anchor.value)
    const candidate = compare(target)
    if (candidate === prefix || candidate.startsWith(`${prefix}${separator}`)) {
      output = `${anchor.token}${target.slice(anchor.value.length)}`
      break
    }
  }

  const name = userName(context.home, windows)
  const segments = output.split(separator)
  const redacted = segments.map((segment, index) => {
    if (segment.startsWith('$') || /^%[A-Z_]+%$/.test(segment) || segment === '~') return segment
    if (index > 0 && USER_PARENT_SEGMENTS.has(segments[index - 1].toLowerCase()) && segment.length > 0) return USER_TOKEN
    if (name.length > 0 && compare(segment) === compare(name)) return USER_TOKEN
    return name.length >= 3 ? segment.replace(new RegExp(escapeRegExp(name), 'gi'), USER_TOKEN) : segment
  })
  return redacted.join(separator)
}
