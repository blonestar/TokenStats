import { describe, expect, it } from 'vitest'
import { anonymizePath, redactUserText } from '../src/main/diagnostics/anonymize'

const linux = { platform: 'linux' as const, home: '/home/alice' }
const mac = { platform: 'darwin' as const, home: '/Users/alice' }
const windows = { platform: 'win32' as const, home: 'C:\\Users\\Alice' }

describe('path anonymizer', () => {
  it('replaces the Linux and macOS home folder with ~', () => {
    expect(anonymizePath('/home/alice/.codex/sessions', linux)).toBe('~/.codex/sessions')
    expect(anonymizePath('/home/alice/', linux)).toBe('~')
    expect(anonymizePath('/Users/alice/Library/Application Support/Claude', mac)).toBe('~/Library/Application Support/Claude')
  })

  it('does not treat a sibling folder with the same prefix as the home folder', () => {
    expect(anonymizePath('/home/alicex/data', linux)).toBe('/home/<user>/data')
  })

  it('redacts user names outside the home folder and other users under /home or /Users', () => {
    expect(anonymizePath('/mnt/backup/alice/claude', linux)).toBe('/mnt/backup/<user>/claude')
    expect(anonymizePath('/srv/alice-work/projects', linux)).toBe('/srv/<user>-work/projects')
    expect(anonymizePath('/Users/bob/.claude', mac)).toBe('/Users/<user>/.claude')
    expect(anonymizePath('/var/lib/tokenstats', linux)).toBe('/var/lib/tokenstats')
  })

  it('handles Windows drive letters, backslashes, forward slashes, and case differences', () => {
    expect(anonymizePath('C:\\Users\\Alice\\.claude\\projects', windows)).toBe('%USERPROFILE%\\.claude\\projects')
    expect(anonymizePath('c:\\users\\alice\\.codex\\sessions\\', windows)).toBe('%USERPROFILE%\\.codex\\sessions')
    expect(anonymizePath('C:/Users/Alice/.copilot/session-state', windows)).toBe('%USERPROFILE%\\.copilot\\session-state')
    expect(anonymizePath('D:\\Users\\Alice\\data', windows)).toBe('D:\\Users\\<user>\\data')
    expect(anonymizePath('\\\\server\\share\\alice\\logs', windows)).toBe('\\\\server\\share\\<user>\\logs')
  })

  it('prefers the longest known override folder and names the variable instead of its value', () => {
    const context = { ...windows, anchors: { APPDATA: 'C:\\Users\\Alice\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\Alice\\AppData\\Local', CLAUDE_CONFIG_DIR: undefined } }
    expect(anonymizePath('C:\\Users\\Alice\\AppData\\Roaming\\Claude', context)).toBe('%APPDATA%\\Claude')
    expect(anonymizePath('C:\\Users\\Alice\\AppData\\Local\\AnthropicClaude', context)).toBe('%LOCALAPPDATA%\\AnthropicClaude')
    const override = { ...linux, anchors: { CLAUDE_CONFIG_DIR: '/srv/acme-secret-client/claude' } }
    expect(anonymizePath('/srv/acme-secret-client/claude/projects', override)).toBe('$CLAUDE_CONFIG_DIR/projects')
  })

  it('ignores relative override values and filesystem roots', () => {
    expect(anonymizePath('/home/alice/.claude', { ...linux, anchors: { CLAUDE_CONFIG_DIR: 'relative/dir', XDG_CONFIG_HOME: '/' } })).toBe('~/.claude')
    expect(anonymizePath('C:\\data\\claude', { ...windows, anchors: { APPDATA: 'C:\\' } })).toBe('C:\\data\\claude')
  })

  it('redacts the home folder and the user name from free text', () => {
    expect(redactUserText('Could not read /home/alice/.claude for alice', linux)).toBe('Could not read ~/.claude for <user>')
    expect(redactUserText('Failed at C:\\Users\\Alice\\x', windows)).toBe('Failed at %USERPROFILE%\\x')
    expect(redactUserText('Skipped malformed or invalid Codex usage record.', linux)).toBe('Skipped malformed or invalid Codex usage record.')
  })

  it('keeps replacement tokens intact for user names that collide with them', () => {
    expect(anonymizePath('C:\\Users\\user\\AppData', { platform: 'win32', home: 'C:\\Users\\user' })).toBe('%USERPROFILE%\\AppData')
    expect(redactUserText('C:\\Users\\profile\\x', { platform: 'win32', home: 'C:\\Users\\profile' })).toBe('%USERPROFILE%\\x')
  })
})
