import { DurableObject } from "cloudflare:workers";
import { MIGRATIONS, UNKNOWN_RETENTION_MS } from "./migrations.js";

export function runMigrations(sql, migrations = MIGRATIONS, migrationNow = Date.now()) {
  if (!Array.isArray(migrations) || migrations.length === 0) {
    throw new Error("SCHEMA_MIGRATION_DEFINITIONS_INVALID: expected a non-empty migration list");
  }
  migrations.forEach((migration, index) => {
    if (!migration || migration.version !== index + 1) {
      throw new Error(`SCHEMA_MIGRATION_DEFINITIONS_INVALID: expected version ${index + 1}`);
    }
  });

  sql.exec(`CREATE TABLE IF NOT EXISTS schema_meta (version INTEGER PRIMARY KEY, applied_at INTEGER);`);
  const appliedVersions = sql
    .exec(`SELECT version FROM schema_meta ORDER BY version`)
    .toArray()
    .map((row) => row.version);
  const targetVersion = migrations.length;
  const currentVersion = appliedVersions.length ? appliedVersions[appliedVersions.length - 1] : 0;
  if (Number.isInteger(currentVersion) && currentVersion > targetVersion) {
    throw new Error("SCHEMA_VERSION_TOO_HIGH");
  }
  appliedVersions.forEach((version, index) => {
    if (version !== index + 1) {
      throw new Error(
        `SCHEMA_VERSION_GAP: missing ${index + 1}, applied ${appliedVersions.join(",")}`,
      );
    }
  });

  for (const migration of migrations) {
    if (migration.version <= currentVersion) continue;
    if (typeof migration.apply === "function") {
      migration.apply(sql, migrationNow);
    } else {
      for (const query of migration.queries || []) sql.exec(query);
    }
    sql.exec(`INSERT INTO schema_meta (version, applied_at) VALUES (?, ?)`, migration.version, migrationNow);
  }
}

function validateField(val, name, type = "string", maxLength = 255) {
  if (type === "string") {
    if (typeof val !== "string" || val.trim().length === 0) return `Invalid ${name}: must be non-empty string`;
    if (val.length > maxLength) return `${name} too long`;
  }
  if (type === "integer") {
    if (!Number.isInteger(val) || val <= 0) return `Invalid ${name}: must be positive integer`;
  }
  return null;
}

function validatePair(botScope, updateId) {
  const scopeMissing = botScope === undefined || botScope === null;
  const idMissing = updateId === undefined || updateId === null;
  if (scopeMissing && idMissing) return null;
  if (scopeMissing || idMissing) return "botScope and updateId must both be supplied as valid values";
  if (typeof botScope !== "string" || botScope.trim() === "") return "Invalid botScope";
  if (typeof updateId !== "number" || !Number.isInteger(updateId) || updateId <= 0) return "Invalid updateId";
  return null;
}

function validatePayload(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return "Payload must be a plain object";
  return null;
}

function validateResponseData(data) {
  if (data === undefined || data === null) return "responseData is required";
  if (typeof data !== "object" || Array.isArray(data)) return "responseData must be a plain object";
  return null;
}

// Persist only stable, non-sensitive failure identity fields. Provider messages,
// stack traces and arbitrary payload fields must never enter the idempotency record.
function normalizeFailureData(data) {
  if (!data || typeof data !== "object" || Array.isArray(data)) return null;
  const allowed = new Set(["code", "category", "retryable", "detailCode"]);
  if (Object.keys(data).some((key) => !allowed.has(key))) return null;
  if (typeof data.code !== "string" || !data.code.trim() || data.code.length > 80) return null;
  if (typeof data.category !== "string" || !data.category.trim() || data.category.length > 80) return null;
  if (data.retryable !== undefined && typeof data.retryable !== "boolean") return null;
  if (data.detailCode !== undefined && (typeof data.detailCode !== "string" || !data.detailCode.trim() || data.detailCode.length > 120)) return null;

  const normalized = { code: data.code.trim(), category: data.category.trim() };
  if (data.retryable !== undefined) normalized.retryable = data.retryable;
  if (data.detailCode !== undefined) normalized.detailCode = data.detailCode.trim();
  return normalized;
}

function validateHistoryRecord(rec) {
  if (!rec) return null;
  if (typeof rec !== "object" || Array.isArray(rec)) return "historyRecord must be a plain object";
  if (typeof rec.chatId !== "string" || rec.chatId.trim() === "") return "historyRecord.chatId is required";
  if (typeof rec.model !== "string" || rec.model.trim() === "") return "historyRecord.model is required";
  if (typeof rec.role !== "string" || !["user", "assistant", "system"].includes(rec.role)) return "historyRecord.role invalid";
  if (typeof rec.content !== "string" || rec.content.length > 4000) return "historyRecord.content invalid";
  return null;
}

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("INVALID_JSON_NUMBER");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
  }
  throw new Error("INVALID_JSON_VALUE");
}

function sameJson(a, b) {
  try { return canonicalJson(a) === canonicalJson(b); }
  catch { return false; }
}

function makeTerminalContext(kind, status, payload) {
  return {
    kind,
    status,
    historyRecord: { present: Object.prototype.hasOwnProperty.call(payload, "historyRecord"), value: payload.historyRecord ?? null },
    botScope: { present: Object.prototype.hasOwnProperty.call(payload, "botScope"), value: payload.botScope ?? null },
    updateId: { present: Object.prototype.hasOwnProperty.call(payload, "updateId"), value: payload.updateId ?? null },
  };
}

function parseStoredJson(value) {
  if (typeof value !== "string") return null;
  return JSON.parse(value);
}

const SAFE_OPERATIONS = new Set([
  "get_status", "getstatus", "read_status", "readstatus", "status_read", "statusread",
  "reference_query", "referencequery", "read_reference", "readreference",
  "info_query", "infoquery", "local_compute", "localcompute",
  "local_idempotent_compute", "localidempotentcompute",
  "pure_local_calculation", "purelocalcalculation",
]);
function isProtectedOperation(_scope, operation) {
  const op = typeof operation === "string" ? operation.toLowerCase() : "";
  return !SAFE_OPERATIONS.has(op);
}

function apiError(code, status = 409) {
  return new Response(JSON.stringify({ ok: false, error: { code } }), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}

export class ThreeDrotsCoordinator extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx.blockConcurrencyWhile(async () => {
      this.ctx.storage.transactionSync(() => runMigrations(this.ctx.storage.sql));
    });
  }

  async fetch(request) {
    const url = new URL(request.url);
    const isReconcile = url.pathname === "/reconcile";
    const expectedSecret = isReconcile ? this.env.RECONCILE_SECRET : this.env.INTERNAL_SECRET;

    if (!expectedSecret || request.headers.get("Authorization") !== `Bearer ${expectedSecret}`) {
      this.safeLog("AUTH_FAILED", { path: url.pathname });
      return new Response(JSON.stringify({ ok: false, error: { code: "FORBIDDEN" } }), { status: 403 });
    }

    let payload;
    if (request.method === "POST") {
      try {
        payload = await request.json();
      } catch (e) {
        return new Response(JSON.stringify({ ok: false, error: { code: "INVALID_JSON" } }), { status: 400 });
      }
    }

    try {
      if (url.pathname === "/createTask" && request.method === "POST") return await this.handleCreateTask(payload);
      if (url.pathname === "/claimExecution" && request.method === "POST") return await this.handleClaimExecution(payload);
      if (url.pathname === "/commitResult" && request.method === "POST") return await this.handleCommitResult(payload);
      if (url.pathname === "/reconcile" && request.method === "POST") return await this.handleReconcile(payload);

      if (url.pathname === "/getStatus" && request.method === "GET") {
        const scope = url.searchParams.get("scope");
        const operation = url.searchParams.get("operation");
        const key = url.searchParams.get("key");
        const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key");
        if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

        const idem = this.ctx.storage.sql.exec(`SELECT status, responseData FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key).toArray()[0];
        if (!idem) return new Response(JSON.stringify({ ok: false, error: { code: "NOT_FOUND" } }), { status: 404 });
        return new Response(JSON.stringify({ ok: true, data: { status: idem.status, responseData: idem.responseData ? JSON.parse(idem.responseData) : null } }), { headers: { "Content-Type": "application/json" } });
      }

      return new Response(JSON.stringify({ ok: false, error: { code: "NOT_FOUND" } }), { status: 404 });
    } catch (err) {
      this.safeLog("UNHANDLED_ERROR", { path: url.pathname });
      return new Response(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR" } }), { status: 500 });
    }
  }

  async handleCreateTask(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { taskId, workerId, scope, operation, key, requestHash } = payload;
    const v = validateField(taskId, "taskId") || validateField(workerId, "workerId") || validateField(scope, "scope") ||
      validateField(operation, "operation") || validateField(key, "key") || validateField(requestHash, "requestHash");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status, attempt FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`,
          scope, operation, key,
        ).toArray()[0];
        if (idem) {
          if (idem.requestHash !== requestHash) return { error: "IDEMPOTENCY_CONFLICT", status: 409 };
          if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
          if (idem.status === "processing") {
            const lease = this.ctx.storage.sql.exec(
              `SELECT leaseToken, attempt, leaseExpiresAt, workerId FROM coordinator_leases WHERE taskId=?`, taskId,
            ).toArray()[0];
            if (!lease) return { error: "LEASE_MISSING", status: 409 };
            if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
            if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 409 };
            return { ok: true, data: { taskId, leaseToken: lease.leaseToken, attempt: lease.attempt, leaseExpiresAt: lease.leaseExpiresAt }, cached: true };
          }
          if (idem.status === "claimed") return { error: "INVALID_STATE_CLAIMED", status: 409 };
          if (idem.status === "unknown") return { error: "INVALID_STATE_UNKNOWN_REQUIRES_RECONCILE", status: 409 };
          if (idem.status === "completed") return { error: "INVALID_STATE_COMPLETED", status: 409 };
          if (idem.status === "failed") return { error: "INVALID_STATE_FAILED", status: 409 };
          return { error: "INVALID_STATE_FOR_CREATE", status: 409 };
        }

        const tombstone = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash FROM idempotency_tombstones WHERE scope=? AND operation=? AND key=?`,
          scope, operation, key,
        ).toArray()[0];
        // retentionExpiresAt is informational only: expiry never permits key reuse.
        if (tombstone) return { error: "IDEMPOTENCY_TOMBSTONED", status: 409 };

        const orphanLease = this.ctx.storage.sql.exec(`SELECT taskId FROM coordinator_leases WHERE taskId=?`, taskId).toArray()[0];
        if (orphanLease) return { error: "ORPHANED_LEASE_DETECTED", status: 409 };

        const leaseToken = crypto.randomUUID();
        const attempt = 1;
        const leaseExpiresAt = now + 60000;
        const leaseInsert = this.ctx.storage.sql.exec(
          `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt) VALUES (?, ?, ?, ?, ?) RETURNING taskId`,
          taskId, workerId, leaseToken, attempt, leaseExpiresAt,
        ).toArray();
        if (leaseInsert.length !== 1) throw new Error("LEASE_INSERT_INTEGRITY_FAILURE");
        const idemInsert = this.ctx.storage.sql.exec(
          `INSERT INTO idempotency_keys (scope, operation, key, taskId, requestHash, status, attempt, createdAt, expiresAt, unknownSince, unknownExpiresAt, terminalContext)
           VALUES (?, ?, ?, ?, ?, 'processing', 1, ?, ?, NULL, NULL, NULL) RETURNING key`,
          scope, operation, key, taskId, requestHash, now, now + 86400000,
        ).toArray();
        if (idemInsert.length !== 1) throw new Error("IDEMPOTENCY_INSERT_INTEGRITY_FAILURE");
        return { ok: true, data: { taskId, leaseToken, attempt, leaseExpiresAt } };
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, taskId });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, taskId });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async handleClaimExecution(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, workerId, leaseToken } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(workerId, "workerId") || validateField(leaseToken, "leaseToken");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, status, claimToken, claimedBy, claimExpiresAt, attempt FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`,
          scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "NOT_FOUND", status: 404 };
        if (idem.status === "completed") return { error: "ALREADY_COMPLETED", status: 409 };
        if (idem.status === "failed") return { error: "INVALID_STATE_FAILED", status: 409 };
        if (idem.status === "unknown") return { error: "REQUIRES_RECONCILE", status: 409 };
        if (idem.status !== "processing" && idem.status !== "claimed") return { error: "INVALID_STATE", status: 409 };

        const lease = this.ctx.storage.sql.exec(
          `SELECT leaseToken, workerId, attempt, leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, idem.taskId,
        ).toArray()[0];
        if (!lease) return { error: "LEASE_EXPIRED", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken) return { error: "INVALID_LEASE_TOKEN", status: 403 };
        if (lease.attempt !== idem.attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
        if (idem.status === "claimed") {
          if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) return { error: "CLAIM_EXPIRED", status: 409 };
          return { error: "ALREADY_CLAIMED", status: 409 };
        }

        const claimToken = crypto.randomUUID();
        const claimExpiresAt = now + 60000;
        const update = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='claimed', claimToken=?, claimedBy=?, claimExpiresAt=?
           WHERE scope=? AND operation=? AND key=? AND status='processing' AND attempt=?
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING taskId`,
          claimToken, workerId, claimExpiresAt, scope, operation, key, idem.attempt,
          workerId, leaseToken, idem.attempt, now,
        ).toArray();
        if (update.length !== 1) return { error: "CONCURRENT_CLAIM", status: 409 };
        return { ok: true, data: { status: "claimed", claimToken, claimExpiresAt } };
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, key });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async handleCommitResult(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, requestHash, responseData, taskId, leaseToken, attempt, claimToken, workerId, historyRecord, botScope, updateId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(requestHash, "requestHash") || validateField(taskId, "taskId") || validateField(leaseToken, "leaseToken") ||
      validateField(attempt, "attempt", "integer") || validateField(claimToken, "claimToken") || validateField(workerId, "workerId") ||
      validatePair(botScope, updateId) || validateResponseData(responseData) || validateHistoryRecord(historyRecord);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    const terminalContext = makeTerminalContext("commitResult", "completed", payload);
    const serializedContext = canonicalJson(terminalContext);
    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status, responseData, attempt, claimToken, claimedBy, claimExpiresAt, terminalContext
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "IDEMPOTENCY_NOT_FOUND", status: 409 };
        if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
        if (idem.requestHash !== requestHash) return { error: "IDEMPOTENCY_CONFLICT", status: 409 };

        if (idem.status === "completed") {
          if (typeof idem.terminalContext !== "string") return { error: "TERMINAL_CONTEXT_UNVERIFIABLE", status: 409 };
          const stored = parseStoredJson(idem.responseData);
          if (sameJson(stored, responseData) && sameJson(JSON.parse(idem.terminalContext), terminalContext)) {
            return { ok: true, data: stored, cached: true };
          }
          return { error: "IDEMPOTENCY_CONFLICT", status: 409 };
        }
        if (idem.status !== "claimed") return { error: "INVALID_STATE", status: 409 };
        if (idem.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (idem.claimToken !== claimToken) return { error: "INVALID_CLAIM_TOKEN", status: 403 };
        if (idem.claimedBy !== workerId) return { error: "CLAIM_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) return { error: "CLAIM_EXPIRED", status: 409 };

        const lease = this.ctx.storage.sql.exec(
          `SELECT workerId, leaseToken, attempt, leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (!lease) return { error: "LEASE_NOT_FOUND", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken || lease.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (!Number.isInteger(lease.leaseExpiresAt) || lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };

        if (typeof botScope === "string") {
          const dedup = this.ctx.storage.sql.exec(`SELECT status FROM update_dedup WHERE botScope=? AND updateId=?`, botScope, updateId).toArray()[0];
          if (dedup && dedup.status === "retired") return { error: "RETIRED", status: 409 };
          const archived = this.ctx.storage.sql.exec(`SELECT 1 AS hit FROM dedup_tombstone_intervals WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`, botScope, updateId, updateId).toArray()[0];
          if (archived) return { error: "RETIRED", status: 409 };
          if (!dedup || dedup.status !== "processing") return { error: "UPDATE_DEDUP_INVALID_STATE", status: 409 };
        }

        const updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='completed', responseData=?, terminalContext=?, expiresAt=?,
             claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND requestHash=? AND status='claimed'
             AND attempt=? AND claimToken=? AND claimedBy=? AND claimExpiresAt>?
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING key`,
          JSON.stringify(responseData), serializedContext, now + 86400000, scope, operation, key, taskId, requestHash,
          attempt, claimToken, workerId, now, workerId, leaseToken, attempt, now,
        ).toArray();
        if (updated.length !== 1) return { error: "COMMIT_STATE_CHANGED", status: 409 };

        if (historyRecord !== undefined && historyRecord !== null) {
          const inserted = this.ctx.storage.sql.exec(
            `INSERT INTO chat_history (id, chatId, model, role, content, createdAt) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
            crypto.randomUUID(), historyRecord.chatId, historyRecord.model, historyRecord.role, historyRecord.content, now,
          ).toArray();
          if (inserted.length !== 1) throw new Error("HISTORY_INSERT_INTEGRITY_FAILURE");
        }
        if (typeof botScope === "string") {
          const dedupUpdate = this.ctx.storage.sql.exec(
            `UPDATE update_dedup SET status='completed', outcome='applied', updatedAt=?
             WHERE botScope=? AND updateId=? AND status='processing' RETURNING updateId`, now, botScope, updateId,
          ).toArray();
          if (dedupUpdate.length !== 1) throw new Error("UPDATE_DEDUP_INTEGRITY_FAILURE");
        }
        const deleted = this.ctx.storage.sql.exec(
          `DELETE FROM coordinator_leases WHERE taskId=? AND workerId=? AND leaseToken=? AND attempt=? AND leaseExpiresAt>? RETURNING taskId`,
          taskId, workerId, leaseToken, attempt, now,
        ).toArray();
        if (deleted.length !== 1) throw new Error("LEASE_DELETE_INTEGRITY_FAILURE");
        return { ok: true, data: responseData };
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, taskId });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, taskId });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async handleReconcile(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, requestHash, actualOutcome, resolvedData, failureData, taskId, historyRecord, botScope, updateId } = payload;
    const normalizedFailure = actualOutcome === "failed" ? normalizeFailureData(failureData) : null;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(requestHash, "requestHash") || validateField(taskId, "taskId") || validatePair(botScope, updateId) ||
      (actualOutcome === "applied" ? validateResponseData(resolvedData) : null) ||
      (actualOutcome === "failed" && !normalizedFailure ? "failureData must contain code, category and only approved optional fields" : null) ||
      validateHistoryRecord(historyRecord);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    if (actualOutcome !== "applied" && actualOutcome !== "failed") return apiError("INVALID_OUTCOME", 400);

    const nextStatus = actualOutcome === "applied" ? "completed" : "failed";
    const nextData = actualOutcome === "applied" ? resolvedData : normalizedFailure;
    const terminalContext = makeTerminalContext("reconcile", nextStatus, payload);
    const serializedContext = canonicalJson(terminalContext);
    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status, attempt, responseData, claimExpiresAt, terminalContext
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "KEY_NOT_FOUND", status: 404 };
        if (typeof taskId !== "string" || !taskId.trim() || typeof requestHash !== "string" || !requestHash.trim() ||
            typeof idem.taskId !== "string" || !idem.taskId.trim() || typeof idem.requestHash !== "string" || !idem.requestHash.trim()) {
          return { error: "INVALID_RECOVERY_IDENTITY", status: 409 };
        }
        if (idem.taskId !== taskId || idem.requestHash !== requestHash) return { error: "INVALID_RECOVERY_IDENTITY", status: 409 };

        if (idem.status === "completed" || idem.status === "failed") {
          if (typeof idem.terminalContext !== "string") return { error: "TERMINAL_CONTEXT_UNVERIFIABLE", status: 409 };
          let stored;
          try { stored = parseStoredJson(idem.responseData); } catch { return { error: "STORED_RESULT_INVALID", status: 500 }; }
          if (idem.status === nextStatus && sameJson(stored, nextData) && sameJson(JSON.parse(idem.terminalContext), terminalContext)) {
            return { ok: true, data: stored, cached: true };
          }
          return { error: "IDEMPOTENCY_CONFLICT", status: 409 };
        }
        if (!["unknown", "processing", "claimed"].includes(idem.status)) return { error: "INVALID_STATE_FOR_RECONCILE", status: 409 };

        const lease = this.ctx.storage.sql.exec(
          `SELECT leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, taskId,
        ).toArray()[0];
        const leaseActive = !!lease && Number.isInteger(lease.leaseExpiresAt) && lease.leaseExpiresAt > now;
        const claimActive = Number.isInteger(idem.claimExpiresAt) && idem.claimExpiresAt > now;
        if (leaseActive || claimActive) return { error: "ACTIVE_EXECUTOR_PRESENT", status: 409 };
        if (idem.status === "processing" && claimActive) return { error: "ACTIVE_EXECUTOR_PRESENT", status: 409 };

        if (typeof botScope === "string") {
          const dedup = this.ctx.storage.sql.exec(`SELECT status FROM update_dedup WHERE botScope=? AND updateId=?`, botScope, updateId).toArray()[0];
          if (dedup && dedup.status === "retired") return { error: "RETIRED", status: 409 };
          const archived = this.ctx.storage.sql.exec(`SELECT 1 AS hit FROM dedup_tombstone_intervals WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`, botScope, updateId, updateId).toArray()[0];
          if (archived) return { error: "RETIRED", status: 409 };
          if (!dedup || dedup.status !== "processing") return { error: "UPDATE_DEDUP_INVALID_STATE", status: 409 };
        }

        const updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status=?, responseData=?, terminalContext=?, expiresAt=?,
             claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL, unknownSince=NULL, unknownExpiresAt=NULL
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND requestHash=? AND status=?
             AND (claimExpiresAt IS NULL OR claimExpiresAt<=?)
             AND NOT EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId AND l.leaseExpiresAt>?)
           RETURNING key`,
          nextStatus, JSON.stringify(nextData), serializedContext, now + 86400000,
          scope, operation, key, taskId, requestHash, idem.status, now, now,
        ).toArray();
        if (updated.length !== 1) return { error: "RECONCILE_STATE_CHANGED", status: 409 };

        if (historyRecord !== undefined && historyRecord !== null) {
          const inserted = this.ctx.storage.sql.exec(
            `INSERT INTO chat_history (id, chatId, model, role, content, createdAt) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
            crypto.randomUUID(), historyRecord.chatId, historyRecord.model, historyRecord.role, historyRecord.content, now,
          ).toArray();
          if (inserted.length !== 1) throw new Error("HISTORY_INSERT_INTEGRITY_FAILURE");
        }
        if (typeof botScope === "string") {
          const dedupUpdate = this.ctx.storage.sql.exec(
            `UPDATE update_dedup SET status=?, outcome=?, updatedAt=?
             WHERE botScope=? AND updateId=? AND status='processing' RETURNING updateId`,
            nextStatus, actualOutcome === "applied" ? "applied" : "failed", now, botScope, updateId,
          ).toArray();
          if (dedupUpdate.length !== 1) throw new Error("UPDATE_DEDUP_INTEGRITY_FAILURE");
        }
        this.ctx.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, taskId);
        return { ok: true, data: nextData };
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, key });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async alarm() {
    const now = Date.now();
    const diagnostics = [];
    try {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='unknown', unknownSince=COALESCE(unknownSince, ?),
             unknownExpiresAt=COALESCE(unknownExpiresAt, ?), claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL
           WHERE status IN ('processing','claimed') AND (
             NOT EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId AND l.leaseExpiresAt>?)
             OR (status='claimed' AND (claimExpiresAt IS NULL OR claimExpiresAt<=?))
           )`, now, now + UNKNOWN_RETENTION_MS, now, now,
        );
        this.ctx.storage.sql.exec(`DELETE FROM coordinator_leases WHERE leaseExpiresAt<=?`, now);
        this.ctx.storage.sql.exec(`UPDATE confirmations SET status='expired' WHERE expiresAt<=? AND status='pending'`, now);
        this.ctx.storage.sql.exec(`DELETE FROM confirmations WHERE expiresAt<=? AND status='expired'`, now);
        this.ctx.storage.sql.exec(`UPDATE update_dedup SET status='retired', retiredAt=?, leaseToken='', leaseExpiresAt=0 WHERE updatedAt<=? AND status IN ('completed','failed')`, now, now - 86400000);
        const expiredRetired = this.ctx.storage.sql.exec(
          `SELECT botScope, updateId FROM update_dedup WHERE status='retired' AND retiredAt IS NOT NULL AND retiredAt<=? ORDER BY botScope, updateId`, now - 30 * 86400000,
        ).toArray();
        for (const row of expiredRetired) {
          const ranges = this.ctx.storage.sql.exec(
            `SELECT rangeStart, rangeEnd FROM dedup_tombstone_intervals WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`,
            row.botScope, row.updateId + 1, row.updateId - 1,
          ).toArray();
          const start = Math.min(row.updateId, ...ranges.map(r => r.rangeStart));
          const end = Math.max(row.updateId, ...ranges.map(r => r.rangeEnd));
          this.ctx.storage.sql.exec(
            `DELETE FROM dedup_tombstone_intervals WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`,
            row.botScope, row.updateId + 1, row.updateId - 1,
          );
          this.ctx.storage.sql.exec(
            `INSERT INTO dedup_tombstone_intervals (botScope, sourceScope, sourceEpoch, rangeStart, rangeEnd, createdAt) VALUES (?, 'telegram', 1, ?, ?, ?)`,
            row.botScope, start, end, now,
          );
          this.ctx.storage.sql.exec(`DELETE FROM update_dedup WHERE botScope=? AND updateId=? AND status='retired'`, row.botScope, row.updateId);
        }

        const expiredUnknown = this.ctx.storage.sql.exec(
          `SELECT scope, operation, key, taskId, requestHash, status, terminalContext, unknownExpiresAt
           FROM idempotency_keys WHERE status='unknown' AND unknownExpiresAt IS NOT NULL AND unknownExpiresAt<=?`, now,
        ).toArray();
        for (const row of expiredUnknown) {
          const activeLease = this.ctx.storage.sql.exec(
            `SELECT 1 AS active FROM coordinator_leases WHERE taskId=? AND leaseExpiresAt>?`, row.taskId, now,
          ).toArray()[0];
          const activeClaim = this.ctx.storage.sql.exec(
            `SELECT 1 AS active FROM idempotency_keys WHERE scope=? AND operation=? AND key=? AND claimExpiresAt>?`,
            row.scope, row.operation, row.key, now,
          ).toArray()[0];
          if (activeLease || activeClaim) continue;
          const existing = this.ctx.storage.sql.exec(
            `SELECT taskId, requestHash FROM idempotency_tombstones WHERE scope=? AND operation=? AND key=?`,
            row.scope, row.operation, row.key,
          ).toArray()[0];
          if (existing && (existing.taskId !== row.taskId || existing.requestHash !== row.requestHash)) {
            diagnostics.push({ code: "TOMBSTONE_IDENTITY_CONFLICT", scope: row.scope, operation: row.operation, taskId: row.taskId });
            continue;
          }
          if (!existing) {
            const inserted = this.ctx.storage.sql.exec(
              `INSERT INTO idempotency_tombstones (scope, operation, key, taskId, requestHash, reason, sourceStatus, terminalContext, createdAt, retentionExpiresAt)
               VALUES (?, ?, ?, ?, ?, 'unknown_retention_expired', 'unknown', ?, ?, ?) RETURNING key`,
              row.scope, row.operation, row.key, row.taskId, row.requestHash, row.terminalContext, now, now + UNKNOWN_RETENTION_MS,
            ).toArray();
            if (inserted.length !== 1) throw new Error("UNKNOWN_TOMBSTONE_INSERT_INTEGRITY_FAILURE");
          }
          const deleted = this.ctx.storage.sql.exec(
            `DELETE FROM idempotency_keys WHERE scope=? AND operation=? AND key=? AND taskId=? AND requestHash=? AND status='unknown' AND unknownExpiresAt<=? RETURNING key`,
            row.scope, row.operation, row.key, row.taskId, row.requestHash, now,
          ).toArray();
          if (deleted.length !== 1) throw new Error("UNKNOWN_IDEMPOTENCY_DELETE_INTEGRITY_FAILURE");
        }

        const expiredTerminal = this.ctx.storage.sql.exec(
          `SELECT scope, operation, key, taskId, requestHash, status, terminalContext
           FROM idempotency_keys WHERE status IN ('completed','failed') AND expiresAt<=?`, now,
        ).toArray();
        for (const row of expiredTerminal) {
          const activeLease = this.ctx.storage.sql.exec(
            `SELECT 1 AS active FROM coordinator_leases WHERE taskId=? AND leaseExpiresAt>?`, row.taskId, now,
          ).toArray()[0];
          const activeClaim = this.ctx.storage.sql.exec(
            `SELECT 1 AS active FROM idempotency_keys WHERE scope=? AND operation=? AND key=? AND claimExpiresAt>?`,
            row.scope, row.operation, row.key, now,
          ).toArray()[0];
          if (activeLease || activeClaim) continue;
          if (isProtectedOperation(row.scope, row.operation)) {
            const existing = this.ctx.storage.sql.exec(
              `SELECT taskId, requestHash FROM idempotency_tombstones WHERE scope=? AND operation=? AND key=?`,
              row.scope, row.operation, row.key,
            ).toArray()[0];
            if (existing && (existing.taskId !== row.taskId || existing.requestHash !== row.requestHash)) {
              diagnostics.push({ code: "TOMBSTONE_IDENTITY_CONFLICT", scope: row.scope, operation: row.operation, taskId: row.taskId });
              continue;
            }
            if (!existing) {
              const inserted = this.ctx.storage.sql.exec(
                `INSERT INTO idempotency_tombstones (scope, operation, key, taskId, requestHash, reason, sourceStatus, terminalContext, createdAt, retentionExpiresAt)
                 VALUES (?, ?, ?, ?, ?, 'terminal_retention_expired', ?, ?, ?, ?) RETURNING key`,
                row.scope, row.operation, row.key, row.taskId, row.requestHash, row.status, row.terminalContext, now, now + UNKNOWN_RETENTION_MS,
              ).toArray();
              if (inserted.length !== 1) throw new Error("TERMINAL_TOMBSTONE_INSERT_INTEGRITY_FAILURE");
            }
          }
          const deleted = this.ctx.storage.sql.exec(
            `DELETE FROM idempotency_keys WHERE scope=? AND operation=? AND key=? AND taskId=? AND requestHash=? AND status=? AND expiresAt<=? RETURNING key`,
            row.scope, row.operation, row.key, row.taskId, row.requestHash, row.status, now,
          ).toArray();
          if (deleted.length !== 1) throw new Error("TERMINAL_IDEMPOTENCY_DELETE_INTEGRITY_FAILURE");
        }
      });
    } catch (err) {
      this.safeLog("ALARM_TRANSACTION_FAILED", { error: typeof err?.message === "string" ? err.message : "unknown" });
      throw err;
    }
    for (const item of diagnostics) this.safeLog(item.code, item);
    await this.scheduleAlarm();
  }

  async scheduleAlarm() {
    const now = Date.now();

    // Keep each SELECT independent: the Workers SQLite build limits compound SELECT terms.
    const minConfirmations = this.ctx.storage.sql.exec(
      `SELECT MIN(expiresAt) AS exp FROM confirmations WHERE status='pending' AND expiresAt>?`, now,
    ).one().exp;
    const minIdempotency = this.ctx.storage.sql.exec(
      `SELECT MIN(expiresAt) AS exp FROM idempotency_keys WHERE status IN ('processing','claimed','completed','failed') AND expiresAt>?`, now,
    ).one().exp;
    const minUnknown = this.ctx.storage.sql.exec(
      `SELECT MIN(unknownExpiresAt) AS exp FROM idempotency_keys WHERE status='unknown' AND unknownExpiresAt>?`, now,
    ).one().exp;
    const minClaims = this.ctx.storage.sql.exec(
      `SELECT MIN(claimExpiresAt) AS exp FROM idempotency_keys WHERE claimExpiresAt>?`, now,
    ).one().exp;
    const minLeases = this.ctx.storage.sql.exec(
      `SELECT MIN(leaseExpiresAt) AS exp FROM coordinator_leases WHERE leaseExpiresAt>?`, now,
    ).one().exp;
    const minDedup = this.ctx.storage.sql.exec(
      `SELECT MIN(updatedAt + 86400000) AS exp FROM update_dedup WHERE status IN ('completed','failed') AND updatedAt + 86400000>?`, now,
    ).one().exp;
    const minRetired = this.ctx.storage.sql.exec(
      `SELECT MIN(retiredAt + 2592000000) AS exp FROM update_dedup WHERE status='retired' AND retiredAt IS NOT NULL AND retiredAt + 2592000000>?`, now,
    ).one().exp;

    const candidates = [
      minConfirmations,
      minIdempotency,
      minUnknown,
      minClaims,
      minLeases,
      minDedup,
      minRetired,
    ].filter((exp) => typeof exp === 'number' && Number.isFinite(exp) && exp > now);

    if (candidates.length > 0) {
      await this.ctx.storage.setAlarm(Math.max(now + 1000, Math.min(...candidates)));
    } else {
      await this.ctx.storage.deleteAlarm();
    }
  }

  handleError(err, meta = {}) {
    const message = typeof err?.message === "string" ? err.message : "";
    const known = ["IDEMPOTENCY_CONFLICT", "TASK_MISMATCH", "LEASE_NOT_FOUND", "LEASE_CONFLICT", "LEASE_EXPIRED", "LEASE_OWNED_BY_ANOTHER_WORKER"];
    const code = known.find((candidate) => message.startsWith(candidate));
    if (code) {
      this.safeLog(code, meta);
      return apiError(code, 409);
    }
    this.safeLog("INTERNAL_ERROR", { ...meta, error: message || "unknown" });
    return apiError("INTERNAL_ERROR", 500);
  }

  safeLog(code, meta = {}) {
    const ALLOWED_CODES = ["AUTH_FAILED", "UNHANDLED_ERROR", "INTERNAL_ERROR", "ALARM_TRANSACTION_FAILED", "TOMBSTONE_IDENTITY_CONFLICT", "RECONCILE_FAILED", "IDEMPOTENCY_NOT_FOUND", "IDEMPOTENCY_CONFLICT", "TASK_MISMATCH", "LEASE_EXPIRED_REQUIRES_RECONCILE", "INVALID_STATE", "LEASE_NOT_FOUND", "LEASE_CONFLICT", "LEASE_EXPIRED", "KEY_NOT_FOUND", "HASH_MISMATCH", "INVALID_STATE_FOR_RECONCILE", "INVALID_OUTCOME", "UPDATE_DEDUP_NOT_FOUND_OR_ALREADY_DONE", "UPDATE_DEDUP_INVALID_STATE", "UPDATE_DEDUP_NOT_FOUND", "INVALID_STATE_COMPLETED", "INVALID_STATE_FAILED", "INVALID_STATE_UNKNOWN_REQUIRES_RECONCILE", "LEASE_OWNED_BY_ANOTHER_WORKER", "ORPHANED_LEASE_DETECTED", "TRANSACTION_ROLLBACK", "MUTATION_FAILED", "ROLLBACK_IDEMPOTENCY_UPDATE_FAILED", "ROLLBACK_HISTORY_INSERT_FAILED", "ROLLBACK_DEDUP_UPDATE_FAILED", "ROLLBACK_LEASE_DELETE_FAILED", "ROLLBACK_IDEM_ATTEMPT_UPDATE_FAILED", "ROLLBACK_LEASE_UPDATE_FAILED", "ROLLBACK_LEASE_INSERT_FAILED", "ROLLBACK_IDEM_INSERT_FAILED", "CONCURRENT_CLAIM", "ALREADY_CLAIMED", "REQUIRES_RECONCILE", "ALREADY_COMPLETED", "INVALID_CLAIM_TOKEN", "CLAIM_OWNED_BY_ANOTHER_WORKER", "CLAIM_EXPIRED"];
    const safeCode = ALLOWED_CODES.includes(code) ? code : "UNKNOWN_ERROR";
    const logEntry = { level: "error", code: safeCode };
    if (meta.scope) logEntry.scope = String(meta.scope);
    if (meta.operation) logEntry.operation = String(meta.operation);
    if (meta.taskId) logEntry.taskId = String(meta.taskId);
    if (meta.path) logEntry.path = String(meta.path);
    if (meta.error) logEntry.error = String(meta.error).substring(0, 100);
    console.log(JSON.stringify(logEntry));
  }
}