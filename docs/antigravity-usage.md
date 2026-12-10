# Antigravity CLI usage ingestion

Status: Experimental adapter (shown as "Antigravity CLI (experimental)") with synthetic fixture coverage and a read-only
check against one real Antigravity CLI conversation database on the current
Fedora host (Gemini 3.6 Flash, August 2026)

Audience: TokenStats contributors maintaining the Antigravity provider

Google replaced Gemini CLI with Antigravity CLI (`agy`). TokenStats reads the
usage that `agy` stores for each conversation. The source ID is
`antigravity-current-user`, and the parser version is `antigravity-sqlite-v1`.
The source is labeled experimental until the parser has been checked against
more conversations, models, and platforms. Until then it is off by default
(`offByDefault` in its source definition): it starts hidden and excluded from
statistics until the user turns it on in Settings → Harnesses. It is still
scanned, so turning it on shows its full history. `source-settings.json`
records the source IDs the user has had a choice about (`seenSourceIds`), so a
settings file written before the source existed also starts with it off.

## Where the data is

`agy` keeps one SQLite database for each conversation:

```
~/.gemini/antigravity-cli/conversations/<conversation-uuid>.db
```

TokenStats reads only the `<uuid>.db` files directly in that folder. It skips
symbolic links. It opens each database read-only and reads one table:

| Table | Columns read | Content |
| --- | --- | --- |
| `gen_metadata` | `idx`, `data` | One row per model request. `data` is a protobuf `CortexStepGeneratorMetadata` message. |

The `steps` table holds the conversation (prompts, replies, tool calls).
TokenStats never reads it. The `brain/` transcripts and `history.jsonl` have no
token counts, so TokenStats does not read them either.

The legacy Gemini CLI folder `~/.gemini/tmp/<hash>/chats/` is not scanned.
The Antigravity desktop IDE (`~/.gemini/antigravity/`) is not scanned either.
Its storage has not been checked against a real installation.

## Message layout

The field numbers come from the protobuf descriptors in the Antigravity
harness binary (`localharness_external`, release `agy_acp_server_1.1.1`). The
real database matched them.

| Path in `gen_metadata.data` | Field | Use |
| --- | --- | --- |
| `1` | `chat_model` (`ChatModelMetadata`) | Container |
| `1.4` | `usage` (`ModelUsageStats`) | Token counts |
| `1.4.2` | `input_tokens` | Uncached input |
| `1.4.3` | `output_tokens` | Output, thinking included |
| `1.4.4` | `cache_write_tokens` | Cache write |
| `1.4.5` | `cache_read_tokens` | Cache read |
| `1.4.9` | `thinking_output_tokens` | Reasoning output |
| `1.4.10` | `response_output_tokens` | Visible output |
| `1.4.11` | `response_id` | Event ID |
| `1.9.4` | `chat_start_metadata.created_at` (`Timestamp`) | Event time |
| `1.19` | `response_model` | Model ID, for example `gemini-3.6-flash` |

The decoder reads only these fields. It never interprets the system prompt
(`1.1`), the prompt debug string (`9`), or any other content field.

## Token normalization

`input_tokens` does not include cache reads. In the real database, each
request's uncached input plus its cache read continued from the previous
request's input (5,566 + 12,208 = 17,774 after 17,545). TokenStats stores
input as inclusive input, like the other providers:

- input = `input_tokens` + `cache_read_tokens` + `cache_write_tokens`
- cached input = `cache_read_tokens`
- cache write = `cache_write_tokens`
- output = `output_tokens`, or `thinking_output_tokens` +
  `response_output_tokens` when that is larger
- reasoning output = `thinking_output_tokens`, part of output and not added
  again
- total = input + output

A row without a usage message, without a creation time, or with zero tokens is
skipped. A row whose protobuf cannot be decoded is skipped with a warning. A
row without a model ID is stored with model `Unknown`.

## Identity and rescans

- The session ID is the conversation UUID from the file name.
- The event ID is a hash of the conversation UUID and `response_id`. When a
  row has no response ID, the hash uses the row index instead.
- The file signature combines the size and modification time of the database
  and its `-wal` file. An unchanged signature skips the file.
- A changed file is read in full. Its events replace the earlier ones
  (`reconcileSnapshot`), so a rewritten conversation is not counted twice.
- A database that cannot be opened (`EACCES`, `EPERM`, or a SQLite open,
  busy, or corruption error) is skipped. The scan reports one aggregated
  warning and retries the file on the next scan.

## Problem reports

The source adds these facts to the diagnostics of a problem report
(`antigravityDetails`, through the generic `ProviderSource.details` hook):

- the `agy` language server version, from the first 8 KB of the newest
  `log/cli-*.log` file (only the version number is kept)
- conversation databases found and read, and how many have a pending WAL
- unreadable databases by error code
- `gen_metadata` rows, requests with usage, and requests without a response ID
- skipped rows by reason: no usage, no request time, zero tokens, or malformed
- the `ModelUsageStats` field-number sets that occur, with counts; a new or
  missing field number shows a format change
- model IDs with request counts
- input, cache-read, output, and reasoning token totals in the files, to
  compare with the stored events
- the newest request time

No conversation IDs, response IDs, content, or file names are reported. The
report also probes `~/.gemini/antigravity` as "Antigravity IDE (not read)" in
the other known locations.

## Cost

The pricing catalog has no Antigravity snapshot. Antigravity usage shows
tokens only, and its cost is `unknown`. Antigravity is billed through a Google
subscription plan, so an API-equivalent estimate needs a reviewed pricing
snapshot first.

## Coverage

`tests/antigravity.test.ts` builds databases with
`tests/support/antigravity-db.ts`, which writes the real table layout and
field numbers. It covers normalization, idempotent rescans, changed and
shortened conversations, malformed rows, missing folders, unrelated files,
unreadable databases, and that no conversation content is stored.

## Open questions

- Antigravity IDE storage and whether it uses the same `gen_metadata` layout.
- Whether `retry_infos` (`1.17`) can hold billed usage of failed attempts. It
  is not counted.
- Windows and macOS paths. They are assumed to follow the same
  `~/.gemini/antigravity-cli` layout under the user's home folder, but have not
  been checked.
