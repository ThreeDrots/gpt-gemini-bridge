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

### `claimExecution`

Success data:

- `status`: exactly `claimed`
- `claimToken`: non-empty string
- `claimExpiresAt`: positive integer, epoch milliseconds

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
