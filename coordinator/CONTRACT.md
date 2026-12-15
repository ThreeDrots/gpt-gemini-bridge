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

Success data includes `status` (`accepted` or existing `claimed`),
`taskId`, `leaseToken`, `attempt`, `leaseExpiresAt`, `executionDeadline`,
`claimEpoch`, and `executionStartedAt`.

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

### `startExecution`

One-time atomic marker recorded before any external model call. The first
call returns `alreadyStarted: false`; a repeat with the same fencing identity
returns `alreadyStarted: true` and the existing `executionStartedAt`. A
repeat is a state report, not permission to rerun the external call, and the
Worker must not execute when `alreadyStarted` is true. After this marker
there is no automatic retry: expiry leads to `unknown`/reconcile, never back
to accepted by timer.

### `getRecoveryState`

Returns task status (one of `accepted`, `claimed`, `completed`, `failed`,
`unknown`), recovery classification, attempt, claim epoch, lease/claim
expiry, `executionStartedAt`, `executionDeadline`, and payload presence.

### `retirePayload`

Deletes the stored payload only after a terminal status and the payload
retention window. Hash, inbound record, and tombstone remain.

### `commitResult`

Success data is the stored `responseData` object. An exact terminal repeat may
return the same stored object as a cached success.

### `getStatus`

Success data:

- `status`: one of `processing`, `claimed`, `completed`, `failed`, `unknown`
- `responseData`: object or `null`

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
