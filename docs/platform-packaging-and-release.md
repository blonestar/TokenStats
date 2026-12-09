Status: Implemented Linux AppImage update slice, verified Windows release-pipeline smoke path, and configured the required three-platform release gate; macOS clean-machine and distribution validation remain pending

Audience: maintainers, release engineers, platform testers, security reviewers, and contributors working on packaging

Source of truth: this document for target platforms, packaging, release, signing, and update policy; unresolved choices are tracked in ../ideas/00-open-questions.md

Last reviewed: 2026-09-15

# TokenStats platform, packaging, and release

This remains a release-engineering proposal with an implemented Fedora slice,
a Linux AppImage updater slice, and a configured Windows x64 NSIS release path.
The repository has a package manifest, version gate, Linux and Windows CI jobs,
a tag-driven three-platform draft-release workflow, and a manual macOS arm64
validation workflow. Linux and native macOS arm64 runs
have passed; the published internal `v0.1.0` release contains both platform
artifacts plus a combined checksum manifest, while published `v0.1.4` contains
the Linux AppImage, updater manifest, and checksum manifest. The Windows
workflow builds, installs, and launch-smoke-tests the NSIS installer on
`windows-2022`; CI run `34980761042` passed that packaged smoke path.
Clean-machine support and distribution evidence remain separate. The updater is wired to
the Stable GitHub feed for packaged Linux AppImages: automatic checks are
enabled at startup and every six hours by default, with enablement, startup,
and 1/6/12/24-hour interval controls in Settings. It downloads only after an
explicit user action and installs only after a separate install-and-restart
action. The published `v0.1.4` release exposes `latest-linux.yml`; future
releases must use the same publish path. RPM and the current macOS ZIP are not updater
targets. Signing configuration, clean-machine validation, and broader
distribution readiness remain open. The unpacked build starts and scans on the
current Fedora/KDE host, which is not clean-machine verification. Published
`v0.1.4` uses a stable local AppImage filename and keeps the existing click-to-
download/install/restart flow.

## Platform targets

### Initial targets

The implemented Fedora slice targets the current OS user's Codex, Claude Code,
and experimental GitHub Copilot data. The current follow-on platform direction
is:

- Fedora x64, with the exact supported Fedora versions to be named before a
  production-readiness claim;
- macOS arm64 as the first macOS target after the Fedora slice;
- macOS x64 later unless evidence requires it.

Ubuntu timing and exact OS versions remain open; they are not first-slice
support claims.

Windows x64 and macOS arm64 are now required release-pipeline preview targets.
The workflow produces a versioned NSIS installer and macOS ZIP, and runs
disposable packaged-launch validation on Windows and native Apple Silicon
runners. This does not make either platform a full support promise: clean
machine discovery, SQLite migration, tray behavior, signing, update recovery,
and exact supported OS versions remain unverified and stay subject to
[Q-026](../ideas/00-open-questions.md).

Platform support means more than an artifact that launches. It requires clean
machine evidence for discovery, SQLite, migrations, notifications, login
startup, tray activation, close-to-tray behavior, custom window controls,
high-DPI rendering, update verification, and recovery after interrupted work.

## Proposed Electron packaging

The current stack proposal is Electron + TypeScript + React/Vite with a native
SQLite binding in the main process. Packaging must build native modules for the
exact Electron runtime; success in the development server is not evidence that
the packaged app works.

The current packaging candidate is `electron-builder`, producing platform
artifacts from the appropriate operating-system runner. A Tauri alternative
remains possible if the required packaging spike demonstrates lower risk, but
the project must decide before the adapter layer and release workflow become
dependent on Electron assumptions.

## Artifacts

The proposed artifact set is:

| Platform | Candidate artifact | Release policy |
| --- | --- | --- |
| Fedora x64 | `.AppImage` | Primary Linux download and self-update candidate; published `v0.1.4` AppImage and checksum were verified by GitHub Actions. The installed local filename is stable: `TokenStats-linux-x86_64.AppImage`. |
| Fedora x64 | `.rpm` | System-installable target with desktop-menu registration; clean-machine install and package-manager update evidence remain pending. |
| macOS arm64 validation | ad-hoc-signed, unnotarized `.zip` | Published in internal `v0.1.0` after native workflow run `31606807111`; not production-ready distribution. |
| macOS arm64 Stable preview | versioned `.zip` installer artifact | Required in every new Stable release; the release job reuses native validation and uploads a checksum manifest. Developer ID signing, notarization, and clean-machine evidence remain pending. |
| macOS arm64 | `.dmg` | Requires signed/notarized production-ready distribution. |
| macOS x64 later | `.dmg` | Consider only after arm64 evidence or changed priority. |
| Windows x64 preview | versioned NSIS `.exe` installer | Windows CI run `34980761042` built, installed, and launch-smoke-tested it; clean-machine support, signing, and Windows updater behavior remain unverified. |

Release metadata and checksums must identify the version, platform, and
architecture. The AppImage's installed local filename is intentionally stable
so `electron-updater` replaces the same file and a desktop launcher remains
valid; the GitHub tag and `latest-linux.yml` still identify the release. Do not
rely on an unversioned `latest` file as the only download reference.

## electron-builder implementation and electron-updater

`electron-builder` is the pinned packaging dependency and is configured to
produce the Linux AppImage, Fedora RPM, Windows x64 NSIS installer, and internal
macOS arm64 ZIP validation artifact.
Target-specific file filters keep only the matching `better-sqlite3` prebuild in
each artifact (`linux-x64.node` for Fedora, `win32-x64.node` for Windows, and
`darwin-arm64.node` for macOS).
`electron-updater` is now a runtime dependency for the packaged Linux AppImage
path. The main process owns the updater, disables automatic download and
automatic install-on-quit, and exposes typed IPC state to the renderer. The
renderer and tray show the available/downloaded state; the first user action
starts download and the second action calls install-and-restart. The updater
does not run for development builds, Windows builds, RPM installs without an
AppImage runtime, or the current macOS ZIP validation artifact. The main
process updates an existing
user AppImage launcher on the updater's `appimage-filename-updated` event and,
at startup, only when the AppImage the launcher starts no longer exists; RPM
desktop integration remains package manager-owned.

Electron's built-in [`autoUpdater`](https://www.electronjs.org/docs/latest/api/auto-updater/)
documents macOS and Windows support and does not provide a built-in Linux
auto-update path. The current implementation is the scoped
`electron-updater`/AppImage feed spike; package-manager fallbacks, artifact
signing/verification, and channel separation remain follow-on work. See the
[electron-updater documentation](https://www.electron.build/electron-updater.html)
and [electron-builder AppImage update guidance](https://www.electron.build/appimage/).

The updater must not be treated as safe merely because a download completed. The
electron-builder manifest provides the feed checksum used by the updater; this
does not establish publisher identity or signing. The current controller blocks
installation while a scan or reset is active. Migration backup coordination,
signed artifacts, interrupted-install recovery, and clean-machine update
evidence remain follow-on requirements.

## Fedora RPM installation

`pnpm package:linux:rpm` builds a versioned RPM with the standard
electron-builder desktop entry and packaged TokenStats icons. Installing it
through Fedora's package manager is the normal system integration path:

```bash
sudo dnf install ./dist/TokenStats-0.1.4-linux-x86_64.rpm
```

The launcher is placed in the desktop application menu under the `Utility`
category and uses the TokenStats icon. The package does not enable login
autostart; that is a separate user-controlled behavior. Removal is handled by
the package manager:

```bash
sudo dnf remove tokenstats
```

The AppImage remains a portable download and is not treated as a system
installation by this project. A packaged AppImage should nevertheless be kept
at a persistent writable local path, with the stable filename documented above,
when using its self-update flow.

## Signing and notarization

The current release policy proposal is:

- a private Fedora implementation may use unsigned artifacts only when the
  release notes clearly say so; the macOS arm64 validation artifact is instead
  ad-hoc-signed and unnotarized, for internal-only validation;
- a public Stable release should be signed for each platform where signing is
  expected by the OS and updater;
- macOS production-ready distribution requires Developer ID signing and
  notarization and stapling, with evidence from a packaged build rather than a
  development run;
- Windows production-ready distribution requires appropriate code signing and
  stable application identity before claiming reliable installer notifications
  or updates;
- Linux artifacts should provide checksums and, when the selected distribution
  path supports it, verifiable signing/provenance;
- signing credentials belong in a protected GitHub release environment and
  never in pull-request jobs, repository files, or user exports.

`v0.1.x` is not a public release promise. It remains an internal/private build
until the maintainer decides there is enough visible product value to move to
`v0.2.0`. The exact signing threshold for a later public or production-ready
release remains open in [Q-023](../ideas/00-open-questions.md).

## Current macOS arm64 validation path

`pnpm package:mac:arm64` is a macOS-only command that generates
`assets/icons/TokenStats.icns` from committed PNG icon sources, builds the app,
and creates the ad-hoc-signed, unnotarized
`dist/TokenStats-<version>-mac-arm64.zip` artifact with publishing disabled.
`.github/workflows/macos-arm64-validation.yml` is manual-only, uses the native
Apple Silicon `macos-15` runner, and uploads that ZIP with a `SHA256SUMS.txt`
manifest. Run `31606807111` passed on GitHub, and its ZIP was uploaded to the
published `v0.1.0` release alongside the Linux AppImage.

Before upload, the workflow asserts an arm64 host; checks the arm64 main
executable and every packaged `.node` module, including the target
`better-sqlite3` `darwin-arm64.node` prebuild; verifies the strict, deep ad-hoc
code signature; and launches the app with a temporary isolated user-data
directory until the TokenStats renderer appears through a local DevTools
endpoint. It does not scan source data or use a real application-data
directory. The checksum manifest is generated and checked inside `dist/`, so
its entries are bare artifact filenames.

This ad-hoc-signed, unnotarized artifact is internal-only. The native Apple
Silicon workflow has passed, but public macOS distribution remains unready and
requires Developer ID signing, hardened runtime, notarization, stapling, and a
clean-machine Gatekeeper gate.

## GitHub Actions implementation status

The repository contains `ci.yml`, `release.yml`, and the manual macOS arm64
validation workflow. Linux CI run `31601607793`, the tag-driven `v0.1.0`
release run `31601644690`, and macOS arm64 run `31606807111` passed on GitHub;
the resulting release is published with Linux and macOS artifacts. Successful
workflow runs still do not substitute for clean-machine evidence.

### `ci.yml`

Run on pull requests and pushes to `main`:

- install from a committed lockfile;
- run the current Vitest suite and typecheck;
- build the Electron application and Linux AppImage.

### Future preview build workflow

No separate `build.yml` exists yet. The current CI workflow already runs a
Windows x64 package and disposable packaged-launch smoke test. A future preview
workflow may still:

- build on the appropriate OS/architecture matrix;
- keep preview artifacts separate from Stable releases;
- upload artifacts and a checksum manifest;
- run clean-machine or disposable-runner smoke checks where feasible.

### `release.yml`

The current tag-driven flow, verified by the published `v0.1.4` run
(`34857918122`), is:

1. A maintainer creates and pushes a `vA.B.C` tag.
2. The workflow verifies that the tag exactly matches `package.json`.
3. Linux tests and typecheck run, then `package:linux:release` publishes the
   AppImage and `latest-linux.yml` into a draft GitHub Release.
   The AppImage manifest uses `TokenStats-linux-x86_64.AppImage`; RPM artifact
   names remain versioned.
4. After the Linux draft exists, the Windows release job runs on `windows-2022`,
   validates the tag again, runs `package:win:release`, verifies `latest.yml`,
   installs and launches the packaged NSIS app, and uploads the versioned
   Windows installer and a Windows checksum manifest to the same draft release.
5. The macOS release job runs on native `macos-15` arm64, packages and validates
   the macOS ZIP, and uploads it with `SHA256SUMS-mac-arm64.txt` to the same draft release.
6. The Linux workflow creates and verifies a SHA-256 manifest and uploads it to the
   same draft release.
7. The final `release-ready` job fails unless Linux, Windows, and macOS arm64
   artifacts plus their metadata/checksum files are all present. It runs
   without a checkout, so it sets `GH_REPO`, and it needs `contents: write`
   because GitHub lists draft releases only to tokens with push access. It
   reads the release and does not modify it.
8. A maintainer reviews the artifacts, notes, channel, and evidence.
9. The release is published manually; only then should the Stable feed expose
   it to the updater.

Ubuntu-specific packaging, Windows/macOS clean-machine support, SBOM/provenance,
production signing, and Windows/macOS updater validation remain separate
follow-up work. The manual macOS arm64 validation workflow remains available in
addition to the automated three-platform tag-release job.

Release jobs should start with read-only permissions and grant write access only
to the narrow job that creates or publishes the release. Third-party Actions
should be pinned to full commit SHAs after their source is reviewed. Use a
protected `release` environment with required approval for signing or
publishing credentials. These proposed controls follow the GitHub guidance on
[workflow artifacts](https://docs.github.com/en/actions/concepts/workflows-and-actions/workflow-artifacts),
[secure use](https://docs.github.com/en/actions/reference/security/secure-use),
and [environment protection](https://docs.github.com/en/actions/reference/workflows-and-actions/deployments-and-environments).

## Checksums, SBOM, and provenance

Each release should publish:

- one artifact per supported platform and architecture;
- a SHA-256 manifest with stable filenames;
- release notes listing known adapter, data, platform, and update limitations;
- an SBOM when the build system can produce one reliably;
- build provenance or artifact attestations when the GitHub workflow supports
  them;
- the commit/tag and relevant application/schema version.

Checksums establish integrity after download; they do not by themselves prove
who built an artifact. Signing and provenance should be documented separately.

## Update checks and user-controlled installation

The implemented default and user controls are:

- check at startup and every six hours while the app is running by default;
- allow automatic checks, startup checks, and the 1/6/12/24-hour interval to be
  changed in Settings;
- provide `Check now` in Settings;
- never download automatically by default;
- show a visible `Update available — vA.B.C` action with channel, release
  notes, and artifact size;
- require the user to start download/install through that visible action;
- show progress and verification state;
- never silently restart the app.

Stable and Nightly channel behavior is specified in
[versioning and update channels](versioning-and-update-channels.md). Nightly
should use a separate application-data profile by default.

## Download, verify, install, and restart flow

The proposed sequence is:

1. The selected-channel checker finds a compatible release.
2. The main window, Settings, and tray expose the same update state.
3. The user clicks the visible update action.
4. TokenStats downloads the selected artifact with progress and prevents
   conflicting update actions.
5. The app verifies the checksum and signature when available.
6. Active import/export work finishes before installation can continue; a scan
   may finish or pause safely.
7. If a migration is expected, the app creates and validates a recoverable
   database backup.
8. The app asks for or receives the explicit `Install and restart` action.
9. The app gracefully closes windows and background work.
10. The platform updater installs the artifact and restarts TokenStats.
11. The new process validates the data profile and runs migrations before
    ingestion.
12. The app records success or failure and leaves the prior release/data
    available for recovery if any step fails.

If a platform requires a second confirmation, it must clearly say that the
restart will install the already verified update. A failed download or
verification must not make the current installation unusable.

## Rollback behavior

Rollback means reinstalling a known previous application artifact while
preserving the application-data database. It does not mean automatically
downgrading the schema. Before channel changes or risky migrations, the user
should be offered a `.tokenstats` export and shown which profile is active.

If a migration cannot be safely reversed, recovery uses the pre-migration
backup or logical archive in a compatible application version. Update failure
must preserve source files, harness settings, API credentials, and local usage
data.

## Release acceptance checklist

Before calling a release artifact verified, maintainers must have evidence that:

- every promised artifact exists with a versioned name and checksum;
- each artifact starts on a clean target environment;
- an existing supported database opens and migrates without event loss;
- adapter fixtures, deduplication, and export/import tests pass;
- source paths, permissions, Unicode, spaces, and symlinks behave as expected;
- notifications, login startup, tray activation, close-to-tray, and explicit
  exit are tested on each promised platform;
- frameless controls and opaque transparency fallback are usable and accessible;
- update verification, backup, restart, failure, and recovery paths are tested;
- release notes state what remains proposed, unsupported, or unverified.

## Open decisions

The current channel and v0.1 posture are already decided for this
documentation phase: `v0.1.x` is internal/private (Q-003), and Stable/Nightly
are the required channels with explicit user-controlled installation (Q-021).
The remaining platform and release questions are:

- exact Fedora/macOS support versions, macOS x64 timing, Ubuntu timing, and
  Windows timing (Q-026);
- Linux AppImage versus RPM/DEB defaults and update fallback;
- the exact check cadence and restart details during implementation;
- whether automatic updates may ever be enabled by default after the private
  preview.
