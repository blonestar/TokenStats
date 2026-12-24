# Changelog

User-facing changes in each TokenStats release. Entries are grouped under
`New`, `Improved`, `Fixed`, `Pricing`, and `Platform`. The newest version must
match `package.json`; the test suite and release workflow enforce this.

## [0.1.24] - 2026-12-17

### New
- The model breakdown ("Where tokens went") can be sorted by tokens or by estimated cost. Models without a price come last when sorting by cost. The choice is remembered across restarts.

### Pricing
- Added Claude Opus 5.6 and Sonnet 5.6 prices for Claude Code, Claude Desktop, and GitHub Copilot, plus Gemini Helium and Kimi K3.1 Pro prices for Copilot.

## [0.1.23] - 2026-12-14

### Pricing
- Added GPT-6.3 Astra prices for Codex and Copilot, the same as GPT-6.2 Astra. Other OpenAI and Copilot prices were rechecked and are unchanged.

## [0.1.22] - 2026-12-09

### New
- Antigravity CLI (`agy`), the successor of Gemini CLI, is a new experimental harness, labeled "Antigravity CLI (experimental)". Its format was checked against one real conversation and one model so far. TokenStats reads the token usage of each model request from the conversation databases in `~/.gemini/antigravity-cli/conversations`: input with cache reads, output, and thinking tokens, per model. It never reads the conversation itself. Antigravity has no price list in TokenStats yet, so its cost shows as unknown. The Antigravity desktop editor is not read yet. Because it is experimental, the harness is off by default: turn on "Show on dashboard" and "Include in statistics" in Settings → Harnesses. Its usage is still imported in the background, so turning it on shows its full history.
- A problem report now includes Antigravity facts: the `agy` version, how many conversations and requests were read or skipped and why, which usage fields appear, models, and token totals in the files. It contains no conversation content or IDs.

### Improved
- A problem report now helps find out why Codex, Claude Code, or GitHub Copilot usage looks wrong or is missing. For each harness it lists the tool versions in your files, how many files and usage records were read or skipped and why, new or missing token fields, models, and the token totals found in the files. Next to these it shows what TokenStats has stored: token totals, events per parser version and per model, and how many files have been imported. It contains no content, file names, or session IDs.

### Fixed
- Only one TokenStats can run at a time. Starting it again, from the launcher or another copy of the AppImage, opens the window of the running TokenStats instead of a second app with its own tray icon and scans. Installing an update still restarts into the new version.
- Starting a second copy of the AppImage, such as a fresh download, no longer points your desktop launcher at that copy. The launcher changes only when the updater renames the AppImage or when the AppImage it starts no longer exists.
- The changelog in Settings no longer links each version to a GitHub release page, which did not exist for versions that were never published. One link at the end of the changelog now opens the list of published releases.

## [0.1.21] - 2026-12-09

### Improved
- The dashboard appears as soon as the window opens. Until the first numbers are available it shows the dashboard layout with placeholders instead of an empty window.
- During a startup or manual refresh, the dashboard fills in while the harnesses are being read, instead of only after every harness is done. A first scan no longer shows an empty dashboard for the whole import, and after a few days away today's usage appears as it is imported.
- The dashboard opens faster. The local database now indexes usage by time, so the dashboard and the tray summary read only the selected period instead of all stored usage. On the reference machine, with 147,000 stored events, the Today view loads in 2 ms instead of 128 ms.

## [0.1.20] - 2026-12-08

### Fixed
- Claude Code usage now includes context-compaction requests and background calls that Claude Code counts in its session totals but never writes to the transcript. On the reference machine this added about 35 million tokens, mostly Opus cache reads. The model breakdown shows this part as "not in transcript (compaction/background)".
- Claude Code thinking tokens are counted as reasoning output. They are part of the output and are not charged twice.
- A Claude Code response written on several lines is counted with its largest token counts and the time of its first line.
- A Claude Code message that appears in two session files is counted once.
- Claude Code rows imported by versions before 0.1.6 now store input including cache reads and writes, so the cache hit rate no longer exceeds 100%. TokenStats saves a verified backup of the local database first.


## [0.1.19] - 2026-12-08

### New
- Claude usage now includes the Cowork and local chat sessions of the Claude Desktop app, stored in its data folder (`~/.config/Claude` on Linux, `~/Library/Application Support/Claude` on macOS, `%APPDATA%\Claude` on Windows), its `Claude-3p` profile, or `CLAUDE_USER_DATA_DIR`. Claude Desktop Code-tab sessions were already counted through `~/.claude/projects`.
- A session stored both in `~/.claude/projects` and in the Claude Desktop data folder is counted once.
- The problem report lists each Claude folder TokenStats reads: the Claude Code projects folder and the Claude Desktop Cowork and local chat folders, with the number of session folders, transcripts, and unreadable entries in each.

### Fixed
- One unreadable folder or file under `~/.claude/projects`, for example one created by `sudo claude`, no longer stops the whole Claude import: readable sessions are imported and the source card shows a permission warning.
- A failed source scan or background refresh now shows its error code, such as `EACCES` or `SQLITE_CANTOPEN`, on the source card and in the refresh message. Paths and content are never shown.

### Improved
- The Claude source is labeled "Claude Code & Desktop", and the Harnesses settings explain which Claude sessions are counted. Ordinary claude.ai chats keep no local usage records and are not counted.

## [0.1.18] - 2026-12-08

### New
- Report a problem from Settings, or from the dashboard when no usage was found. Describe what went wrong, review the full diagnostics report, and open a prefilled GitHub issue in your browser.
- The report lists the app, Electron, and OS versions, the Linux session type (Wayland or X11), whether GPU acceleration is active, each source's status, parser version, anonymized folder, file and event counts, recent scan results, and known Claude Desktop folders. It never contains prompts, responses, file contents, file or project names, environment variable values, or your OS user name.
- Copy the full report or save it as a file when it is too long for a GitHub link.
- Copy the prefilled issue link to open it in a browser other than the default one.
- Optionally take a full-page screenshot of the dashboard from the report dialog, preview it, and copy or save it. It is never attached automatically, and you must first confirm that you agree to share it; then, when GitHub opens, the screenshot is on your clipboard, and the issue has a Screenshot section that shows where to paste it.
- The report dialog notes that submitting an issue requires a free GitHub account.
- TokenStats keeps a small log of critical failures (source scan errors, scan worker and reset failures, main-process exceptions, and renderer or GPU process crashes) and adds it to the report. Each entry keeps only the error type, code, and code location, never the message; a repeated failure updates one entry, and the log never holds more than 30 entries.

## [0.1.17] - 2026-12-08

### Fixed
- Codex totals are no longer inflated after Codex rewrites its session files: each model request is counted once, so earlier duplicates are removed.
- Forked Codex threads no longer count the history they copied from the parent thread.
- Codex context-compaction requests are now counted, and the token re-estimates written after compaction are not.
- Codex sessions in `archived_sessions` are imported, and moving a session there no longer counts it twice.

### Improved
- The `CODEX_HOME` environment variable is respected.
- Before the first Codex rebuild, TokenStats saves a verified backup of the local database in the `backups` folder.

## [0.1.16] - 2026-12-08

### Fixed
- GitHub Copilot CLI usage is complete while a session is still running: input, cache read, cache write, output, and reasoning tokens are counted for each request, with no OpenTelemetry setup.
- Copilot sessions that crashed, were resumed, or were compacted on older CLI versions now include all of their requests.
- A resumed older Copilot session no longer replaces its complete totals with output tokens only.

### Improved
- Copilot usage is placed at the time of each request instead of the session end, so daily and hourly charts show when the tokens were used.
- The Copilot source shows "Healthy" when complete data is available; the OTel exporter is now optional.

## [0.1.15] - 2026-12-08

### Improved
- The Cache usage and Token breakdown sections sit directly below the chart in a more compact style, and the model breakdown fills the height beside them.

### Fixed
- The chart panel no longer stretches with a long model list and leaves empty space below the chart.
- Dashboard panels no longer overlap when the window is narrowed.

## [0.1.14] - 2026-12-08

### New
- A Cache usage section shows the cache hit rate, cache read and write tokens (five-minute and one-hour writes for Claude Code), and the estimated savings compared with no prompt cache.
- The estimated cost is split by token type: uncached input, cache read, cache write, and output.
- Each model in the breakdown shows the share of its input read from the cache.
- Clicking a model pins it: the chart highlights only that model and a small table below it shows its tokens and estimated cost by type, cache hit rate, and cache savings. Click again or press Escape to unpin.

### Improved
- The token breakdown lists uncached input, cache read, and cache write separately.

## [0.1.13] - 2026-12-08

### New
- Settings use a full-width layout with sidebar sections for Harnesses, Data refresh, Updates, Data & reset, Changelog, and About.
- The Harnesses table shows each source's status and last scan, with switches for dashboard visibility and statistics.
- The in-app changelog lists the changes in each version, with the installed version expanded.
- The About section links to the GitHub repository.

### Improved
- The Updates section shows one primary action and nests dependent options under automatic update checks.
- The reset section explains the backup, clear, and re-import steps.

### Fixed
- Errors while saving update settings are shown again.
- A failed harness settings save restores the previous switch state.
- The harness table stays inside the settings card at medium window widths and with UI zoom.
- Disabled buttons no longer show a busy cursor.

## [0.1.12] - 2026-12-08

### New
- Click a source card on the dashboard to include or exclude that harness from statistics.
- Hide harnesses from the dashboard in Settings; hidden harnesses are also left out of statistics and the tray summary.

## [0.1.11] - 2026-12-08

### Pricing
- Ended promotions now use standard rates from 2026-12-01: GPT-5.6 Sol for Codex and Gemini 4 Argon/Carbon for Copilot.

## [0.1.10] - 2026-11-25

### Fixed
- The dashboard stays responsive while sources are scanned; scans run in the background with a small progress bubble.

### Platform
- The release gate can read the draft release before publishing.

## [0.1.9] - 2026-11-25

### Pricing
- Added Claude Fable 5.2, Mythos 5.2, and tiered Haiku 5.5 prices for Claude Code.
- Added GPT-6.1 Terra, GPT-6.2 Astra, and GPT-6.2 Sol prices for Codex.
- Added GPT-6.1 Terra, GPT-6.2 Astra/Sol, Haiku 5.5, Fable 5.2, Gemini 4, and MAI Code 2 reference prices for Copilot.
- Corrected the Claude Sonnet 5.5 cache-hit rate.

### Platform
- Stable releases require the macOS arm64 build.
- Refreshed dependencies.

## [0.1.8] - 2026-09-30

### Pricing
- Added GPT-6.1 Sol for Codex.
- Added GPT-6.1 Sol, GPT-6 Sol/Luna, Claude Sonnet 5.5/Opus 5.5, and Grok 4.7 reference prices for Copilot.

## [0.1.7] - 2026-09-29

### Fixed
- Usage of `gpt-5.6-luna` reported by Claude Code is now priced.

### Pricing
- Added Claude Sonnet 5.5 with five-minute and one-hour cache-write rates.

## [0.1.6] - 2026-09-23

### Fixed
- Claude Code cache reads and writes, including one-hour cache writes, are priced correctly.

### Pricing
- Added GPT-6 Astra/Sol/Luna for Codex and current Claude API prices for Claude Code.

## [0.1.5] - 2026-09-15

### Platform
- Releases include a Windows x64 installer.

## [0.1.4] - 2026-09-14

### Fixed
- Desktop launchers keep working after the AppImage updates itself.

## [0.1.3] - 2026-09-08

### New
- The tray tooltip shows today's and this month's token totals with an estimated cost.

## [0.1.2] - 2026-09-08

### Pricing
- Refreshed the API pricing catalog.

## [0.1.1] - 2026-09-01

### New
- Closing the window keeps TokenStats running in the tray, with Show/Hide and Exit actions.
- Packaged Linux AppImages can check for, download, and install updates.
- Local sources refresh automatically at a configurable interval.

### Platform
- Fedora RPM package with a desktop launcher.

### Fixed
- macOS packages ship valid icons and only the native modules for their target.

## [0.1.0] - 2026-08-12

### New
- First release: a local dashboard of token usage for Codex, Claude Code, and GitHub Copilot.
- GitHub Copilot usage from the OpenTelemetry file exporter.
- Custom date ranges and line, bar, and pie charts; the selected period and chart are remembered.
- API-equivalent cost estimates labeled as estimates.
- Reset and re-import the local database with a verified backup.

### Platform
- Linux AppImage and macOS arm64 ZIP releases.
