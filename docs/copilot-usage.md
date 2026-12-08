# GitHub Copilot CLI usage ingestion

Status: Implemented adapter with synthetic fixture coverage and a read-only
reconciliation against one Fedora host's Copilot CLI data (CLI 1.0.48 to
1.0.109)

Audience: TokenStats contributors maintaining the Copilot provider

TokenStats reads Copilot CLI usage without user setup. The Copilot CLI and the
VS Code Copilot agent write `events.jsonl` under
`${COPILOT_HOME:-~/.copilot}/session-state/<session>/`, and the CLI also keeps
a SQLite session store at `${COPILOT_HOME:-~/.copilot}/session-store.db`. The
parser version is `copilot-events-v4`.

## Usage views

Each session has up to three views of its usage. TokenStats selects exactly
one and never adds views together.

| View | Source | CLI versions observed |
|---|---|---|
| Per-request records | `session.usage_record` events in `events.jsonl` | 1.0.101 and later |
| Per-request store rows | `assistant_usage_events` in `session-store.db` | 1.0.69 and later |
| Cumulative snapshot | latest `session.shutdown`, or a `session.usage_checkpoint` with model metrics, plus output-only `assistant.message` tokens written after it | all; output-only messages before 1.0.101 |

The view that covers the most input and output tokens wins. On a tie, the
order above applies. This covers these cases:

- An active or crashed session on a current CLI uses its per-request records.
- A crashed or resumed session on an older CLI uses the store rows, which also
  include compaction and resumed requests that the shutdown snapshot omits.
- A session that started on an older CLI and was resumed on a newer one uses
  whichever view is complete.

Only a session from a CLI before 1.0.101 with no store rows and no snapshot
keeps input and cache fields unknown. The source then reports
`session-state fallback`; otherwise it reports `healthy`.

## Field mapping

Copilot input counts include cache reads and writes, and output includes
reasoning, which matches the canonical inclusive-input model.

| Canonical field | Usage record (`data.usage`) and snapshot `usage` | Store column |
|---|---|---|
| `inputTokens` | `inputTokens` | `input_tokens` |
| `cachedInputTokens` | `cacheReadTokens` | `cache_read_tokens` |
| `cacheWriteInputTokens` | `cacheWriteTokens` | `cache_write_tokens` |
| `outputTokens` | `outputTokens` | `output_tokens` |
| `reasoningOutputTokens` | `reasoningTokens` | `reasoning_tokens` |
| `occurredAt` | event `timestamp` | `created_at` (UTC) |

Records whose cache reads plus writes exceed input, or whose reasoning exceeds
output, are rejected with a warning. A usage record whose
`accounting.sourceSessionId` names a different session is skipped.

## Identity and incremental scans

- Usage record: hash of the session ID and `accounting.usageId`, falling back
  to the event ID.
- Store row: hash of the session ID and the row ID.
- Snapshot: hash of the session ID and model, so a newer snapshot replaces an
  older one.

All rows of a session are written under `<session>/events.jsonl`, and each scan
replaces that session's rows with the selected view. A session is reparsed when
its `events.jsonl` size or its store row count or last row ID changes.

## Privacy

The session store also contains conversation text, checkpoints, and a search
index. TokenStats opens it read-only and selects only the session ID, model,
timestamp, and token columns of `assistant_usage_events`. A missing, locked,
corrupt, or differently shaped store is skipped with at most one warning.
Usage-record fields other than model, timestamp, identifiers, and token counts,
such as reasoning summaries and premium-request costs, are not stored.

## Known gaps

- Resume, compaction, subagent, and forked sessions in the per-request record
  era have not been observed on a real host.
- CLI versions 1.0.80 to 1.0.100 have no usage sample.
- Sessions present only in the store, without a session-state folder, are not
  imported.
- Windows and macOS paths and store locking have not been validated on those
  platforms.
