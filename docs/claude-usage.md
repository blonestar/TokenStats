# Claude Code usage ingestion

Status: Implemented adapter with synthetic fixture coverage and a read-only
reconciliation against one Fedora host's Claude Code data (101 transcript
files, Claude Code 2.1.32x–2.1.33x)

Audience: TokenStats contributors maintaining the Claude Code provider

TokenStats reads Claude Code transcripts from
`${CLAUDE_CONFIG_DIR:-~/.claude}/projects/**/*.jsonl`, including subagent files
under `<session>/subagents/`, and Claude Desktop Cowork and local chat
transcripts from `<Claude Desktop userData>/local-agent-mode-sessions/**/.claude/projects/**/*.jsonl`
(see `AGENTS.md`). The same message under both roots is one event, and session
totals are reconciled after all roots are scanned. The parser version is `claude-jsonl-v5`. It reads
only record types, timestamps, session and message IDs, model names, and token
numbers. It never stores prompt, response, tool, or path content; files are
identified by opaque IDs.

## Usage sources

| Record | Fields read | Notes |
| --- | --- | --- |
| `assistant` | `sessionId` (or `session_id`), `timestamp`, `message.id`, `message.model`, `message.usage` | One API response. Streamed responses repeat on several lines with the same `message.id`. |
| `cost-state` | `sessionId`, `modelUsage` | Cumulative per-model session totals. Written by recent CLIs into the main session file only. Has no timestamp. |

From `message.usage`, TokenStats reads `input_tokens`,
`cache_read_input_tokens`, `cache_creation_input_tokens`, the
`cache_creation` five-minute/one-hour split, `output_tokens`,
`output_tokens_details.thinking_tokens`, and
`server_tool_use.web_search_requests`. Input is stored inclusive of cache reads
and writes. Thinking tokens are stored as reasoning output: they are part of
`output_tokens`, so they are not added to the total and pricing does not charge
them again. A thinking count larger than the output count is ignored.

When a record has both `sessionId` and a different `session_id`, `sessionId`
is used. It names the transcript file and matches the session totals; one file
on the reference host had such records.

## Transcript events

The event ID is `sha256('claude-message', message.id)` (the record `uuid` when
the message has no ID). A message that appears in two session files is
therefore counted once. This guards against a resumed or forked session
(`--resume`, `--fork-session`) that copies earlier messages into a new session
file, which other usage tools also deduplicate by message ID. It is not
verified that a current CLI version does this: on the reference host no
message ID appeared in two sessions, and `derived-from` records pointed only to
the session itself (after compaction).

Repeated lines of one message are merged field by field: each token count keeps
its largest value, and the event keeps the earliest timestamp, with the session
and file of that line. The model comes from the latest line. The merge also
applies across scans, so a partial line read by one scan is completed by the
next.

Up to `claude-jsonl-v4`, the event ID was
`sha256('claude', session ID, message.id)`, with `session_id` preferred over
`sessionId`. When a v5 scan reads a message stored under that ID, it merges the
row into the new ID and deletes the old row.

## Usage not in the transcript

Claude Code does not write every API request as an assistant message. On the
reference host, the session totals in `cost-state` exceeded the deduplicated
transcript by about 35M tokens (mostly Opus cache reads), from two kinds of
requests:

- context compaction requests, whose input matches `compactMetadata.preTokens`;
- small background calls (input in multiples of about 506 tokens with large
  cache reads).

The totals also include subagent usage and `webSearchRequests`. Seven of 52
sessions had no `cost-state`, and some usage comes after the last one, so the
totals can only add to the transcript, never replace it.

After every file of a scan is stored, TokenStats processes each new
`cost-state` record in file order. For each model and counter (uncached input,
cache read, five-minute and one-hour cache write, output, thinking, web search
requests):

1. `transcript` is the sum of the stored transcript events of that session and
   model with a timestamp at or before the record's time. The record's time is
   the nearest earlier timestamped record in the file (the next one when the
   file starts with the record). Stored events are used, not the files, so a
   transcript that Claude Code deleted (`cleanupPeriodDays`) does not inflate
   the remainder.
2. `remainder = max(previous remainder, cumulative total − transcript)`.
3. The increase of the remainder is stored as a supplemental event with the
   record's time. Its ID is `sha256('claude', session, 'cost-state', model,
   cumulative counters)`.

The previous remainder is the sum of the supplemental events already stored, so
a rescan adds nothing and the remainder never decreases. A reasoning remainder
is limited to the output remainder of the same event; the rest is added when
the output remainder covers it. Session-total model keys drop a context-window
suffix such as `[1m]` to match transcript model IDs.

Supplemental events have `supplemental = 1`. The dashboard includes them in
every total and shows their share per model as "not in transcript
(compaction/background)". They are priced like other events, with one
exception: a supplemental event sums several requests, so for a model with
input-size tiers (Claude Haiku 5.5) it is priced only while its input stays
within the lowest tier. Above that, its request sizes are unknown and the
event stays unpriced.

Web search requests are stored in `web_search_requests` for transcript and
supplemental events. They are not priced and not shown yet, because the
pricing catalog has no per-request rate.

The comparison has two known limits:

- A `cost-state` record that Claude Code writes before the assistant lines of
  the requests it counts would add a remainder that later lines cannot remove.
  On the reference host, comparing with the record's preceding or following
  timestamp gave the same result, and the running maximum equalled the
  remainder of each session's last record.
- If a resumed session's totals included usage from another session, the
  remainder would count it again. This was not observed.

## Parser version changes

A parser-version change resets the Claude cursors, so every transcript is read
again. Existing events are updated in place by the merge above. Rows whose
transcript no longer exists keep their stored values and IDs.

The registered `claude-inclusive-input@1` provider migration converts rows of
`claude-jsonl-v1` to `v3`, which stored uncached input in `input_tokens`, to the
inclusive input count. It changes only rows whose total still equals the sum of
the four token fields and that have cache tokens, so running it again changes
nothing. It first creates and verifies a database backup in
`<userData>/backups`.

## Reconciliation

A read-only reconciliation ran `claude-jsonl-v5` against a copy of the live
database and compared it with totals computed independently from the raw files
(transcript deduplicated by message ID plus the session-total remainder):

- Supplemental events: 57 session/model pairs, all counters equal (Opus
  1.52M uncached input, 33.06M cache read, 256K cache write, 53K output; Haiku
  244K input, 37K output, 9 web search requests; Sonnet and Fable 0).
- Transcript events: 78 session/model pairs with files; the two that differ are
  sessions that were still being written during the comparison.
- 102 session/model pairs exist only in the database: their transcripts were
  deleted, and their rows are kept.
- A second scan imported zero events.

## Problem reports

The source adds these facts to a problem report (`claudeDetails` in
`src/main/claude.ts`, through the `ProviderSource.details` hook):

- transcripts read and their size, unreadable files by error code, and
  unreadable folders
- the latest Claude Code `version` and `entrypoint` of each transcript, with
  counts
- assistant lines with a usage object, unique messages after the merge, and
  malformed usage lines
- skipped usage lines by reason: no session ID, no timestamp, no model, no
  message ID, no token fields, or invalid token numbers
- unknown token fields (`+name`) or missing required fields (`-name`) in
  `message.usage`
- models of the unique messages
- token totals of the merged transcript messages, and of the latest
  `cost-state` session totals; the difference is about what the supplemental
  events add
- the number of `cost-state` records, sessions with totals, and invalid ones

Every transcript is read, but only lines that mention `"usage"` or
`"cost-state"` are parsed. On the reference host (114 transcripts, 314 MB)
these facts take about 0.55 s. No session IDs, message IDs, content, or file
names are reported.

Every source section of the report also lists the stored side: token sums,
supplemental events, events per parser version, the most frequent models, and
the number of files with an import cursor. Rows of an earlier parser version
next to current ones show a migration or rebuild that has not finished.
