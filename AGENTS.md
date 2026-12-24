# TokenStats — agent guidance

## Current repository state

- The repository uses `main` as its default branch; feature work is performed
  on dedicated branches.
- The implemented Fedora/Electron slice uses `src/main/`, `src/preload/`,
  `src/renderer/`, `src/shared/`, and `tests/`; official documentation remains
  in `docs/`, while `ideas/` remains exploratory.
- `docs/` is the canonical project documentation folder. `ideas/` is reserved
  for brainstorming, unresolved questions, and exploratory proposals.
- `package.json` provides `pnpm dev`, `pnpm test`, `pnpm typecheck`, `pnpm build`,
  `pnpm release:check-version` (with `--stable-only` for Stable tags),
  `pnpm package:unpacked`, `pnpm package:linux` (portable AppImage),
  `pnpm package:linux:release` (AppImage plus GitHub updater metadata),
  `pnpm package:linux:rpm` (Fedora installable RPM),
  `pnpm package:win` (Windows x64 NSIS installer),
  `pnpm package:win:release` (Windows installer plus GitHub release metadata),
  and the macOS-only
  `pnpm package:mac:arm64` ad-hoc-signed, unnotarized ZIP validation command. The manual
  `.github/workflows/macos-arm64-validation.yml` workflow targets `macos-15`
  arm64 runner validates the host, binaries/native module, ad-hoc signature, and
  isolated launch before uploading an internal ZIP plus SHA-256 manifest; run
  `31606807111` passed on GitHub. Local `.github/workflows/ci.yml` and
  `.github/workflows/release.yml` workflows now define Linux verification and
  tag-driven draft-release preparation, including Windows x64 and macOS arm64
  release jobs plus a final all-three-platform asset gate; Windows CI run
  `34980761042` passed the Windows test, packaging, and isolated launch smoke
  path. GitHub CI and the tag-driven `v0.1.0`
  release run have passed; `v0.1.0` is published with the Linux AppImage,
  macOS arm64 ZIP, and combined SHA-256 manifest. `electron-updater` now
  implements explicit check, download, and install/restart behavior for
  packaged Linux AppImages; the published `v0.1.4` release includes the tray
  tooltip implementation, updater metadata, and checksum manifest, and was
  created through the release publish path. Future published releases must use
  the same path. `v0.1.4` uses a stable local AppImage filename and synchronizes
  existing user desktop launchers when the updater changes the AppImage path;
  at startup (`src/main/appimage-launcher.ts`, `onlyIfMissing`) a launcher is
  changed only when the AppImage it starts no longer exists, so running another
  copy does not take it over. RPM launcher integration remains
  package-manager-owned.
  RPM, Windows clean-machine/support, macOS clean-machine/production support,
  and broader distribution readiness remain unverified; publication does not establish those
  claims.
- The Codex parser is `codex-jsonl-v4` (`src/main/codex.ts`, described in
  `docs/codex-usage.md`). It imports every top-level `token_usage_record`
  (event ID from thread ID and response ID) and a `token_count` only when its
  cumulative total changed and no record since the previous `token_count`
  carries the same usage (event ID from the fork-lineage root thread ID and the
  total/last usage tuples). It skips subagent fork history at or before
  `subagent_history_start_ordinal`; legacy user-fork replays collapse onto the
  parent's event IDs, so ancestors are scanned first. Model metadata comes from
  `turn_context.payload.model`, Codex thread settings, or a record's `model`.
  Rows, cursors, and signatures are keyed by the thread ID from the rollout
  file name, so a file moved to `archived_sessions/` is the same thread. The
  file signature stores a hash of the bytes before the cursor plus the parser
  state; a mismatch rescans the file from 0, and content-derived IDs make an
  in-place rewrite import zero new rows. A full parse of a thread removes that
  thread's rows from earlier parser versions after carrying their
  `occurred_at` over to matching usage. The registered `codex-thread-keys@1`
  migration creates and verifies a `VACUUM INTO` backup in
  `<userData>/backups` (`database-backup.ts`) before re-keying legacy Codex
  rows to thread IDs; rows of threads without any file are kept. If that
  backup fails, the migration stays pending and the Codex scan reports an
  error until it succeeds (`providerMigrationPending`). Each thread's stored
  state also keeps its lineage root so IDs survive a deleted ancestor file. SQLite schema version 2 adds the
  non-content `usage_events.model` field; schema version 3 completes the
  compatible storage transition; schema version 4 adds the non-content
  inclusion flag and schema version 5 stores non-content OTel file metadata
  used for safe fallback reconciliation. Schema version 6 adds the
  provider-migration ledger; schema version 7 adds the non-content Claude
  one-hour cache-write token count; schema version 8 adds a
  `(source_id, session_id)` index; schema version 9 adds the non-content
  `supplemental` flag and `web_search_requests` count; schema version 10 adds a
  `usage_events(occurred_at)` index, which every dashboard and tray period
  query uses. Pricing caches each source/model/date snapshot selection. A provider migration may declare
  `requiresBackup`; the backup is verified before the migration runs. The registered
  `claude-file-identifiers@1` migration converts any legacy Claude file
  references to opaque IDs; `claude-inclusive-input@1` (with a verified
  backup) converts `claude-jsonl-v1`–`v3` rows whose total still equals the
  four-way sum to inclusive input.
- Current-user scanning covers Codex `${CODEX_HOME:-~/.codex}/sessions` and
  `archived_sessions`, Claude Code
  `${CLAUDE_CONFIG_DIR:-~/.claude}/projects`, Claude Desktop session storage,
  GitHub Copilot `${COPILOT_HOME:-~/.copilot}/session-state`, and experimental
  Antigravity CLI `~/.gemini/antigravity-cli/conversations/<uuid>.db` (label
  "Antigravity CLI (experimental)"), which is off by default: its
  `SourceDefinition.offByDefault` makes `loadSourceSettings` start it hidden
  and excluded until `source-settings.json` lists it in `seenSourceIds` (written
  on every save), while it is still scanned. The
  `antigravity-sqlite-v1` parser (`src/main/antigravity.ts`, described in
  `docs/antigravity-usage.md`) opens each conversation database read-only and
  decodes only token counts, `response_model`, `response_id`, and
  `chat_start_metadata.created_at` from the protobuf `gen_metadata.data`
  column (field numbers taken from the descriptors in the Antigravity harness
  binary); it never reads the `steps` table. Input is stored inclusive of
  cache reads and writes, thinking tokens are reasoning output, event IDs hash
  the conversation UUID and response ID, a changed database (size/mtime of the
  file and its WAL) is re-read and reconciled as a snapshot, and unreadable
  databases are skipped with one aggregated warning. Problem reports include
  `antigravityDetails` through the generic `ProviderSource.details` hook
  (rendered as `DiagnosticsSource.details`, labels and values sanitized in
  `collect.ts`): agy version from the newest log's first 8 KB, database/row
  counts, skip reasons, usage field-number sets, models, and file token
  totals; `~/.gemini/antigravity` is probed as "Antigravity IDE (not read)".
  Antigravity has no
  pricing snapshot, so its cost is unknown; the Antigravity IDE and the legacy
  Gemini CLI `~/.gemini/tmp` folder are not scanned. Copilot also reads allowlisted
  numeric columns of `assistant_usage_events` in `<copilot-home>/session-store.db`
  (read-only) and the opt-in
  OTel JSONL file at `${COPILOT_OTEL_FILE_EXPORTER_PATH:-<copilot-home>/otel/tokenstats.jsonl}`.
  The `copilot-events-v4` parser selects one view per session and never sums
  views: per-request `session.usage_record` events (CLI 1.0.101+), per-request
  store rows, or the latest `session.shutdown`/token-bearing
  `session.usage_checkpoint` snapshot plus later output-only messages; the view
  covering the most input+output tokens wins (`docs/copilot-usage.md`,
  `tests/copilot-usage.test.ts`). The source reports `healthy` unless a session
  only has output-only data (`session-state fallback`).
  Claude's `claude-jsonl-v5` parser (`src/main/claude.ts`, described in
  `docs/claude-usage.md`) reads assistant-message usage, preferring `sessionId`
  over `session_id`, normalizes its uncached input plus cache reads and writes
  to an inclusive input count, stores the one-hour cache-write count
  separately, and maps `output_tokens_details.thinking_tokens` to reasoning
  output (not added to the total). Event IDs come from `message.id` alone;
  repeated lines and copies merge field-wise (largest value, earliest time),
  and rows stored under the v4 session/message ID are moved to the new ID.
  `src/main/claude-session-totals.ts` adds `cost-state` session-total usage
  that the stored transcript events do not cover (compaction and background
  calls) as `supplemental` events: a per-counter running maximum of the
  cumulative total minus stored transcript usage up to the record's preceding
  timestamp, written only as increases. The dashboard model rows report
  `supplementalTokens` as "not in transcript"; a supplemental event of a tiered
  model is priced only within the lowest tier. Web search requests are stored
  but not priced. A parser-version change resets Claude cursors and updates
  existing events in place. It uses opaque file IDs, not content or paths.
  The same `claude-current-user` source (label "Claude Code & Desktop") also
  scans Claude Desktop userData: `CLAUDE_USER_DATA_DIR` when absolute,
  otherwise the Electron default `Claude` folder (`$XDG_CONFIG_HOME` or
  `~/.config` on Linux, `~/Library/Application Support` on macOS,
  `%APPDATA%` on Windows) plus the third-party-inference `Claude-3p` profile
  (`%LOCALAPPDATA%\Claude-3p` on Windows). Only its
  `local-agent-mode-sessions` folder (Cowork and local Desktop chat) is
  scanned, and only `<session storage>/.claude/projects/**/*.jsonl` there, up
  to six folders deep, without following symlinks. Desktop Code-tab
  transcripts are written to the regular CLI projects root, so
  `claude-code-sessions` (metadata and scheduled tasks only) is not scanned.
  Missing roots are skipped; unreadable (`EACCES`/`EPERM`) folders and files
  in the CLI or Desktop roots are skipped per entry with one aggregated
  warning. Desktop file IDs add a root key
  (`desktop-<default|3p|custom>/local-agent-mode-sessions`) to
  `opaqueClaudeFileId`; the CLI root keeps its original ID. Event IDs come
  from the message ID, so a transcript in both the CLI and a Desktop root is
  stored once; session totals are reconciled once after every file of every
  root is scanned. This
  layout comes from the Claude Desktop 5.11492.5 bundle and anonymized
  fixtures (`tests/claude-desktop.test.ts`), not yet from real Desktop
  session files; on the current Fedora host Claude Desktop 5.11492.5 uses
  `~/.config/Claude` with both folders present, no JSONL anywhere below it,
  and Code-tab/CLI transcripts in `~/.claude/projects`, while Cowork
  transcripts remain unverified. A failed source scan, scan worker, or
  re-import reports only `errorLabel()` from `src/main/error-log.ts` (the
  error code such as `EACCES`, `SQLITE_CANTOPEN`, `WORKER_EXIT_1`, or else the
  error type) in the source warning and refresh message, never a path or
  error message. The scan worker posts a failure as an `ErrorSummary`, which
  `scan-runner.ts` rebuilds with `errorFromSummary()` for the error log. Copilot imports
  complete OTel `chat` spans when available,
  suppresses the matching session-state fallback by session/model only after
  aggregate token equality. Missing, truncated, rotated, and symlinked OTel paths do not
  delete retained events; cursors are reset and the fallback is re-evaluated.
  OTel parsing allowlists model, conversation/turn metadata, timestamps, and
  token fields; prompt, response, tool, path, and arbitrary attributes are
  never persisted.
- The SQLite database is under Electron `userData`, so both source discovery
  and retained application data are isolated per OS user. Rescans are
  idempotent; history is cumulative until the user explicitly resets imported
  data from Settings. Reset creates and verifies a timestamped SQLite backup,
  records backup metadata, clears imported data/cursors/scan history, and then
  re-imports current source files through the existing scan path.
- Provider modules are registered in `src/main/providers/registry.ts`; their
  source definitions and optional migrations are injected into the central
  database. Provider parsers use the generic canonical-event and
  `IngestionStore` contracts in `src/main/ingestion/` rather than importing
  the concrete database implementation. The current registry contains Codex,
  Claude Code, GitHub Copilot, and Antigravity CLI modules; adding another provider requires a
  module, registry entry, fixtures/contract coverage, and reviewed pricing
  source metadata when an estimate is supported.
- The renderer uses `chart.js` and `react-chartjs-2` for source-and-model-
  separated Line/Bar/Pie views. Dashboard IPC accepts `today`, `yesterday`,
  `thisWeek`, `lastWeek`, `thisMonth`, `lastMonth`, `last6Months`, or a validated
  custom inclusive `YYYY-MM-DD` date range; long custom ranges group trends by
  month, short ranges by day, and single-day ranges by hour, all in the current
  OS user's local timezone. The analytics grid shows the chart, Cache usage, and Token breakdown
  panels stacked in the left column and the model breakdown in the right
  column, stretched to the left column's height. The dashboard's Cache usage section reports the
  cache hit rate (cache reads divided by inclusive input), cache read/write
  tokens with the Claude one-hour write share, and an estimated cost split by
  token type with cache savings against the plain input rate; the split comes
  from `CostEstimate.components`, computed only from priced events. The token
  breakdown lists input, uncached input, cache read, cache write, output, and
  reasoning, and each model row shows its cache hit rate; a pinned row expands an
  inline table with that model's tokens and estimated cost by type, cache hit
  rate, and cache savings. Hovering or focusing a model breakdown row keeps
  that model's chart color and mutes the other series/segments to gray;
  clicking a row (or Enter/Space) pins that highlight until the row is clicked
  again or Escape is pressed, and a pin survives data refreshes while the
  model remains in the period. A segmented control in the model breakdown
  heading sorts its rows by tokens or by estimated cost
  (`src/renderer/src/model-sort.ts`; unpriced models last, ties by tokens);
  the chart and pie keep token order. The selected period, custom range,
  chart type, and model sort are persisted in renderer
  `localStorage` across refreshes and application restarts.
  The bottom source
  cards are toggles: clicking one excludes that harness from all dashboard
  statistics (totals, cost estimate, trends, model breakdown) and grays the
  card out; clicking again includes it. The Settings page
  (`src/renderer/src/settings/`) uses a full-width layout with a sidebar
  (horizontal tabs below 940px) for Harnesses, Data refresh, Updates, Data &
  reset, Changelog, Report a problem, and About sections; the selected section is persisted in renderer
  `localStorage`, and save failures are shown inside the affected section.
  The Harnesses section lists each registered source with its status, last
  scan, and "Show on dashboard" / "Include in statistics" switches; a hidden
  source disappears from the dashboard and is also left out of statistics.
  The "Report a problem" section (`src/renderer/src/settings/SupportSection.tsx`)
  and a link in the dashboard empty state open `ReportProblemDialog.tsx`: a
  required description, optional steps, a privacy notice, and expandable
  previews of the exact issue body. The main process collects diagnostics via
  `tokenstats:getDiagnostics` (`src/main/diagnostics/collect.ts`, using
  `TokenDatabase.diagnosticsSnapshot()` and each `ProviderSource.countFiles` /
  `relatedFiles` / optional `locations`): app/Electron/Chrome/Node/OS versions, Linux session type
  (wayland/x11), Electron GPU feature status, locale, time zone,
  per-source status, stored and current parser versions, anonymized roots,
  matching-file counts or a filesystem error code, per-location counts for
  multi-root sources (Claude: the CLI projects root and each Desktop
  `local-agent-mode-sessions` root with session folders, folders holding
  `.claude/projects`, transcripts, and unreadable entries), event counts and date
  range, stored token sums, supplemental events, events per parser version and
  per model (top 12), files with an import cursor
  (`TokenDatabase.diagnosticsSnapshot().stored`), provider facts through
  `ProviderSource.details` (Codex `codexDetails` in
  `src/main/codex-diagnostics.ts`, reading only the first 64 KB and a 64 KB to
  1 MB end window of each rollout: rollout/skip counts, `cli_version` and
  `originator`, fork lineage, usage format, unknown token fields, latest
  models, final cumulative totals; Claude `claudeDetails`: versions, entry
  points, usage lines imported or skipped by reason, unknown token fields,
  models, transcript and `cost-state` totals; Copilot `copilotDetails`: CLI
  versions, usage record types, the chosen view per session, unknown token
  fields, models, chosen-view totals, session-store schema/rows, OTel line
  counts; shared helpers in `src/main/diagnostics/details.ts`; about 1.9 s for
  the whole report on the reference host with 3.7 GB of history), recent
  warnings, override variables as booleans only, known
  alternative locations (default Codex/Claude/Copilot folders while an override
  is active, XDG Claude, Linux `~/.config/Claude` and
  Windows `%APPDATA%`/`%LOCALAPPDATA%` Claude Desktop folders, macOS
  `~/Library/Application Support/Claude`) with file counts and sanitized
  top-level directory names, recent scan runs, schema version, and settings.
  Every path goes through `src/main/diagnostics/anonymize.ts`; no content,
  file names below the top level, session IDs, or variable values are
  reported. `src/main/error-log.ts` keeps `error-log.json` under `userData`:
  at most 30 critical failures (per-source scan exceptions carried from the
  worker as `ScanSourceResult.failure`, scan-worker and reset failures,
  main-process uncaught exceptions via `uncaughtExceptionMonitor`, unhandled
  rejections, and non-clean renderer and GPU process exits). `summarizeError` keeps only the
  error name, code, system call, exit code, and up to five
  `function (bundle-file:line:col)` frames; messages and folders are dropped
  because they can quote paths or parsed content. A repeated failure updates
  one entry's count and timestamps instead of adding entries; the newest 10
  are included in the report. `src/shared/problem-report.ts` formats the Markdown report and
  builds the `issues/new?title&labels=bug&body` URL, falling back to a summary
  (and a shortened description) to stay under 7,500 characters; the full
  report can be copied or saved through `tokenstats:saveProblemReport` (save
  dialog, 1 MB limit). `src/main/external-links.ts` allows that issue form only
  with `title`, `body`, and `labels` and within the length limit, and rejects
  query strings on other project pages. Submission is always manual in the
  default browser, or in any browser through the "Copy issue link" button; no GitHub token is embedded.
  The dialog notes that a free GitHub account is required. An optional
  "Take dashboard screenshot" action hides the dialog, briefly switches to the
  dashboard, and calls `tokenstats:captureWindow`, which captures the whole scrollable page
  (up to 8,000 px) through the `webContents.debugger` `Page.captureScreenshot`
  command with `captureBeyondViewport` and falls back to the visible part
  with `webContents.capturePage`;
  the main process keeps only the last full-size image in memory, returns a
  640-px preview, and exposes `copyScreenshot` (clipboard image),
  `saveScreenshot` (PNG save dialog), and `discardScreenshot` (also called when
  the dialog closes). A screenshot is never uploaded. Copy, save, and the
  automatic clipboard copy are enabled only after the user checks the
  sharing-consent box, which resets for every new screenshot; when GitHub
  opens with the full report, a consented screenshot is copied for the user
  to paste, and the issue body (full or summary) gets a `### Screenshot`
  placeholder line (`SCREENSHOT_PLACEHOLDER`) because GitHub links cannot
  carry images.
  The Changelog section renders the root `CHANGELOG.md` (bundled with Vite
  `?raw` and parsed by `src/renderer/src/changelog.ts`) as a per-version
  accordion (only the installed version is expanded by default) with `New`, `Improved`, `Fixed`, `Pricing`, and `Platform` badges and
  one link to the GitHub releases list; versions are not linked to release
  pages because not every version is published.
  `tests/changelog.test.ts` requires the newest `CHANGELOG.md` section to
  match `package.json`, so every version bump must add a changelog section
  in the same change; the release workflow runs that test.
  The source-status footer is shown only on the dashboard. The main window
  denies new windows; only links to the project repository (`PROJECT_URL` in
  `src/shared/contracts.ts`, checked by `src/main/external-links.ts`; query
  strings only on the prefilled issue form) are opened in the system browser. Both lists are persisted
  in `source-settings.json` under Electron `userData`
  (`src/main/source-settings.ts`), validated against the provider registry,
  applied as a query-time filter in the main process, and also applied to the
  tray tooltip summary. Hidden or excluded sources are still scanned and
  retained. The renderer also
  displays the live Electron application version beside the logo.
- The BrowserWindow and packaged application use the committed
  `assets/icons/64x64.png` T-and-graph icon for the runtime window/tray identity;
  Windows packaging also uses the generated `assets/icons/TokenStats.ico`;
  the runtime asset is included in the packaged app. Closing the main window
  hides it to the tray; the tray hover tooltip shows the app name and, once
  usage is imported, the observed token totals for today and the current
  month with an estimated API-equivalent cost, refreshed when a scan or reset
  completes. The tray menu exposes Show/Hide window and an explicit Exit
  action that fully quits the app. Only one instance runs per OS user:
  `src/main/index.ts` takes `app.requestSingleInstanceLock()` at load, a
  second process quits before initializing, and the running one shows its
  window on `second-instance`. Because the AppImage updater starts the new
  AppImage before the old process exits, `UpdateController` calls
  `onInstallStart` (releases the lock) before `quitAndInstall` and
  `onInstallFailed` (takes it back) if installation fails. The Fedora RPM target supplies the
  standard desktop launcher and Utilities menu registration; automatic login
  startup is not enabled. Every app start runs a source scan. Scans run in a
  `worker_threads` worker (`src/main/scan-worker.ts`, started by
  `src/main/scan-runner.ts`) with its own SQLite connection; the database uses
  WAL so the main process keeps answering dashboard IPC during a scan. The
  renderer shows retained data immediately (the dashboard layout with
  placeholder blocks until the first query returns, and while a startup or
  manual scan runs with no usage in the period yet), a small bottom-right
  bubble while a startup or manual scan runs, and a "Data refreshed" bubble for three
  seconds afterwards (automatic refreshes show it only when new events were
  imported). While a scan runs, the main process checks SQLite
  `data_version` every 1.5 seconds and sends `tokenstats:dataChanged` when
  the worker committed data; the renderer then reloads the dashboard without
  the refreshing indicator, so usage appears while later files and harnesses
  are still scanned. Only the reset/re-import path keeps the full-screen blurred
  progress overlay. Main-process tests replace the worker runner with the
  in-process `tests/support/in-process-scan.ts`. Settings persist automatic local-data
  refresh (enabled by default at 1 minute; supported intervals are 1, 5, 10,
  15, 30, and 60 minutes), expose `Refresh local sources`, and retain the
  guarded local-database reset/re-import action. Manual and scheduled refresh
  share the main-process scan path; hidden windows remain eligible until the
  explicit tray Exit action.
- `pricing/api-pricing.json` and its JSON Schema define the accepted version 1
  provider/model pricing catalog. The 2026-09-23 OpenAI Codex snapshot
  includes GPT-6 Astra/Sol/Luna; the same date adds 18 current
  and legacy Claude API model prices for Claude Code, including Opus 5.5 and
  separate five-minute/one-hour cache-write rates. A 2026-09-25 OpenAI snapshot
  also prices the exact `gpt-5.6-luna` model ID reported by Claude Code, and a
  2026-09-29 Anthropic snapshot adds Claude Sonnet 5.5 (`claude-sonnet-5-5`,
  including five-minute/one-hour cache-write rates). A 2026-09-30 OpenAI
  snapshot adds `gpt-6.1-sol` for Codex, and a 2026-09-30 Copilot snapshot adds
  GPT-6.1 Sol, GPT-6 Sol/Luna, Claude Sonnet 5.5/Opus 5.5, and Grok 4.7
  reference rates. The 2026-11-12 snapshots add Claude Fable 5.2, Mythos 5.2,
  and the tiered (100,000-token threshold) Haiku 5.5 for Claude Code;
  `gpt-6.1-terra` plus the GPT-6.1 Sol cache-write rate for Codex; and
  GPT-6.1 Terra, Haiku 5.5, Fable 5.2, and promotional Gemini 4 Argon/Carbon
  rates for Copilot. They also correct the Sonnet 5.5 cache-hit rate to
  $0.10/MTok for Claude Code and Copilot. The 2026-11-25 snapshots add
  `gpt-6.2-astra` and `gpt-6.2-sol` for Codex, and GPT-6.2 Astra/Sol, Gemini 4
  Hydrogen/Neon, and promotional MAI Code 2/MAI Code 2 Flash (until
  2027-05-17) for Copilot; Claude prices were rechecked with no changes. The
  2026-12-08 snapshots record the ended promotions with `effectiveFrom`
  2026-12-01: standard GPT-5.6 Sol rates for Codex and $4/$0.20/$20 Gemini 4
  Argon/Carbon rates for Copilot; Claude prices were again unchanged. The
  2026-12-14 snapshots add `gpt-6.3-astra` (same rates as GPT-6.2 Astra) for
  Codex and Copilot; the other OpenAI and Copilot rates were rechecked with no
  changes. The 2026-12-24 review adds Claude Opus 5.6 and Sonnet 5.6 for the
  Claude Code & Desktop and Copilot sources from 2026-12-21, Gemini Helium for
  Copilot from 2026-12-18, and Kimi K3.1 Pro for Copilot from 2026-12-15. Runtime
  estimates select the latest reviewed snapshot for the exact source/model
  pair whose `effectiveFrom` is not later than the event's UTC date, so a
  routed model price does not replace other Claude prices and a price change
  does not reprice earlier usage. The GitHub Copilot
  base provider-reference snapshot is dated 2026-09-08 and is extended by
  dated snapshots. GitHub deprecated Gemini 3.8 Flash across most Copilot
  experiences on 2026-12-14, and its rate is retained for historical estimates.
  Older snapshots remain immutable for historical provenance. The dashboard calculates and labels query-time
  API-equivalent estimates for complete Codex, Claude Code, and Copilot token
  snapshots with snapshot/date and coverage metadata; incomplete subscription
  usage must remain unknown and must not be presented as an observed bill.
- Treat `docs/` documents as the source of accepted project documentation only
  when their status and evidence support that claim. Treat `ideas/README.md`,
  `ideas/00-open-questions.md`, and the numbered documents in `ideas/` as
  product and architecture proposals, not as evidence that those features
  already exist.
- Keep descriptions of planned behavior explicitly labeled as planned,
  proposed, or still to be validated.
- Treat the root `README.md` as the public project homepage and keep its status
  and links accurate when the project evolves.

## Synchronization requirement

`AGENTS.md` is living repository guidance and must stay in sync with the
codebase.

- Review this file whenever files, directories, architecture, dependencies,
  scripts, tests, release processes, privacy rules, or development workflows
  change.
- Update `AGENTS.md` in the same change as the relevant codebase or workflow
  change whenever the current guidance would otherwise become incomplete or
  inaccurate.
- Do not document commands, paths, tools, or conventions that are not present
  or verified in the repository. Remove stale instructions promptly.
- If a change is intentionally documentation-only or does not affect the
  guidance, leave this file unchanged and verify that it remains accurate.

## Working principles

- Keep TokenStats local-first and privacy-conscious. Usage records are the
  primary product data; prompt and response content must not be ingested by
  default.
- Treat cost as derived data and label it `observed`, `estimated`, or
  `unknown`. An estimate based on API pricing must never be presented as an
  exact bill.
- Prefer read-only discovery, incremental scanning, idempotent imports, and
  auditable provenance. Adapters should produce canonical events; the central
  ingestion layer owns deduplication, transactions, cursors, and audit history.
- Keep platform-specific behavior and packaging assumptions explicit. Validate
  proposed Electron, SQLite, adapter, notification, tray, and update behavior
  before treating it as implemented.

## Working architecture proposal

The current MVP direction, subject to the unresolved questions in `ideas/` and
the validation spikes described in `docs/`, is:

- Electron + TypeScript + React/Vite;
- filesystem discovery, adapters, parsers, SQLite, import/export, IPC, and
  tray/background behavior in the privileged Electron main process;
- a renderer without direct filesystem access;
- SQLite with explicit SQL migrations and idempotent imports;
- one provider module per harness, with anonymized fixtures and incremental
  cursors;
- a versioned `.tokenstats` archive plus CSV/JSON exports;
- GitHub/GitHub Actions with CI, tag-driven builds, checksums, and draft
  releases once implementation and release work are authorized.

The provider registry, canonical event boundary, and current four-provider
modules are implemented in the Fedora multi-source slice. CI and tag-driven
draft-release workflows now have verified GitHub runs with a package/tag
version gate. `v0.1.0` is published with Linux and macOS arm64 artifacts, and
  `v0.1.4` is published with the Linux AppImage, updater metadata, and checksum
manifest. Close-to-tray, the basic tray menu, and the tray tooltip token and
cost summary are implemented in the packaged Linux slice, and the Fedora RPM
packaging target provides the installable launcher path. The updater is
implemented only for packaged Linux AppImages: automatic checks are enabled by
default, run at startup and every six hours, and can be disabled or changed to
1, 6, 12, or 24 hours from Settings; downloads happen only after the visible
update action and require a second install-and-restart action. The main process
blocks installation while a scan or reset is active. Startup collection and
scheduled background monitoring are implemented in the local slice, with
validated refresh settings and scan-state IPC. The versioned archive,
import/export, detailed tray status, RPM/macOS update paths, and broader
platform behavior remain proposals or unverified; published
preview artifacts do not establish clean-machine or production distribution
readiness.

## Before making changes

1. Inspect the current tree, relevant `ideas/` decisions, manifests, scripts,
   tests, and generated files.
2. Identify whether the requested behavior is implemented, proposed, or not yet
   decided.
3. Preserve unrelated user changes and avoid inventing paths or commands.
4. Update this guide in the same change when the repository facts or workflow
   it describes change.

## Verification and handoff

- The current executable checks are `pnpm test`, `pnpm typecheck`, `pnpm build`,
  `pnpm release:check-version --stable-only -- v0.1.24`,
  `pnpm package:linux`, and `pnpm package:linux:rpm`. Run `pnpm package:win`
  and `scripts/validate-windows-package.ps1` on a Windows runner; the current
  Fedora host cannot execute that validation. Windows CI run `34980761042`
  passed these Windows checks. Run `pnpm package:mac:arm64` on macOS for manual
  validation or use the Stable macOS release job; it generates the ignored
  `assets/icons/TokenStats.icns` from committed PNG sources with
  `scripts/create-macos-icon.sh`. Do not claim any command passed until
  actually run. The published `v0.1.4` AppImage has been checksum-verified and
  started on the current Fedora/KDE host; its KDE StatusNotifier tooltip
  exposed the observed today/month token totals and secondary estimate. Its
  multi-source scan was exercised: Codex usage was imported, the current Claude
  root was discovered but yielded no usage events, and Copilot was not found.
  That is not clean-machine evidence; GitHub PR CI, the successful `v0.1.0`
  release run, `v0.1.4` release run `34857918122`, native Apple Silicon
  workflow run `31606807111`, and the published releases are separately
  verified. The Mac
  artifact is ad-hoc-signed and unnotarized, so this internal validation is not
  production distribution: Developer ID signing, notarization, stapling, and
  a clean-machine Gatekeeper gate remain required.
- The current suite covers the provider registry plus Codex, Claude Code,
  Copilot, database, and orchestration behavior: per-event usage, model grouping/fallback,
  parser-version backfill, period grouping, incremental cursors,
  idempotency/snapshot replacement, OTel complete/partial spans and fallback
  reconciliation, malformed records, privacy columns, database backup/reset
  behavior, and main-process reset IPC guards. `tests/codex-v4.test.ts`, with
  anonymized builders in `tests/support/codex-rollout.ts`, covers the Codex
  paginated rewrite, legacy and subagent forks, compaction records, mixed and
  `token_count`-only files, duplicates, archived files, `CODEX_HOME` (including
  Windows paths), long lines, `info: null`, a deleted ancestor file, and the
  v3-to-v4 migration with its backup, including a failed backup.
- A read-only reconciliation on the current Fedora host ran `codex-jsonl-v4`
  against a copy of the live database (1,771 threads): 15.007B Codex tokens,
  matching an independent per-thread total from the raw files (final
  cumulative total minus inherited fork base plus record-only compaction
  requests) within 0.42M tokens across 3 threads. Codex
  `state_5.sqlite` `threads.tokens_used` (22.92B) matches the final cumulative
  totals, which include 7.94B of inherited fork base.
- The problem report is covered by `tests/anonymize.test.ts` (Linux, macOS,
  and Windows path shapes), `tests/diagnostics.test.ts` (fake-home fixtures
  asserting that user names, content, and project names do not leak, plus the
  stored-usage section), `tests/provider-details.test.ts` (Codex, Claude, and
  Copilot details with no-leak assertions),
  `tests/problem-report.test.ts` (formatting, encoding, URL length fallback),
  `tests/error-log.test.ts` (sanitized summaries, merging, size bound),
  `tests/external-links.test.ts`, and `tests/diagnostics-ipc.test.ts`.
- `tests/antigravity.test.ts`, with the protobuf/SQLite builder in
  `tests/support/antigravity-db.ts`, covers Antigravity CLI normalization,
  idempotent and changed-file rescans, malformed rows, unreadable databases,
  and the absence of stored content. The parser was also checked read-only
  against one real `agy` conversation database on the current Fedora host
  (9 Gemini 3.6 Flash requests).
- `tests/claude-v5.test.ts` covers Claude repeated lines, thinking tokens,
  message IDs across sessions and the v4 re-key, differing
  `sessionId`/`session_id`, session-total remainders (compaction, side calls,
  subagents, deleted files, `[1m]` model keys, sessions without totals,
  idempotent rescans), tiered pricing of supplemental events, and the
  `claude-inclusive-input@1` migration.
- A read-only reconciliation on the current Fedora host ran `claude-jsonl-v5`
  against a copy of the live database: supplemental usage matched an
  independent raw-file computation for all 57 session/model pairs (Opus
  1.52M uncached input and 33.06M cache read; Haiku 244K input), and
  transcript totals matched except for two sessions still being written.
- Source visibility/inclusion settings persistence/validation, the off-by-default experimental source, their
  dashboard and tray filtering, and the source-settings IPC are covered by
  `tests/source-settings.test.ts` and `tests/window-tray.test.ts`.
  The persisted Settings section choice is covered by
  `tests/settings-preferences.test.ts`.
- Refresh-settings persistence/validation, one-minute scheduler behavior,
  startup scan state, main-process refresh IPC, and window/tray lifecycle
  including the tray tooltip token/cost summary refresh are covered by
  focused tests.
- A controlled current-host Copilot CLI OTel smoke session produced a JSONL
  file with a complete chat span; the adapter imported it with input/output
  fields and no capture fields. This is not clean-machine, cross-platform, or
  subscription-billing evidence.
- Keep the distinction clear between a local change, a committed/pushed
  change, a merged change, a released artifact, and verified live behavior.
