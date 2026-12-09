# TokenStats

TokenStats is a desktop app for tracking AI coding assistant token usage from
local logs.

It stores usage metadata in SQLite. Prompts, responses, source code, commands,
credentials, and raw logs are not stored.

![TokenStats dashboard](docs/images/tokenstats-dashboard.png)

> **Status:** An internal Fedora/Electron slice, tested on the current
> Fedora/KDE host. GitHub CI, the tag-driven `v0.1.4` release, and native
> macOS arm64 validation have passed; Windows CI run `34980761042` passed the
> Windows x64 NSIS build and isolated packaged-launch smoke test. The published
> `v0.1.5` release contains Linux and Windows artifacts; every subsequent Stable
> release requires Linux, Windows, and macOS arm64 artifacts together.
> Clean-machine and production distribution readiness remain open.

## Current features

- Codex, Claude Code, GitHub Copilot, and Antigravity CLI usage import. Claude usage also
  covers the Cowork and local chat sessions of the Claude Desktop app;
  ordinary claude.ai chats keep no local usage records and are not counted.
- Codex usage counted once per model request, including compaction requests,
  forked threads, and archived sessions.
- Complete GitHub Copilot CLI usage, including active sessions, with no setup; optional OTel support.
- Experimental: Antigravity CLI (`agy`, the successor of Gemini CLI) usage per model request,
  read from its conversation databases in `~/.gemini/antigravity-cli`; tokens
  only, with no cost estimate yet.
- Dashboard with time periods, custom date ranges, and Line/Bar/Pie charts.
- Usage breakdown by source and model, with session counts and per-model
  cache hit rates; click a model to pin it and see its tokens and estimated
  cost by token type.
- Estimated API-equivalent costs where pricing data is complete.
- A prompt cache section with the cache hit rate, cache read and write tokens
  (five-minute and one-hour writes), the estimated cost split by token type,
  and estimated savings against the uncached input rate.
- Click a source card to include or exclude that harness from statistics, or
  hide it from the dashboard in Settings.
- Settings with sidebar sections for Harnesses, Data refresh, Updates,
  Data & reset, an in-app Changelog, Report a problem, and About.
- Report a problem: describe the issue, review an anonymized diagnostics
  report (versions, source status, file and event counts, no content or
  names), and open a prefilled GitHub issue in the default browser or copy
  the issue link for another browser; long reports can be copied or saved as
  a file. A small log of critical failures (error type, code, and code
  location only; at most 30 entries) is included. An optional full-page dashboard
  screenshot can be copied or saved after you agree to share it. Nothing is
  sent automatically, and submitting requires a free GitHub account.
- Incremental imports and Settings reset with a verified SQLite backup.
- Startup and background scans run in a worker thread with a small progress
  bubble, plus persisted local data auto-refresh in Settings (enabled by
  default at one minute; supported intervals are 1, 5, 10, 15, 30, and 60
  minutes).
- Manual `Refresh local sources` action shared with the background scan path.
- Closing the window hides TokenStats to the system tray; the tray hover
  tooltip shows the observed token totals for today and the current month with
  estimated API-equivalent costs, and the tray menu provides Show/Hide window
  and Exit.
- A Fedora RPM package with a standard application launcher and menu entry.
- A Windows x64 NSIS installer build in CI and the tag-driven release pipeline;
  the installer smoke path is verified, while full Windows support and
  clean-machine evidence remain pending.
- A macOS arm64 ZIP release job is part of the required three-platform Stable
  release gate; signing, notarization, and clean-machine evidence remain pending.
- Packaged Linux AppImage update checks with Settings controls for enablement,
  startup checks, and a 1/6/12/24-hour interval; download, then install and
  restart remain explicit actions. RPM and the current macOS ZIP remain manual
  update paths.
- The Linux AppImage uses a stable local filename so an update keeps the
  existing desktop launcher on the same path.

## Run

```bash
pnpm install
pnpm dev
```

```bash
pnpm test
pnpm typecheck
pnpm build
pnpm release:check-version --stable-only -- v0.1.22
pnpm package:linux
pnpm package:linux:rpm
# Run on a Windows runner for the NSIS installer:
pnpm package:win
```

`pnpm package:linux` creates the portable `TokenStats-linux-x86_64.AppImage`.
Keep that AppImage at a persistent writable path when using the packaged
click-to-update flow. On Fedora, the RPM build creates a normal
system-installable package:

```bash
sudo dnf install ./dist/TokenStats-0.1.22-linux-x86_64.rpm
```

After installation, TokenStats appears in the desktop application menu under
Utilities with the packaged icon. It does not add an automatic-login entry by
default. Remove it with `sudo dnf remove tokenstats`.

Detailed tray status, alerts, exports, and public distribution remain follow-on
work. The implemented tooltip is currently limited to observed token totals
and secondary API-equivalent estimates. The updater is scoped to the packaged
Linux AppImage release feed; the Windows release pipeline does not establish
Windows updater support.

See the [documentation](docs/README.md) for details and [open questions](ideas/README.md)
for planned work.
