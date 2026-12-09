# Codex usage ingestion

Status: Implemented adapter with synthetic fixture coverage and a read-only
reconciliation against one Fedora host's Codex data (1,771 rollout threads)

Audience: TokenStats contributors maintaining the Codex provider

TokenStats reads Codex rollouts from `${CODEX_HOME:-~/.codex}/sessions/` and
`${CODEX_HOME:-~/.codex}/archived_sessions/`. A relative `CODEX_HOME` is
ignored, as for the other providers. The parser version is `codex-jsonl-v4`.
It reads only record types, token numbers, ordinals, timestamps, thread and
response IDs, and model names. It never stores prompt, response, tool, or path
content.

## Usage records

A rollout can hold two kinds of usage line:

| Line | Fields read | Notes |
| --- | --- | --- |
| `token_usage_record` (top level) | `usage`, `thread_id`, `response_id`, `model` (rare), `ordinal` | Written from 2026-09-03 on, also into older resumed threads. One record per model request; `response_id` is unique. |
| `event_msg` with `token_count` | `info.total_token_usage`, `info.last_token_usage`, `ordinal` | Written by all CLI versions. `info: null` lines carry only rate limits and are ignored. |

Input includes `cached_input_tokens` and output includes
`reasoning_output_tokens`; TokenStats stores the fields as reported.

## Source precedence

The parser decides per line:

1. It imports every `token_usage_record`. The event ID is
   `sha256('codex', thread_id, response_id)`.
2. It imports a `token_count` only when `total_token_usage` changed since the
   previous `token_count` and no record written after the previous
   `token_count` has the same usage. The event ID is
   `sha256('codex', lineage root thread ID, total usage, last usage)`.
3. It skips fork history. A subagent fork's `session_meta` has
   `subagent_history_start_ordinal`; lines with an ordinal at or below it are
   the parent's history. A legacy user fork (CLI 0.150.1 and earlier) has no
   marker and starts with a re-timestamped copy of the parent's `token_count`
   sequence. Those lines produce the parent's event IDs, because the ID uses
   the lineage root, so they collapse onto the parent's rows. Ancestors are
   scanned before their forks. Each thread stores its lineage root with its
   cursor, so the IDs stay the same after an ancestor's file is deleted.
   One case is not covered: when a legacy user fork's parent has no file and
   only rows from an earlier parser version, the fork's replayed prefix is
   counted again, as it was before the upgrade.

On the reference host, each record was followed by exactly one matching
`token_count` (33,909 cases). The rule above covers three other measured
cases:

- A compaction request has a record but no `token_count`. The record is
  imported.
- After `compacted`, Codex writes a `token_count` with the same total and a
  different `last_token_usage`. It is a re-estimate, not usage, and is skipped
  because the total did not change.
- Consecutive `token_count` lines repeat the same totals. Only the first is
  imported.

Before the first record in a file, the rule is plain total-change
deduplication.

The model comes from the latest `turn_context.payload.model` or Codex thread
settings line, or from the record's `model` when present.

## Threads, cursors, and rewrites

Rows, cursors, and file signatures are keyed by the thread ID at the end of
the rollout file name. It matched the `session_meta` ID for every file on the
reference host. A file moved from `sessions/` to `archived_sessions/` keeps its
key, so it is not imported twice. If both directories hold the same thread,
the larger file is used.

Codex rewrites rollouts in place (the `legacy_to_paginated_v1` migration adds
an `ordinal` to every line and keeps the old modification time). The file
signature stores a hash of the 4 KiB before the cursor plus the parser state
at the cursor (last total, unmatched records, model). A scan resumes from the
cursor only when that hash still matches; otherwise it parses the file from
the start. Because event IDs come from content, a rewrite imports zero new
rows.

A full parse of a thread removes that thread's rows from earlier parser
versions. Before that, each new event takes the `occurred_at` of an earlier
row with the same usage, because the rewrite gave some fork lines one shared
timestamp. Rows written by `codex-jsonl-v4` are never removed by a later scan,
so a truncated file keeps its history.

## Upgrade from `codex-jsonl-v3`

The `codex-jsonl-v3` event ID used the file path, byte offset, and timestamp,
so the in-place rewrite left stale rows and re-imported tails. The upgrade
works in two steps:

1. The `codex-thread-keys@1` provider migration runs when the database opens.
   When Codex rows from an earlier parser exist, it first creates a
   `VACUUM INTO` backup in `<userData>/backups/` with a JSON metadata file and
   verifies its integrity and row counts. It then re-keys those rows from file
   paths to thread IDs and clears Codex cursors and signatures. If the backup
   cannot be created, the migration stays pending and is retried on the next
   start; until then the Codex scan reports an error and imports nothing, so
   old and new rows are never counted together.
2. The parser-version change makes the next scan parse every thread from the
   start, which rebuilds each thread that has a file. Rows of threads with no
   file in either directory are kept.

Both steps are idempotent. Rows that existed only in the old database for a
thread whose file still exists are removed; the backup keeps them.

## Problem reports

The source adds these facts to a problem report (`codexDetails` in
`src/main/codex-diagnostics.ts`, through the `ProviderSource.details` hook):

- rollout threads, how many files are in `sessions` and `archived_sessions`
  and in both, and their size
- skipped symlinks and other files, and unreadable rollouts by error code
- rollouts without a `session_meta` line in the first 64 KB, and file names
  without a thread ID
- `cli_version` and `originator` values from `session_meta`, with counts
- fork lineage: threads without a parent, forks and subagent forks, and forks
  whose parent file is missing
- the usage format near the end of each file: `token_usage_record` and
  `token_count`, `token_count` only, or no usage
- unknown token fields (`+name`) or missing required fields (`-name`) in the
  last `last_token_usage`, and malformed usage lines
- the latest model of each thread
- the final cumulative totals of threads without a parent and of forks; a
  fork's total includes the usage inherited from its parent, so only the first
  is directly comparable with the stored events
- the newest usage time

Only the first 64 KB and the end of each rollout are read. The end window
starts at 64 KB and grows to 256 KB and 1 MB only while it holds no
`token_count`. On the reference host (1,778 rollouts, 3.4 GB) these facts take
about 0.6 s. No thread IDs, response IDs, content, or file names are reported.

Every source section of the report also lists the stored side: token sums,
supplemental events, events per parser version, the most frequent models, and
the number of files with an import cursor. Rows of an earlier parser version
next to current ones show a migration or rebuild that has not finished.

## Reconciliation on the reference host

A copy of the live database was migrated and scanned (1,771 threads). The
migration took 1.4 s, the first full scan of 3.6 GB took 19.9 s, and a repeat
scan took 94 ms.

| Measure | Tokens |
| --- | --- |
| `codex-jsonl-v3` rows before the upgrade | 23.79B |
| `codex-jsonl-v4` rows after the upgrade | 15.007B |
| Independent total from raw files | 15.007B |
| Codex `threads.tokens_used` | 22.92B |

The independent total is, per thread, the final cumulative total minus the
inherited fork base plus record-only compaction requests. It differs from the
parser by 0.42M tokens in 3 threads. In each, Codex's cumulative total jumps by
more than the reported request usage, and in one it also decreases; the parser
counts the reported per-request usage. `threads.tokens_used`
equals the final cumulative total, which includes 7.94B tokens of inherited
fork base, so it is not a usage total.
