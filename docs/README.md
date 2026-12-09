Status: Implemented Fedora slice and three-platform release-pipeline configuration; broader platform direction remains proposed

Audience: contributors, product reviewers, architecture reviewers, and users evaluating project direction

Source of truth: accepted project documentation in /docs, with unresolved questions in /ideas

Last reviewed: 2026-09-15

# TokenStats documentation

This folder is the canonical home for official TokenStats documentation. A
narrow Fedora/Electron slice is implemented, including current-user Codex,
Claude Code, and experimental GitHub Copilot scanning, model-aware retained
usage, period views, a real Line/Bar/Pie dashboard with custom date ranges, and estimated API-equivalent
USD costs for Codex and complete Copilot snapshots with pricing date/coverage
metadata. The packaged Fedora
AppImage and multi-source scan have local runtime evidence: Codex usage was
imported, the current Claude root was found but yielded no usage events, and
the current Copilot CLI session-state root was found. The Copilot adapter
reads complete per-request usage from CLI session-state events and the CLI
session store without user setup ([copilot-usage.md](copilot-usage.md)), and
also supports the optional CLI OTel JSONL file. The Codex adapter counts
each model request once across rewritten, forked, and archived rollouts
([codex-usage.md](codex-usage.md)). The Claude Code adapter counts each
message once and adds compaction and background usage that appears only in
Claude Code's session totals ([claude-usage.md](claude-usage.md)). The
Antigravity CLI adapter reads per-request usage from its conversation
databases ([antigravity-usage.md](antigravity-usage.md)). A controlled
live OTel smoke run passed on the current Fedora host; this remains
runtime-surface-specific; most
behavior described by these documents remains proposed rather than implemented.

The Fedora Electron slice now also implements close-to-tray behavior, a basic
tray menu with Show/Hide window and Exit, a tray hover tooltip that shows the
app name and, once usage is imported, the observed token totals for today and
the current month with estimated API-equivalent costs, and an electron-builder
RPM target that registers a
standard desktop launcher. These are local implementation facts;
clean-machine installation and broader platform support still require
separate evidence.

The packaged Linux AppImage slice now also checks the Stable GitHub feed at
startup and every six hours by default. Settings exposes automatic-check enablement,
startup-check behavior, and a 1/6/12/24-hour interval; a visible update action
appears near the version/author when a release is found. Downloads happen only
after the user clicks, followed by a separate install-and-restart action. RPM
and the current macOS ZIP are not covered by this updater path.

The repository also configures a Windows x64 NSIS package in CI and the
tag-driven release pipeline. Windows CI run `34980761042` installed the
generated installer and launched the packaged app with isolated user data on a
`windows-2022` runner. This is packaged pipeline evidence, not yet a full
Windows support or production-distribution claim.

The Stable release pipeline now treats Linux AppImage, Windows x64 NSIS, and
macOS arm64 ZIP as one required artifact set. A final release gate checks that
all three platform artifacts and their checksum/metadata files are present
before the draft can be published. The current `v0.1.5` release predates this
macOS release-job requirement; its macOS arm64 artifact remains in internal
`v0.1.0`.

The AppImage release uses the stable local filename
`TokenStats-linux-x86_64.AppImage`. The main process updates an existing user
desktop launcher when the AppImage updater reports a renamed file and, at
startup, only when the AppImage the launcher starts no longer exists, so legacy
versioned launchers follow the installed AppImage, another copy does not take
over a working launcher, and the RPM launcher is unchanged.

The implemented current-user source set is Codex, Claude Code, and experimental
GitHub Copilot on Fedora. Exact supported OS versions and later platforms remain
tracked in the open-question matrix. Linux GitHub CI, the tag-driven `v0.1.4`
release run `34857918122`, and native macOS arm64 workflow run `31606807111`
passed; the published `v0.1.4` release contains the Linux AppImage, updater metadata, and
checksum manifest. The earlier internal `v0.1.0` release contains the macOS
arm64 artifact. The macOS package is ad-hoc-signed and unnotarized, so this is
internal preview evidence, not clean-machine or production distribution
evidence.

The [GitHub Copilot OTel ingestion](copilot-otel.md) note documents the opt-in
file exporter, privacy allowlist, cursor behavior, and fallback reconciliation.

## Documentation structure

`/docs` contains project requirements, architecture boundaries, data and
privacy rules, packaging and release policy, versioning, and user-facing UI
behavior. `docs/decisions/` is reserved for accepted architecture or product
decisions when a separate decision record is useful; no decision records exist
yet.

`/ideas` is deliberately separate. It contains brainstorming, exploratory UX,
unresolved alternatives, and open questions. It is authoritative for what is
still undecided, but it is not evidence that a proposed feature exists.

`/README.md` is the public project homepage. `AGENTS.md` is repository and
agent guidance and must remain synchronized with the actual tree and workflow.

## Document status labels

Every official document starts with a status label:

- `Proposed` — planned direction that still needs decisions, spikes, or
  validation;
- `Accepted` — an explicit project decision has been recorded, with a link to
  the relevant idea or decision record;
- `Implemented` — repository evidence shows that the described behavior exists;
- `Verified` — implementation evidence has been exercised in the relevant
  runtime, CI, or supported platform environment;
- `Deprecated` — retained for history but no longer the current direction.

A document may contain planned behavior while its status is `Proposed`. The
words “should,” “proposed,” and “planned” are intentional until implementation
and verification evidence exists.

## Source-of-truth rules

- `/docs` is authoritative for accepted project documentation.
- `/ideas` is authoritative for unresolved brainstorming and open questions.
- Accepted decisions must link back to the relevant idea or decision record.
- Do not keep conflicting copies of one decision; update the authoritative
  document and link from related material.
- The root README links to both documentation areas and must remain accurate.
- When implementation begins, update the relevant `/docs` document in the same
  change when behavior, privacy, or workflow changes.
- Never mark a feature `Implemented` or `Verified` without repository, runtime,
  CI, or platform evidence.

## How a proposal becomes verified

1. Record the unresolved question or alternative in `/ideas`.
2. Make a decision and link it to the affected `/docs` document or a decision
   record.
3. Implement the decision in the repository with tests or other appropriate
   checks.
4. Verify the behavior in the relevant runtime, CI, packaged artifact, or
   supported platform environment.
5. Update the document status and evidence date. Keep the distinction between
   a local change, committed or pushed change, merged change, released
   artifact, and verified live behavior.

## Official documentation

- [Documentation index](README.md)
- [Product requirements](product-requirements.md)
- [Architecture overview](architecture-overview.md)
- [Data, privacy, and portability](data-privacy-and-portability.md)
- [API pricing catalog](api-pricing.md)
- [Platform, packaging, and release](platform-packaging-and-release.md)
- [Versioning and update channels](versioning-and-update-channels.md)
- [UI, window, tray, and alerts](ui-window-tray-alerts.md)

## Planning material

- [Open questions](../ideas/00-open-questions.md)
- [Ideas index](../ideas/README.md)
