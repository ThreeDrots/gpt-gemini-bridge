# Coordinator client contract

The Worker talks to one Durable Object (`main`) through `coordinator/client.js`.
Every response is a JSON envelope:

```json
{ "ok": true, "data": {} }
```

or

```json
{ "ok": false, "error": { "code": "MACHINE_CODE", "message": "optional detail" } }
```

The client validates the envelope and the success shape before returning data.
Malformed JSON, a malformed envelope, or a missing/invalid required field is
`INVALID_COORDINATOR_RESPONSE`; it is never passed to the Worker as success.

## Operations

### `createTask`

Success data:

- `taskId`: non-empty string
- `leaseToken`: non-empty string
- `attempt`: positive integer
- `leaseExpiresAt`: positive integer, epoch milliseconds

### `acceptTask`

Atomically accepts a Telegram update, stores the minimal payload
(`chatId`, `updateId`, `operation`, `normalizedText`, `modelRoute`,
`requestHash`, `payloadVersion`, `contractVersion`) and creates the
`inbound_updates` dedup record. The same `updateId` with a different
`requestHash` is `IDEMPOTENCY_CONFLICT`.

Success data includes `status` (`accepted`, existing `claimed`, or a delivery
state `result_ready` / `delivery_unknown` / `delivered` / `delivery_failed`),
`taskId`, `leaseToken`, `attempt`, `leaseExpiresAt`, `executionDeadline`,
`claimEpoch`, and `executionStartedAt`. In a delivery state `leaseToken` and
`leaseExpiresAt` are `null`: a repeated webhook must not re-execute, it claims
delivery from the outbox (or does nothing when delivered/failed).

### `claimExecution` / `recoverClaim`

Success data:

- `status`: exactly `claimed`
- `claimToken`: non-empty string
- `claimExpiresAt`: positive integer, epoch milliseconds
- `claimRequestId`: deterministic `sha256(taskId + ":" + attempt + ":claim-v1")`
- `claimEpoch`: positive integer fencing epoch
- `executionDeadline`: immutable absolute deadline, epoch milliseconds

`recoverClaim` is allowed only before `startExecution`, with the same
`claimRequestId` and `expectedClaimEpoch`. It atomically rotates the claim
token and increments `claimEpoch`; the old token/epoch cannot commit.

### `heartbeat`

Extends lease and claim only when worker, lease token, claim token, claim
epoch, attempt, state, and unexpired claim all match. Extension is capped by
the immutable `executionDeadline`. Success data returns `status` (exactly
`claimed`), `leaseExpiresAt`, `claimExpiresAt`, and `executionDeadline`.
The Worker sends heartbeat every 20 seconds during execution and stops
before finalize if heartbeat fails; commit fencing remains authoritative.
`EXECUTION_HEARTBEAT_INTERVAL_MS` is capped at 30 seconds (half the 60-second
lease/claim TTL), so a misconfigured larger value cannot let the lease die
between beats.

### `startExecution`

One-time atomic marker recorded before any external model call. The first
call returns `alreadyStarted: false`; a repeat with the same fencing identity
returns `alreadyStarted: true` and the existing `executionStartedAt`. A
repeat is a state report, not permission to rerun the external call, and the
Worker must not execute when `alreadyStarted` is true. After this marker
there is no automatic retry: expiry leads to `unknown`/reconcile, never back
to accepted by timer.

### `getRecoveryState`

Returns task status (one of `accepted`, `claimed`, `result_ready`,
`delivery_unknown`, `delivered`, `delivery_failed`, `completed`, `failed`,
`unknown`), recovery classification, attempt, claim epoch, lease/claim
expiry, `executionStartedAt`, `executionDeadline`, payload presence, and the
outbox `delivery` row (or `null`).

### `retirePayload`

Deletes the stored payload only after the result is committed
(`result_ready` or later, or legacy terminal) and the payload retention
window. Hash, inbound record, outbox row, and tombstone remain.

### `commitResult`

Success data is the stored `responseData` object. An exact repeat may return
the same stored object as a cached success in any later delivery state.

For a deliverable Telegram result (`botScope`, `updateId`,
`responseData.chatId`, `responseData.text`) commit is **not** terminal: in
one transaction the task moves `claimed -> result_ready`, history is written
once, and a `delivery_outbox` row (`pending`) is inserted before any Telegram
send. `inbound_updates` stays `processing` until delivery is marked.
Non-deliverable results keep the legacy `completed` terminal state.

### Delivery outbox (slice 2)

Task lifecycle: `result_ready -> delivered`, with `delivery_unknown` when a
send outcome cannot be proven, and `delivery_failed` for permanent Telegram
rejection (400/401/403/404). Outbox lifecycle: `pending -> sending ->
delivered | pending (definite failure) | delivery_unknown (unknown outcome)
| delivery_failed (permanent)`.

- `claimDelivery` atomically records one attempt before the external send:
  `deliveryEpoch` and `attemptCount` increment, a fencing `claimToken` and a
  30-second delivery lease are stored, `lastAttemptStartedAt` is set. Only
  one sender is claimed; others get `claimed: false` with the current state
  and no token/text. A due `pending`/`delivery_unknown` row or an expired
  `sending` lease may be claimed; `previousOutcomeUnknown` is true when the
  prior attempt may have reached Telegram.
- `markDelivered` requires the current epoch/token/worker and is called only
  after Telegram returns success. It moves task and inbound record to
  delivered/completed. An exact repeat is a cached success. A stale holder
  from an older epoch is fenced out (403); the current holder may still mark
  after its lease expires if nobody claimed a newer epoch.
- `markDeliveryFailed` takes `outcome` (`definite_failure`, `unknown`,
  `permanent_failure`), a machine `errorCode`, and optional `retryAfterMs`.
  Definite failure returns to `pending`; unknown becomes
  `delivery_unknown`; both retry with exponential backoff (5s base, doubling,
  15-minute cap, `retry_after` honored up to 1 hour). Permanent failure is
  terminal and never retries.
- `getDeliveryState` returns `taskId`, `taskStatus`, and the outbox row.
- Alarm delivers due outbox rows itself (same claim/send/mark transitions)
  and schedules itself from outbox due/lease times. Expired `sending` rows
  beyond the alarm batch become `delivery_unknown` due immediately.

**At-least-once, not exactly-once.** Telegram `sendMessage` has no client
idempotency key. If the process dies after Telegram accepts a message but
before `markDelivered`, or the mark response is lost, lease expiry retries
and the user may see a duplicate. The guarantee is the other direction: a
committed result is never lost, and a `delivered` row is never re-sent.
Legacy slice-1 `completed` rows have no delivery marker and are not
backfilled into the outbox, because inventing pending deliveries could
duplicate messages already sent; a repeat webhook for them is acknowledged
without a blind re-send.

### `getStatus`

Success data:

- `status`: one of `processing`, `claimed`, `result_ready`,
  `delivery_unknown`, `delivered`, `delivery_failed`, `completed`, `failed`,
  `unknown`
- `responseData`: object or `null`
- `delivery`: outbox row object or `null`

## Errors and timeout

Coordinator errors keep their machine `code` and HTTP status in
`CoordinatorError`. Missing binding or secret is `CONFIG_MISSING`; an invalid
timeout setting is `CONFIG_INVALID`; transport failure is
`COORDINATOR_UNAVAILABLE`.

Requests time out after 5 seconds by default. `COORDINATOR_TIMEOUT_MS` or the
per-call `timeoutMs` option may change that, capped at 30 seconds. A timeout is
`COORDINATOR_TIMEOUT` and means the outcome is unknown: the Coordinator may
still have applied the operation. The client never retries automatically;
callers must reconcile or use the operation's idempotency rules before trying
again.


## Worker allowlist

The Telegram Worker fail-closes unless `TELEGRAM_ALLOWED_USER_IDS` contains a
comma-separated allowlist. `message.from.id` is checked after the webhook
secret and structure checks, before any Coordinator call.

## Slice 3: cheap workers, journal, quota

`acceptTask` payload v2 adds `participants` (array of participant ids:
`qwen`, `haiku`, `gemini`, `luna`, `spark`, `anya`) and
`visibility` (`open` | `closed`). Default selection is resolved by the
Worker at accept time to all configured workers in priority order
(Gemini first while its daily limit remains, then Qwen, Haiku, Luna;
Spark only when `META_MODEL_ENABLED=true`) and stored in
`task_payloads`, so alarm recovery runs the same participants. Explicit
user selection overrides priority and keeps user order. `anya` is a
recognised but unavailable participant: the real Аня has no API into the
bot and is never substituted by another model.

`commitResult`/`reconcile` accept an optional `journalRecord`
(`chatId`, `participants`, `summary` ≤1000 chars, `visibility: "open"`),
inserted into `gang_journal` in the same transaction as `result_ready`.
Closed tasks pass `journalRecord: null`, never enter the journal, and do
not read journal context either (full isolation). Unknown participants or
commands in an explicit selection commit an explicit `routing_error`
result with no provider calls; selection never silently widens to all
workers. `executionDeadline` at accept scales with runnable participants:
max(5 minutes, 60s overhead + participants × (model timeout + 15s)); the
runner enforces a time budget with a 15s commit reserve so partial paid
results are preserved.
`getJournalContext?chatId=` returns bounded open-journal context
(`entries`, `contextText`, `truncated`); bounds come from
`JOURNAL_CONTEXT_MAX_CHARS` (default 6000, cap 12000) and
`JOURNAL_CONTEXT_MAX_ENTRIES` (default 12).

`reserveModelQuota` (`provider`, `limit`) atomically reserves one daily
provider request in `model_quota_usage` before the provider call and
returns `allowed`, `used`, `limit`, `remaining`, `quotaDate`
(America/Los_Angeles date). It backs the Gemini free-tier hard limit
(`GEMINI_DAILY_LIMIT`, default 20, hard maximum 20 — config or caller
values above 20 are clamped): exhausted quota skips Gemini with a
clear result/journal note and no paid fallback. A reservation counts even
if the provider call then fails.

Provider calls go through one adapter (OpenAI-compatible format for most
workers; Haiku uses Anthropic's native Messages API because Anthropic
documents its OpenAI-compatible layer as primarily for testing/comparison,
not production; Gemini and Haiku requests omit `temperature` — Gemini
ignores it and future Google generations will reject it, Haiku 5.5
rejects sampling parameters with HTTP 400 now. Anthropic requests use
at least 4000 `max_tokens` because Haiku adaptive-thinking tokens count
toward the limit; a thinking-only `stop_reason=max_tokens` response is
recorded as `MODEL_MAX_TOKENS_NO_TEXT` with no automatic paid retry)
and are never auto-retried: network/timeout/invalid-JSON/5xx outcomes are `unknown`
(the call may have been billed), definite 4xx are classified separately,
and failures are committed as a user-visible result instead of stranding
a started execution. Replies up to 32768 chars are stored whole in the
outbox and split into ≤4096-char Telegram chunks at delivery; a retry
after a mid-chunk failure may duplicate earlier chunks (at-least-once).
