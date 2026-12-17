# 11 — Remote pricing catalog delivery

> **Status: proposal, not implemented.** Nothing in this document exists in the
> application, the workflows, or GitHub Pages yet. The accepted pricing rules
> remain in [`../docs/api-pricing.md`](../docs/api-pricing.md); the related
> accepted decision is Q-007 in [`00-open-questions.md`](./00-open-questions.md).
> This note proposes how to deliver the reviewed catalog to installed apps
> without an application release. It needs a maintainer decision before any
> phase below starts.

Date: 2026-12-14

## Problem

`pricing/api-pricing.json` is imported by `src/main/pricing.ts` and bundled into
the application at build time. Every price change therefore needs a pull
request, a version bump, a `CHANGELOG.md` section, and a three-platform Stable
release (most recently `chore: add GPT-6.3 Astra API pricing`, PR #61 and
`v0.1.23`). Nine of the 56 merged pull requests so far were catalog updates
(PRs #23, #27, #28, #30, #31, #33, #34, #39, and #61). Users of
the RPM, Windows, and macOS builds, which have no updater, never receive a
price change unless they reinstall.

The catalog is already data, not code: 19 immutable snapshots, a JSON Schema,
selection by exact source/model and `effectiveFrom`, and query-time estimates.
Estimates are recomputed on every dashboard query, so a new catalog would take
effect on the next query without touching stored usage. The missing parts are
a trusted publishing path and a safe consumer in the main process.

## Recommendation in one paragraph

Keep the reviewed pull request as the only way a price enters the catalog. A
daily **watch** workflow detects that an official pricing page changed and
opens a review pull request; it never writes rates. After a human merges a
pricing change to `main`, a **publish** workflow validates the catalog, checks
that it only appends to the last published catalog, wraps it in a signed feed
envelope with a monotonic sequence number, and deploys it to GitHub Pages under
a format-versioned path. The app downloads the feed in the main process at
startup and once a day with `If-None-Match`, verifies an Ed25519 signature
against a public key built into the app, validates it, rejects anything that
is not a strict superset of the catalog it already uses, caches it under
`userData`, and falls back to the bundled catalog. A Settings toggle (on by
default, like update checks) controls the request, which carries no
identifiers and no usage data.

## 1. How the daily workflow gets prices

### Recommendation: detect changes automatically, keep rates human-reviewed

Split the work into two workflows with different trust levels.

**`pricing-watch.yml` (scheduled daily, plus `workflow_dispatch`)**

1. Collects the unique official source URLs from the catalog (`sources[].url`
   of the latest snapshot of each provider: the OpenAI pricing page, the
   Anthropic pricing page, and the GitHub Copilot models and pricing page).
2. Downloads each page with a plain HTTP client, strips markup, scripts, and
   navigation, and normalizes whitespace into a stable text form.
3. Compares that text with the copy committed in `pricing/watch/<page>.txt`.
4. If any text differs, opens (or updates) a single pull request on the branch
   `pricing-watch/<date>` that updates only the `pricing/watch/*.txt` files.
   The pull request body shows the text diff and lists the catalog models whose
   source page changed. It is labeled `pricing-review` and touches no rates.
5. If nothing changed, it does nothing. A failed fetch opens or updates one
   issue labeled `pricing-watch-failed` instead of failing silently.

The maintainer, or an agent in a separate pricing thread following the
existing pricing workflow, then adds the new snapshot to that same pull
request: new `id`, `verifiedAt`, `effectiveFrom`, `sources` with `retrievedAt`,
and the `docs/api-pricing.md` section. CI runs the existing schema and pricing
tests plus the new append-only check (section 2). A human merges. The merge is
the review gate; nothing is published before it.

A pull request whose only change is `pricing/watch/*.txt` (a page changed in
a way that does not affect any rate, such as a layout or wording change) can be
merged as is to acknowledge it. It does not publish a new feed because the
catalog bytes did not change.

**`pricing-publish.yml` (on push to `main` that changes `pricing/**`, plus
`workflow_dispatch`)** builds, signs, and deploys the feed. Section 3 covers the
details.

### Rejected: fully automatic publishing

Scraping provider pages and writing rates without review would publish
whatever a page layout change, an A/B test, a regional variant, or a parser bug
produces, to every installed app within a day. The catalog's value is its
reviewed provenance (exact `matchIds`, `effectiveFrom`, promotion ends, tier
thresholds, cache-write durations). Past snapshots show how often a human
judgment was needed: the Sonnet 5.5 cache-hit correction, the GPT-5.6 Sol and
Gemini 4 promotion ends, display-name-only Copilot models, and the choice to
leave `codex-auto-review` unpriced. Q-007 already rejects unreviewed and
AI-derived prices.

### Rejected for now: the workflow proposes rates

A deterministic parser for each provider's price table could pre-fill a draft
snapshot in the watch pull request. It is optional later work (phase 5). It
must stay a suggestion inside a review pull request, never a direct publish,
and must not be an LLM call inside the workflow, because the result would not
be reproducible.

### Risk: provider pages block or render client-side

Some pages may be rendered by JavaScript or refuse automated clients. Then the
normalized text is empty or unstable. The watch workflow treats an empty or
suspiciously short page as a fetch failure (issue, not pull request). If one
provider cannot be watched reliably, its page stays on the manual review
schedule used today; the publish path does not depend on the watch path.

## 2. Hosting and format

### Repository and Pages facts (checked 2026-12-14)

- `gh repo view` reports `blonestar/TokenStats` as **public**.
- `GET repos/blonestar/TokenStats/pages` returns 404: **Pages is not enabled**.
  Enabling it with the "GitHub Actions" build source is a one-time repository
  setting (phase 2).
- Pages for a public repository is free and public. The published catalog
  contains only public list prices and source URLs, so public hosting reveals
  nothing new; the catalog is already public in the repository.

### Recommendation: GitHub Pages, deployed by the publish workflow

Stable URLs, one directory per feed format version:

```text
https://blonestar.github.io/TokenStats/pricing/v1/feed.json
https://blonestar.github.io/TokenStats/pricing/v1/feed.json.sig
```

The app contains only the URL for the feed format it understands. A future
format 2 is published at `/pricing/v2/` next to `/pricing/v1/`, so older apps
keep receiving updates that they can read for as long as the project chooses
to publish format 1 (see section 6).

If the project later uses a custom domain, it must keep serving these paths or
redirect them; Electron's `net.fetch` follows HTTPS redirects. The app should
refuse a redirect that leaves HTTPS.

### Feed envelope

The published file wraps the existing catalog unchanged, so `pricing/api-pricing.json`
and its schema keep their meaning:

```json
{
  "format": "tokenstats-pricing-feed",
  "formatVersion": 1,
  "sequence": 42,
  "publishedAt": "2026-12-15T06:12:09Z",
  "catalogFormatVersion": 1,
  "catalogSha256": "…",
  "notes": [
    { "sequence": 42, "date": "2026-12-15", "text": "Added GPT-6.3 Astra for Codex and Copilot." }
  ],
  "catalog": { "format": "tokenstats-api-pricing", "formatVersion": 1, "snapshots": [ … ] }
}
```

- `sequence` is a positive integer that increases by one with each published
  catalog change. It is the only ordering the app trusts; dates are for
  display. The current value is committed in `pricing/feed.json` (sequence and
  notes) so the bundled catalog in a release also has a sequence, and CI
  requires the sequence to increase whenever `api-pricing.json` changes.
- `formatVersion` of the envelope and `catalogFormatVersion` are both checked.
  An app accepts only the exact versions it implements. A feed with a higher
  version is rejected without parsing further, and the app keeps what it has.
  Because format versions live in separate URL paths, this rejection should
  only happen if the paths are misconfigured.
- `notes` holds the user-facing text that today goes into the `Pricing`
  section of `CHANGELOG.md` (section 6). The feed keeps the last 20 notes.
- A `minimumAppVersion` field is deliberately left out. A change that an older
  app cannot apply correctly is a format change and gets a new format version
  and path. This avoids a second compatibility mechanism.

Size: the catalog is 93 KB today (about 10 KB compressed). A daily conditional
request is negligible for both the user and Pages bandwidth limits.

### Rejected: raw file on a branch (`raw.githubusercontent.com`)

It needs no setup and also supports ETags. It was rejected because the URL is
tied to a branch and file path, so renaming the file or restructuring the
repository silently breaks every installed app; it publishes whatever is on
the branch at that moment, including a commit pushed without the publish
workflow; and GitHub does not offer it as a hosting product, so rate limits
and caching behavior can change without notice.

### Rejected: GitHub release asset

A pricing-only release would become the "latest" release. `electron-updater`
reads the latest GitHub release to decide whether an update exists, so a
pricing release without `latest-linux.yml` would break or confuse update checks
for AppImage and Windows users. A permanent release with a replaced asset
avoids that, but mutable release assets are harder to audit than a Pages
deployment, which records every deployment with its commit.

### Rejected: a separate pricing repository

It would isolate pricing permissions, but it splits the schema, the tests, and
the catalog from the code that interprets them. The append-only and sequence
checks are simpler in one repository. It can be revisited if outside
contributors start maintaining prices.

## 3. Integrity

### Recommendation: Ed25519 detached signature, public key in the app

HTTPS proves that the bytes came from GitHub Pages. It does not prove that the
project published them. A compromised Pages deployment, a mistaken manual
deployment, or a malicious workflow change on a branch could otherwise push
prices to every installed app.

- The publish workflow signs the exact bytes of `feed.json` with an Ed25519
  private key and publishes the base64 signature as `feed.json.sig` with a
  `keyId`.
- The private key exists only as a secret of a GitHub environment named
  `pricing-publish`, restricted to the `main` branch and, if the maintainer
  agrees, requiring a manual approval per deployment.
- The app embeds one or two public keys (current and next) with their `keyId`.
  Node's built-in `crypto.verify(null, data, publicKey, signature)` verifies
  Ed25519 without a new dependency.
- The app verifies the signature over the raw bytes **before** parsing JSON.
  A missing, unknown-key, or invalid signature rejects the download.
- The app also refuses any feed whose `sequence` is not greater than the
  sequence it already uses. A replayed older signed feed is therefore rejected
  (rollback protection), and a signature alone cannot downgrade prices.

Key rotation: ship the next public key in a release, then switch signing.
Key loss: the app keeps its cached or bundled catalog; a release with a new key
restores updates. Key leak: remove the key in a release; until users update,
an attacker with the key could still only publish a catalog that passes the
superset check below, which keeps every bundled snapshot unchanged.

Signing is cheap and deterministic, so the honest limit should be stated
too: an attacker who controls the maintainer's GitHub account can also ship an
application release through the updater. The signature narrows the attack to
"steal the signing secret and pass the superset check", which is still worth
it because it costs about a day of work and no dependency.

### Rejected: HTTPS only

Simpler, but any write access to the Pages deployment becomes direct control
of prices shown to every user, with no rollback protection.

### Rejected: Sigstore or GitHub artifact attestations

They give strong provenance tied to the workflow identity, but verifying them
in the app needs a much larger verifier and an online transparency-log or
bundle check. That is disproportionate for a 93 KB data file.

## 4. App side (main process only)

### New module

`src/main/pricing-catalog.ts` owns the active catalog. `pricing.ts` stops
importing the JSON directly and reads the catalog through it. The renderer
never fetches anything; it only receives catalog metadata over IPC.

```ts
type ActiveCatalog = {
  catalog: PricingCatalog
  sequence: number
  origin: 'bundled' | 'downloaded'
  publishedAt: string | null
  notes: PricingNote[]
}
```

### Startup

1. Load the bundled catalog and its `pricing/feed.json` sequence.
2. Load `userData/pricing/feed.json` and `feed.json.sig` if they exist. Verify
   the signature and validate them exactly as a fresh download. Use the cached
   feed only if its sequence is greater than the bundled sequence and it is a
   superset of the bundled catalog. Otherwise delete the cache. This keeps the
   app from ever going older than its own bundled catalog, for example after an
   app update ships a newer catalog than the cached one.
3. Start dashboard queries immediately with whichever catalog won. The network
   is never on the startup path.

### Fetch schedule

- First check about 30 seconds after startup (after the startup scan begins,
  so it never delays the first dashboard), then every 24 hours while the app
  runs, plus a "Check for price updates" button in Settings.
- `net.fetch` with `If-None-Match` from the stored ETag. A `304` only updates
  `lastCheckedAt`. Network errors and HTTP errors are stored as state
  (`errorLabel()`-style codes only) and retried at the next interval; they are
  never shown as scan failures.
- Response size limit: 2 MB. Timeout: 20 seconds.
- `credentials: 'omit'`, no query string, no custom headers beyond
  `If-None-Match`.

### Validation (in this order, any failure keeps the current catalog)

1. Signature over raw bytes with a known `keyId`.
2. JSON parse, envelope `format`/`formatVersion`, `catalogFormatVersion`.
3. `catalogSha256` matches the serialized catalog.
4. JSON Schema validation of the catalog. `ajv` is a dev dependency today, so
   compile the schema at build time with Ajv's standalone code generation; the
   app ships the generated validator, not Ajv.
5. Semantic checks that the schema cannot express, shared with CI:
   non-overlapping tiers, unique snapshot IDs, `effectiveFrom` not after
   `verifiedAt` unless explicitly allowed, currency `USD`, unit `tokens`.
6. Monotonic `sequence` greater than the active one.
7. Superset rule: every snapshot of the active catalog appears in the new one
   with the same `id` and deep-equal content. New snapshots may be added;
   none may be removed or changed. This turns "older snapshots are immutable"
   from a convention into an enforced property on every installed app.

### Applying a new catalog

1. Write `feed.json`, `feed.json.sig`, and `state.json` (ETag, sequence,
   `lastCheckedAt`, last error code) to `userData/pricing/` with
   write-to-temp-then-rename.
2. Swap the active catalog atomically and clear the `snapshotSelections` cache
   in `pricing.ts`, which today assumes the catalog never changes.
3. Send the existing `tokenstats:dataChanged` event so the renderer reloads the
   dashboard, and refresh the tray tooltip. Stored usage is not touched;
   estimates are already computed at query time.

Concurrency: the scan worker does not price events, so only the main process
needs the new catalog. If pricing moves into the worker later, the worker must
receive the catalog by message, not read the file itself.

### UI

- Settings gets a **Pricing** section: the toggle, the active catalog
  ("Downloaded price list #42, published 2026-12-15" or "Built into
  TokenStats 0.1.24, price list #40"), last check time and result, a
  "Check now" button, and the recent `notes`.
- The dashboard cost tooltip keeps its per-provider "Pricing checked" dates and
  adds one line with the catalog sequence and origin.
- The problem report adds the active catalog sequence, origin, last check
  result code, and whether the toggle is on. No URLs beyond the fixed feed URL
  and no response bodies.

### Effect on historical estimates

A downloaded catalog changes estimates for past periods only in the ways a
release can already change them today: a new snapshot with `effectiveFrom:
null` or an early date can price previously unpriced events or replace a
snapshot with an older `verifiedAt`. The superset rule prevents silent edits of
existing snapshots. Pricing reviewers should keep setting `effectiveFrom`
whenever a provider changes a price on a known date.

## 5. Privacy and local-first behavior

- **Toggle**: "Download price updates", in Settings → Pricing, **on by
  default**. This matches the automatic update check, which is also on by
  default and documented. It is a separate toggle because the two requests
  have different purposes and because RPM, Windows, and macOS builds have no
  updater but can still use price updates. Off means the app never contacts
  the feed and uses the cached or bundled catalog. The maintainer may prefer
  off by default; that only changes the default value.
- **Request content**: one HTTPS `GET` of a fixed URL with no query string, no
  cookies, no identifiers, no app settings, and no usage data. GitHub receives
  normal network metadata: IP address, Electron's user agent (which includes
  the app and Electron version and OS), and the time of the request. The
  ETag sent back is the one Pages issued for the public file and cannot
  identify a user. This matches the existing updater disclosure in
  `docs/data-privacy-and-portability.md`, which must get a "Price update
  connectivity" section in phase 3.
- **Local-first**: scanning, dashboards, and estimates never wait for the
  network. Offline, the app uses the cache or the bundled catalog. Q-007's
  rule that offline import must not depend on fetching prices still holds.
- **Unpackaged development builds** do not fetch unless an environment
  variable enables it, so tests and `pnpm dev` stay offline by default. A test
  URL override must still require a valid signature.

## 6. What still needs an app release, and changelogs

### Data-only changes (no release once phase 3 ships)

- New snapshots for existing sources: new models, new `matchIds`, price
  changes, promotion ends with `effectiveFrom`, corrections.
- First prices for an existing source that has none, such as Antigravity CLI,
  as long as its token fields already map to version 1 rates.
- New tiers with the existing input-token bounds.

### Changes that need a release

- Any change to the catalog schema or its meaning: a new rate field (for
  example OpenAI's 12-hour cache-write rate), a tier based on something other
  than input tokens, a multiplier such as fast mode or regional uplift,
  non-USD currencies, or a new matching rule. These get a new catalog format
  version and a new feed path (`/pricing/v2/`).
- New sources or parser changes, because `sourceIds` must match a registered
  provider.
- Changes in how the app interprets rates, such as the supplemental-event tier
  rule in `pricing.ts`.
- New public keys or a new feed URL.

When a format 2 exists, the publish workflow should keep publishing format 1
as well for at least two Stable releases, built from the snapshots that format
1 can express. After that, `/pricing/v1/` is frozen at its last sequence and
older apps keep working with it.

### Changelogs

- `CHANGELOG.md` stays the changelog of app releases. A pricing-only change no
  longer bumps `package.json` and no longer adds a `CHANGELOG.md` section, so
  `tests/changelog.test.ts` is unaffected.
- Pricing notes move to `pricing/feed.json` (`notes`, one per sequence) and are
  published in the feed. CI requires a note for every new sequence.
- The in-app Changelog section shows the installed version's release notes as
  today, plus a "Price updates" group rendered from the active catalog's
  notes, so the user sees price changes they received without a release.
- A release that bundles a newer catalog says so in its `Pricing` section in
  one line ("Includes price list #45") instead of repeating every price note.
- `docs/api-pricing.md` keeps its per-review sections; the review pull request
  still updates it.

## Risks

| Risk | Mitigation |
| --- | --- |
| A wrong price reaches every user within a day. | Human-reviewed merge, schema and semantic checks in CI and in the app, optional manual approval on the `pricing-publish` environment, and a fast correction path: a corrected snapshot in a new sequence. |
| Signing key leaks or is lost. | Environment-scoped secret, two embedded keys for rotation, superset and sequence checks limit what a leaked key can do, bundled catalog as fallback. |
| Pages is down, blocked by a corporate proxy, or slow. | Cache and bundled fallback; failures are state, not errors; no startup dependency. |
| A published feed violates the superset rule by mistake. | The publish workflow downloads the live feed and runs the same superset check before deploying; apps reject it anyway. |
| Users notice a request they did not expect from a local-first app. | Toggle, privacy documentation, problem-report field, and Settings text stating what is sent. |
| Older apps stop receiving prices after a format change. | Separate URL per format version and a defined overlap period. |
| The watch workflow produces noisy pull requests. | Normalized text, one open pull request at a time, and a quick "acknowledge" merge; if a page stays noisy, narrow the extracted section. |
| Historical estimates change after a download. | Same rule as releases today; the superset rule forbids edits to existing snapshots; the UI shows which price list is active. |
| The existing `snapshotSelections` cache serves stale prices. | Clear it in the same function that swaps the catalog; test it. |

## Phased plan

Each phase ends in a verifiable state and can stop there.

1. **Runtime catalog in the app (release).** Add `pricing/feed.json` with
   `sequence` and `notes`; move catalog loading into `pricing-catalog.ts`;
   make `pricing.ts` read the active catalog and clear its cache on change;
   ship the build-time standalone validator; implement and test the superset
   and semantic checks; show the catalog origin and sequence in the tooltip.
   No network yet. Tests: superset accept/reject, cache invalidation,
   validation failures fall back to bundled.
2. **Publishing pipeline (no release).** Generate the Ed25519 key pair; create
   the `pricing-publish` environment and secret; enable Pages with the Actions
   source; add `pricing-publish.yml` (validate, superset check against the live
   feed, sequence check, sign, deploy); add a CI check that a catalog change
   increases the sequence and adds a note. Publish sequence 1 and verify it
   with a small `scripts/verify-pricing-feed` command.
3. **Fetcher and Settings (release).** Add the fetch schedule, ETag, size and
   time limits, signature verification, cache under `userData/pricing/`,
   Settings → Pricing, problem-report fields, the changelog "Price updates"
   group, and the privacy documentation. Verify end to end on the Fedora host:
   publish a test sequence and watch a packaged AppImage and the RPM pick it
   up without a release.
4. **Watch workflow (no release).** Add `pricing-watch.yml` and the
   `pricing/watch/*.txt` baselines. Run it manually first, then on a daily
   schedule.
5. **Optional later work.** Deterministic per-provider table extraction that
   pre-fills a draft snapshot inside the watch pull request; a format 2 with
   the 12-hour cache-write rate.
6. **Promotion to documentation.** After phase 3 is verified, move the
   accepted parts into `docs/api-pricing.md`,
   `docs/data-privacy-and-portability.md`, and
   `docs/platform-packaging-and-release.md`, update `AGENTS.md`, update Q-007,
   and mark this note as superseded.

## Decisions for the maintainer

1. Approve review-gated publishing (watch opens pull requests, publish only
   after merge), or ask for a different gate.
2. Default of the "Download price updates" toggle: on (recommended, like update
   checks) or off.
3. Whether the `pricing-publish` environment requires a manual approval for
   each deployment in addition to the pull request merge.
4. Whether to sign the feed (recommended) or start with HTTPS only.
