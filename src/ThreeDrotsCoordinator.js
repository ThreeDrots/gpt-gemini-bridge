import { DurableObject } from "cloudflare:workers";
import { MIGRATIONS, UNKNOWN_RETENTION_MS } from "./migrations.js";
import { placeholderReply, runPreparedExecution } from "./executor.js";
import { sendTelegramMessage } from "./telegram.js";
import { boundJournalContext, boundText, resolveJournalContextLimits, summarizeJournalEntry } from "./journal.js";
import { runWorkers, resolveModelTimeoutMs, GEMINI_DAILY_LIMIT_MAX } from "./model-adapter.js";
import { PARTICIPANT_IDS, WORKER_IDS } from "./workers.js";
import * as pub from "./public/store.js";

const LEASE_MS = 60000;
const CLAIM_MS = 60000;
const EXECUTION_DEADLINE_MS = 5 * 60 * 1000;
const EXECUTION_OVERHEAD_MS = 60 * 1000;
const EXECUTION_PER_WORKER_OVERHEAD_MS = 15 * 1000;

// Sequential workers each get their full model timeout plus overhead, on
// top of a fixed accept/claim/commit allowance. The old flat 5 minutes
// could expire mid-run with up to 6 participants, losing paid answers.
// Minimum stays 5 minutes so single/legacy tasks keep prior semantics.
export function executionDeadlineMsForParticipants(participants, env = {}) {
  const runnable = Array.isArray(participants)
    ? participants.filter((id) => WORKER_IDS.includes(id)).length
    : 0;
  if (!runnable) return EXECUTION_DEADLINE_MS;
  const perWorker = resolveModelTimeoutMs(env) + EXECUTION_PER_WORKER_OVERHEAD_MS;
  return Math.max(EXECUTION_DEADLINE_MS, EXECUTION_OVERHEAD_MS + runnable * perWorker);
}
const PAYLOAD_INITIAL_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const PAYLOAD_TERMINAL_RETENTION_MS = 24 * 60 * 60 * 1000;
const ALARM_EXECUTOR_ID = "alarm-executor-v1";
const ALARM_DELIVERY_ID = "alarm-delivery-v1";
const DELIVERY_LEASE_MS = 30000;
const DELIVERY_BACKOFF_BASE_MS = 5000;
const DELIVERY_BACKOFF_CAP_MS = 15 * 60 * 1000;
const DELIVERY_RESULT_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const GEMINI_CIRCUIT_THRESHOLD = 3;
const GEMINI_CIRCUIT_COOLDOWN_MS = 5 * 60 * 1000;

export function deliveryBackoffMs(attemptCount, retryAfterMs = null) {
  const exponent = Math.min(Math.max(attemptCount - 1, 0), 10);
  const exponential = Math.min(DELIVERY_BACKOFF_BASE_MS * (2 ** exponent), DELIVERY_BACKOFF_CAP_MS);
  const retryAfter = Number.isFinite(retryAfterMs) && retryAfterMs > 0
    ? Math.min(retryAfterMs, 60 * 60 * 1000)
    : 0;
  return Math.max(exponential, retryAfter);
}

function isDeliverableResult(payload, responseData) {
  return typeof payload?.botScope === "string" && payload.botScope.trim() !== "" &&
    Number.isInteger(payload?.updateId) && payload.updateId > 0 &&
    typeof responseData?.chatId === "string" && responseData.chatId.trim() !== "" &&
    typeof responseData?.text === "string" && responseData.text.length > 0 &&
    responseData.text.length <= 32768;
}

function deliveryIdFor(taskId) {
  return `delivery_${taskId}`;
}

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

function validateJournalRecord(rec) {
  if (!rec) return null;
  if (typeof rec !== "object" || Array.isArray(rec)) return "journalRecord must be a plain object";
  if (typeof rec.chatId !== "string" || rec.chatId.trim() === "") return "journalRecord.chatId is required";
  if (!Array.isArray(rec.participants) || rec.participants.some((id) => !PARTICIPANT_IDS.includes(id))) return "journalRecord.participants invalid";
  if (typeof rec.summary !== "string" || rec.summary.trim() === "" || rec.summary.length > 1000) return "journalRecord.summary invalid";
  if (rec.visibility !== undefined && rec.visibility !== "open") return "journalRecord.visibility invalid";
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
    journalRecord: { present: Object.prototype.hasOwnProperty.call(payload, "journalRecord"), value: payload.journalRecord ?? null },
  };
}

function parseStoredJson(value) {
  if (typeof value !== "string") return null;
  return JSON.parse(value);
}

function validateAcceptPayload(payload) {
  if (typeof payload.chatId !== "string" || payload.chatId.trim() === "" || payload.chatId.length > 64) return "Invalid chatId";
  if (!Number.isInteger(payload.updateId) || payload.updateId <= 0) return "Invalid updateId";
  if (typeof payload.normalizedText !== "string" || payload.normalizedText.length > 3800) return "Invalid normalizedText";
  if (typeof payload.modelRoute !== "string" || !/^(system|placeholder|routing_error|all|none|[a-z]+(,[a-z]+)*)$/.test(payload.modelRoute)) return "Invalid modelRoute";
  if (payload.participants !== undefined && payload.participants !== null &&
      (!Array.isArray(payload.participants) || payload.participants.length > 8 ||
       payload.participants.some((id) => !PARTICIPANT_IDS.includes(id)) ||
       new Set(payload.participants).size !== payload.participants.length)) return "Invalid participants";
  if (payload.visibility !== undefined && !["open", "closed"].includes(payload.visibility)) return "Invalid visibility";
  if (!Number.isInteger(payload.payloadVersion) || payload.payloadVersion <= 0) return "Invalid payloadVersion";
  if (!Number.isInteger(payload.contractVersion) || payload.contractVersion <= 0) return "Invalid contractVersion";
  return null;
}

async function claimRequestIdFor(taskId, attempt) {
  const bytes = new TextEncoder().encode(`${taskId}:${attempt}:claim-v1`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function legacyClaimRequestIdFor(taskId, attempt) {
  return `${taskId}:${attempt}:claim-v1`;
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
    const isReconcile = url.pathname === "/reconcile" || url.pathname === "/reconcileTask";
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
      if (url.pathname === "/acceptTask" && request.method === "POST") return await this.handleAcceptTask(payload);
      if (url.pathname === "/claimExecution" && request.method === "POST") return await this.handleClaimExecution(payload);
      if (url.pathname === "/recoverClaim" && request.method === "POST") return await this.handleRecoverClaim(payload);
      if (url.pathname === "/heartbeat" && request.method === "POST") return await this.handleHeartbeat(payload);
      if (url.pathname === "/startExecution" && request.method === "POST") return await this.handleStartExecution(payload);
      if (url.pathname === "/commitResult" && request.method === "POST") return await this.handleCommitResult(payload);
      if (url.pathname === "/claimDelivery" && request.method === "POST") return await this.handleClaimDelivery(payload);
      if (url.pathname === "/recordDeliveryChunk" && request.method === "POST") return await this.handleRecordDeliveryChunk(payload);
      if (url.pathname === "/markDelivered" && request.method === "POST") return await this.handleMarkDelivered(payload);
      if (url.pathname === "/markDeliveryFailed" && request.method === "POST") return await this.handleMarkDeliveryFailed(payload);
      if (url.pathname === "/retirePayload" && request.method === "POST") return await this.handleRetirePayload(payload);
      if ((url.pathname === "/reconcile" || url.pathname === "/reconcileTask") && request.method === "POST") return await this.handleReconcile(payload);

      if (url.pathname.startsWith("/public/") && request.method === "POST") return this.handlePublic(url.pathname.slice(8), payload);
      if (url.pathname === "/reserveModelQuota" && request.method === "POST") return await this.handleReserveModelQuota(payload);
      if (url.pathname === "/recordModelProviderOutcome" && request.method === "POST") return await this.handleRecordModelProviderOutcome(payload);
      if (url.pathname === "/getJournalContext" && request.method === "GET") {
        return this.handleGetJournalContext(url.searchParams);
      }
      if (url.pathname === "/getDeliveryState" && request.method === "GET") {
        return this.handleGetDeliveryState(url.searchParams);
      }
      if (url.pathname === "/getRecoveryState" && request.method === "GET") {
        return this.handleGetRecoveryState(url.searchParams);
      }

      if (url.pathname === "/getStatus" && request.method === "GET") {
        const scope = url.searchParams.get("scope");
        const operation = url.searchParams.get("operation");
        const key = url.searchParams.get("key");
        const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key");
        if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

        const idem = this.ctx.storage.sql.exec(`SELECT status, responseData FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key).toArray()[0];
        if (!idem) return new Response(JSON.stringify({ ok: false, error: { code: "NOT_FOUND" } }), { status: 404 });
        const delivery = this.deliveryStateRow(scope, operation, key);
        return new Response(JSON.stringify({ ok: true, data: { status: idem.status, responseData: idem.responseData ? JSON.parse(idem.responseData) : null, delivery } }), { headers: { "Content-Type": "application/json" } });
      }

      return new Response(JSON.stringify({ ok: false, error: { code: "NOT_FOUND" } }), { status: 404 });
    } catch (err) {
      this.safeLog("UNHANDLED_ERROR", { path: url.pathname });
      return new Response(JSON.stringify({ ok: false, error: { code: "INTERNAL_ERROR" } }), { status: 500 });
    }
  }


  handlePublic(action, payload = {}) {
    const sql = this.ctx.storage.sql;
    const result = this.ctx.storage.transactionSync(() => {
      const now = Number.isInteger(payload.now) ? payload.now : Date.now();
      switch (action) {
        case "ensureUser": {
          const user = pub.ensureUser(sql, payload.telegramUserId, now);
          return { ok: true, data: { user: { id: user.id, referral_code: user.referral_code, age_confirmed: Boolean(user.age_confirmed_at), age_confirmed_at: user.age_confirmed_at ?? null }, balances: pub.getBalances(sql, user.id, now, payload.globalFreeDailyLimit) } };
        }
        case "confirmAge": { const r = pub.confirmAge(sql, payload.ownerId, now); return r.error ? r : { ok: true, data: r }; }
        case "balances": return { ok: true, data: { balances: pub.getBalances(sql, payload.ownerId, now, payload.globalFreeDailyLimit) } };
        case "createGeneration": { const r = pub.createGeneration(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "markRunning": pub.markGenerationRunning(sql, payload.jobId, now); return { ok: true, data: {} };
        case "finishGeneration": { const r = pub.finishGeneration(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "stats": return { ok: true, data: pub.publicStats(sql, { now, globalFreeDailyLimit: payload.globalFreeDailyLimit }) };
        case "gallery": return { ok: true, data: { assets: pub.galleryAssets(sql, payload.ownerId) } };
        case "getAsset": { const r = pub.getAssetForOwner(sql, payload.ownerId, payload.assetId); return r.error ? r : { ok: true, data: { asset: r.asset } }; }
        case "hdUnlock": { const r = pub.hdUnlock(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "createOrder": { const r = pub.createOrder(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "preCheckout": { const r = pub.validatePreCheckout(sql, { ...payload, now }); return r.ok ? { ok: true, data: r } : { error: r.error, status: 409 }; }
        case "applyPayment": { const r = pub.applySuccessfulPayment(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "creditReferral": { const r = pub.creditReferral(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "markWebhookUpdate": return { ok: true, data: pub.markWebhookUpdate(sql, { ...payload, now }) };
        case "completeWebhookUpdate": return { ok: true, data: pub.completeWebhookUpdate(sql, { ...payload, now }) };
        case "verifyWebhookClaim": return { ok: true, data: pub.verifyWebhookClaim(sql, payload) };
        case "rateLimit": return { ok: true, data: pub.checkRateLimit(sql, { ...payload, now }) };
        case "claimGeneration": { const r = pub.claimGeneration(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "getJob": { const r = pub.getJobForOwner(sql, payload.ownerId, payload.jobId); return r.error ? r : { ok: true, data: r }; }
        case "reserveAssistant": { const r = pub.reserveAssistant(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "settleAssistant": return { ok: true, data: pub.settleAssistant(sql, { ...payload, now }) };
        case "deleteAsset": { const r = pub.deleteAsset(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        case "deleteAccount": { const r = pub.deleteAccount(sql, { ...payload, now }); return r.error ? r : { ok: true, data: r }; }
        default: return { error: "NOT_FOUND", status: 404 };
      }
    });
    if (result.error) return apiError(result.error, result.status || 400);
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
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
          if (["result_ready", "delivery_unknown"].includes(idem.status)) return { error: "INVALID_STATE_RESULT_READY", status: 409 };
          if (idem.status === "delivered") return { error: "INVALID_STATE_DELIVERED", status: 409 };
          if (idem.status === "delivery_failed") return { error: "INVALID_STATE_DELIVERY_FAILED", status: 409 };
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
        const leaseExpiresAt = now + LEASE_MS;
        const executionDeadline = now + EXECUTION_DEADLINE_MS;
        const leaseInsert = this.ctx.storage.sql.exec(
          `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline) VALUES (?, ?, ?, ?, ?, ?) RETURNING taskId`,
          taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline,
        ).toArray();
        if (leaseInsert.length !== 1) throw new Error("LEASE_INSERT_INTEGRITY_FAILURE");
        const idemInsert = this.ctx.storage.sql.exec(
          `INSERT INTO idempotency_keys (scope, operation, key, taskId, requestHash, status, attempt, createdAt, expiresAt, unknownSince, unknownExpiresAt, terminalContext, claimEpoch, executionDeadline)
           VALUES (?, ?, ?, ?, ?, 'processing', 1, ?, ?, NULL, NULL, NULL, 0, ?) RETURNING key`,
          scope, operation, key, taskId, requestHash, now, now + 86400000, executionDeadline,
        ).toArray();
        if (idemInsert.length !== 1) throw new Error("IDEMPOTENCY_INSERT_INTEGRITY_FAILURE");
        return { ok: true, data: { taskId, leaseToken, attempt, leaseExpiresAt, executionDeadline } };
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


  // Single fencing transition used by Worker claim/recover endpoints and by
  // Alarm takeover. Modes differ only in who may prepare and whether an
  // expired lease may be rotated; state, epoch and started checks are shared.
  prepareExecutionTransition({
    mode, scope, operation, key, taskId = null, workerId, leaseToken = null,
    attempt = null, claimRequestId, expectedClaimEpoch = null, now = Date.now(),
  }) {
    return this.ctx.storage.transactionSync(() => {
      const idem = this.ctx.storage.sql.exec(
        `SELECT taskId, status, claimToken, claimedBy, claimExpiresAt, attempt,
                claimRequestId, claimEpoch, executionStartedAt, executionDeadline
         FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`,
        scope, operation, key,
      ).toArray()[0];
      if (!idem) return { error: "NOT_FOUND", status: 404 };
      if (taskId && idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
      if (attempt !== null && idem.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
      if (idem.status === "completed" || idem.status === "delivered") return { error: mode === "claim" ? "ALREADY_COMPLETED" : "INVALID_STATE_FOR_RECOVER_CLAIM", status: 409 };
      if (["result_ready", "delivery_unknown", "delivery_failed"].includes(idem.status)) return { error: "INVALID_STATE_RESULT_READY", status: 409 };
      if (idem.status === "failed") return { error: "INVALID_STATE_FAILED", status: 409 };
      if (idem.status === "unknown") return { error: mode === "claim" ? "REQUIRES_RECONCILE" : "INVALID_STATE_FOR_RECOVER_CLAIM", status: 409 };
      if (idem.status !== "processing" && idem.status !== "claimed") {
        return { error: mode === "recover" ? "INVALID_STATE_FOR_RECOVER_CLAIM" : "INVALID_STATE", status: 409 };
      }
      if (idem.executionStartedAt) return { error: "EXECUTION_ALREADY_STARTED", status: 409 };

      const lease = this.ctx.storage.sql.exec(
        `SELECT leaseToken, workerId, attempt, leaseExpiresAt, executionDeadline
         FROM coordinator_leases WHERE taskId=?`, idem.taskId,
      ).toArray()[0];
      const executionDeadline = Number.isInteger(idem.executionDeadline)
        ? idem.executionDeadline
        : (Number.isInteger(lease?.executionDeadline) ? lease.executionDeadline : now + EXECUTION_DEADLINE_MS);
      if (executionDeadline <= now) return { error: "EXECUTION_DEADLINE_EXCEEDED", status: 409 };

      if (mode === "claim") {
        if (!lease) return { error: "LEASE_EXPIRED", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken) return { error: "INVALID_LEASE_TOKEN", status: 403 };
        if (lease.attempt !== idem.attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
        if (idem.status === "claimed") {
          if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) {
            return { error: "CLAIM_EXPIRED", status: 409 };
          }
          return { error: "ALREADY_CLAIMED", status: 409 };
        }
      } else if (mode === "recover") {
        if (idem.status !== "claimed") return { error: "INVALID_STATE_FOR_RECOVER_CLAIM", status: 409 };
        const storedRequest = idem.claimRequestId;
        if (storedRequest !== claimRequestId && storedRequest !== legacyClaimRequestIdFor(idem.taskId, idem.attempt)) {
          return { error: "INVALID_CLAIM_REQUEST", status: 403 };
        }
        if (idem.claimEpoch !== expectedClaimEpoch) return { error: "CLAIM_EPOCH_CONFLICT", status: 409 };
        if (idem.claimedBy !== workerId) return { error: "CLAIM_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (!lease) return { error: "LEASE_NOT_FOUND", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken || lease.attempt !== idem.attempt) {
          return { error: "LEASE_CONFLICT", status: 409 };
        }
        if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
      } else if (mode === "alarm") {
        const due = !lease || lease.leaseExpiresAt <= now ||
          (idem.status === "claimed" && (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now));
        if (!due) return { error: "EXECUTION_NOT_DUE", status: 409 };
        if (expectedClaimEpoch !== null && idem.claimEpoch !== expectedClaimEpoch) {
          return { error: "CLAIM_EPOCH_CONFLICT", status: 409 };
        }
      } else {
        return { error: "INVALID_PREPARE_MODE", status: 400 };
      }

      const currentEpoch = Number.isInteger(idem.claimEpoch) ? idem.claimEpoch : 0;
      const claimEpoch = currentEpoch + 1;
      const claimToken = crypto.randomUUID();
      const claimExpiresAt = Math.min(now + CLAIM_MS, executionDeadline);
      const effectiveLeaseToken = mode === "alarm" ? crypto.randomUUID() : leaseToken;
      const leaseExpiresAt = mode === "alarm"
        ? Math.min(now + LEASE_MS, executionDeadline)
        : lease.leaseExpiresAt;

      let updated;
      if (mode === "claim") {
        updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='claimed', claimToken=?, claimedBy=?, claimExpiresAt=?,
             claimRequestId=?, claimEpoch=?, executionStartedAt=NULL, executionDeadline=?
           WHERE scope=? AND operation=? AND key=? AND status='processing' AND attempt=?
             AND executionStartedAt IS NULL
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING taskId`,
          claimToken, workerId, claimExpiresAt, claimRequestId, claimEpoch, executionDeadline,
          scope, operation, key, idem.attempt, workerId, leaseToken, idem.attempt, now,
        ).toArray();
      } else if (mode === "recover") {
        updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET claimToken=?, claimEpoch=?, claimExpiresAt=?, claimedBy=?, claimRequestId=?
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND status='claimed' AND attempt=?
             AND claimRequestId IN (?, ?) AND claimEpoch=? AND executionStartedAt IS NULL AND claimedBy=?
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING taskId`,
          claimToken, claimEpoch, claimExpiresAt, workerId, claimRequestId,
          scope, operation, key, idem.taskId, idem.attempt,
          claimRequestId, legacyClaimRequestIdFor(idem.taskId, idem.attempt),
          expectedClaimEpoch, workerId, workerId, leaseToken, idem.attempt, now,
        ).toArray();
      } else {
        updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='claimed', claimToken=?, claimedBy=?, claimExpiresAt=?,
             claimRequestId=?, claimEpoch=?, executionDeadline=?
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND status IN ('processing','claimed')
             AND attempt=? AND claimEpoch=? AND executionStartedAt IS NULL
           RETURNING taskId`,
          claimToken, workerId, claimExpiresAt, claimRequestId, claimEpoch, executionDeadline,
          scope, operation, key, idem.taskId, idem.attempt, currentEpoch,
        ).toArray();
      }
      if (updated.length !== 1) {
        return { error: mode === "claim" ? "CONCURRENT_CLAIM" : "CLAIM_EPOCH_CONFLICT", status: 409 };
      }

      if (mode === "alarm") {
        this.ctx.storage.sql.exec(
          `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(taskId) DO UPDATE SET workerId=excluded.workerId, leaseToken=excluded.leaseToken,
             attempt=excluded.attempt, leaseExpiresAt=excluded.leaseExpiresAt,
             executionDeadline=excluded.executionDeadline`,
          idem.taskId, workerId, effectiveLeaseToken, idem.attempt, leaseExpiresAt, executionDeadline,
        );
      }

      return {
        ok: true,
        data: {
          status: "claimed", claimToken, claimExpiresAt, claimRequestId, claimEpoch, executionDeadline,
        },
        prepared: {
          taskId: idem.taskId, attempt: idem.attempt, leaseToken: effectiveLeaseToken,
          leaseExpiresAt, claimToken, claimExpiresAt, claimRequestId, claimEpoch, executionDeadline,
        },
      };
    });
  }

  async handleClaimExecution(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, workerId, leaseToken, claimRequestId: suppliedClaimRequestId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(workerId, "workerId") || validateField(leaseToken, "leaseToken") ||
      (suppliedClaimRequestId === undefined ? null : validateField(suppliedClaimRequestId, "claimRequestId", "string", 512));
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    const identity = this.ctx.storage.sql.exec(
      `SELECT taskId, attempt FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`,
      scope, operation, key,
    ).toArray()[0];
    const claimRequestId = identity ? await claimRequestIdFor(identity.taskId, identity.attempt) : null;
    if (identity && suppliedClaimRequestId !== undefined && suppliedClaimRequestId !== claimRequestId) {
      this.safeLog("INVALID_CLAIM_REQUEST", { scope, operation, taskId: identity.taskId });
      return apiError("INVALID_CLAIM_REQUEST", 403);
    }

    let result;
    try {
      result = this.prepareExecutionTransition({
        mode: "claim", scope, operation, key, workerId, leaseToken, claimRequestId,
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, key });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify({ ok: true, data: result.data }), { headers: { "Content-Type": "application/json" } });
  }

  async handleAcceptTask(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const {
      botScope = "telegram", taskId, workerId, scope, operation, key, requestHash,
      chatId, updateId, normalizedText, modelRoute, payloadVersion, contractVersion,
      participants = null, visibility = "open",
    } = payload;
    const v = validateField(botScope, "botScope") || validateField(taskId, "taskId") ||
      validateField(workerId, "workerId") || validateField(scope, "scope") ||
      validateField(operation, "operation") || validateField(key, "key") ||
      validateField(requestHash, "requestHash", "string", 512) || validateAcceptPayload(payload);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const inbound = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status FROM inbound_updates WHERE botScope=? AND updateId=?`,
          botScope, updateId,
        ).toArray()[0];
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status, attempt, claimEpoch, executionStartedAt, executionDeadline
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];

        if (inbound) {
          if (inbound.requestHash && inbound.requestHash !== requestHash) return { error: "IDEMPOTENCY_CONFLICT", status: 409 };
          if (inbound.taskId && inbound.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
          if (inbound.status === "retired") return { error: "RETIRED", status: 409 };
        }
        const archived = this.ctx.storage.sql.exec(
          `SELECT 1 AS hit FROM dedup_tombstone_intervals
           WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`,
          botScope, updateId, updateId,
        ).toArray()[0];
        if (archived) return { error: "RETIRED", status: 409 };

        if (idem) {
          if (idem.requestHash !== requestHash) return { error: "IDEMPOTENCY_CONFLICT", status: 409 };
          if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
          if (idem.status === "completed") return { error: "INVALID_STATE_COMPLETED", status: 409 };
          if (["result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(idem.status)) {
            // Repeated webhook after result commit: do not re-execute. The
            // caller claims delivery from the outbox (or does nothing when
            // already delivered / permanently failed).
            return {
              ok: true, cached: true,
              data: {
                status: idem.status, taskId, leaseToken: null, attempt: idem.attempt,
                leaseExpiresAt: null, executionDeadline: idem.executionDeadline ?? null,
                claimEpoch: idem.claimEpoch || 0,
                executionStartedAt: idem.executionStartedAt ?? null,
              },
            };
          }
          if (idem.status === "failed") return { error: "INVALID_STATE_FAILED", status: 409 };
          if (idem.status === "unknown") return { error: "INVALID_STATE_UNKNOWN_REQUIRES_RECONCILE", status: 409 };
          if (idem.status !== "processing" && idem.status !== "claimed") return { error: "INVALID_STATE_FOR_ACCEPT", status: 409 };
          const lease = this.ctx.storage.sql.exec(
            `SELECT leaseToken, attempt, leaseExpiresAt, workerId, executionDeadline FROM coordinator_leases WHERE taskId=?`, taskId,
          ).toArray()[0];
          if (!lease) return { error: "LEASE_MISSING", status: 409 };
          if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 409 };
          return {
            ok: true,
            cached: true,
            data: {
              status: idem.status === "claimed" ? "claimed" : "accepted",
              taskId,
              leaseToken: lease.leaseToken,
              attempt: idem.attempt,
              leaseExpiresAt: lease.leaseExpiresAt,
              executionDeadline: idem.executionDeadline || lease.executionDeadline,
              claimEpoch: idem.claimEpoch || 0,
              executionStartedAt: idem.executionStartedAt ?? null,
            },
          };
        }
        if (inbound) return { error: "UPDATE_DEDUP_INVALID_STATE", status: 409 };

        const tombstone = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash FROM idempotency_tombstones WHERE scope=? AND operation=? AND key=?`,
          scope, operation, key,
        ).toArray()[0];
        if (tombstone) return { error: "IDEMPOTENCY_TOMBSTONED", status: 409 };
        const orphanLease = this.ctx.storage.sql.exec(`SELECT taskId FROM coordinator_leases WHERE taskId=?`, taskId).toArray()[0];
        if (orphanLease) return { error: "ORPHANED_LEASE_DETECTED", status: 409 };

        const leaseToken = crypto.randomUUID();
        const attempt = 1;
        const leaseExpiresAt = now + LEASE_MS;
        const executionDeadline = now + executionDeadlineMsForParticipants(participants, this.env);
        const payloadExpiresAt = now + PAYLOAD_INITIAL_RETENTION_MS;

        const leaseInsert = this.ctx.storage.sql.exec(
          `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline)
           VALUES (?, ?, ?, ?, ?, ?) RETURNING taskId`,
          taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline,
        ).toArray();
        if (leaseInsert.length !== 1) throw new Error("LEASE_INSERT_INTEGRITY_FAILURE");

        const idemInsert = this.ctx.storage.sql.exec(
          `INSERT INTO idempotency_keys
             (scope, operation, key, taskId, requestHash, status, attempt, createdAt, expiresAt,
              unknownSince, unknownExpiresAt, terminalContext, claimEpoch, executionDeadline)
           VALUES (?, ?, ?, ?, ?, 'processing', 1, ?, ?, NULL, NULL, NULL, 0, ?) RETURNING key`,
          scope, operation, key, taskId, requestHash, now, now + 86400000, executionDeadline,
        ).toArray();
        if (idemInsert.length !== 1) throw new Error("IDEMPOTENCY_INSERT_INTEGRITY_FAILURE");

        const payloadInsert = this.ctx.storage.sql.exec(
          `INSERT INTO task_payloads
             (taskId, scope, operation, key, chatId, updateId, normalizedText, modelRoute, requestHash,
              payloadVersion, contractVersion, createdAt, payloadExpiresAt, terminalAt, participants, visibility)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?) RETURNING taskId`,
          taskId, scope, operation, key, chatId, updateId, normalizedText, modelRoute, requestHash,
          payloadVersion, contractVersion, now, payloadExpiresAt,
          participants === null ? null : JSON.stringify(participants), visibility,
        ).toArray();
        if (payloadInsert.length !== 1) throw new Error("PAYLOAD_INSERT_INTEGRITY_FAILURE");

        const inboundInsert = this.ctx.storage.sql.exec(
          `INSERT INTO inbound_updates
             (botScope, updateId, chatId, taskId, requestHash, status, outcome, leaseToken, attempt,
              leaseExpiresAt, createdAt, updatedAt, retiredAt)
           VALUES (?, ?, ?, ?, ?, 'processing', 'pending', '', 1, 0, ?, ?, NULL) RETURNING updateId`,
          botScope, updateId, chatId, taskId, requestHash, now, now,
        ).toArray();
        if (inboundInsert.length !== 1) throw new Error("INBOUND_INSERT_INTEGRITY_FAILURE");

        return {
          ok: true,
          data: {
            status: "accepted", taskId, leaseToken, attempt, leaseExpiresAt,
            executionDeadline, claimEpoch: 0, executionStartedAt: null,
          },
        };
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

  async handleRecoverClaim(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, taskId, workerId, leaseToken, attempt, claimRequestId, expectedClaimEpoch } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(taskId, "taskId") || validateField(workerId, "workerId") || validateField(leaseToken, "leaseToken") ||
      validateField(attempt, "attempt", "integer") || validateField(claimRequestId, "claimRequestId", "string", 512) ||
      validateField(expectedClaimEpoch, "expectedClaimEpoch", "integer");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    const expectedClaimRequestId = await claimRequestIdFor(taskId, attempt);
    if (claimRequestId !== expectedClaimRequestId) {
      this.safeLog("INVALID_CLAIM_REQUEST", { scope, operation, taskId });
      return apiError("INVALID_CLAIM_REQUEST", 403);
    }

    let result;
    try {
      result = this.prepareExecutionTransition({
        mode: "recover", scope, operation, key, taskId, workerId, leaseToken,
        attempt, claimRequestId: expectedClaimRequestId, expectedClaimEpoch,
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, taskId });
    }
    if (result.error) {
      this.safeLog(result.error, { scope, operation, taskId });
      return apiError(result.error, result.status);
    }
    await this.scheduleAlarm();
    return new Response(JSON.stringify({ ok: true, data: result.data }), { headers: { "Content-Type": "application/json" } });
  }

  async handleHeartbeat(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, taskId, workerId, leaseToken, claimToken, claimEpoch, attempt } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(taskId, "taskId") || validateField(workerId, "workerId") || validateField(leaseToken, "leaseToken") ||
      validateField(claimToken, "claimToken") || validateField(claimEpoch, "claimEpoch", "integer") ||
      validateField(attempt, "attempt", "integer");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, status, attempt, claimToken, claimedBy, claimExpiresAt, claimEpoch, executionDeadline
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "NOT_FOUND", status: 404 };
        if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
        if (idem.status !== "claimed") return { error: "INVALID_STATE_FOR_HEARTBEAT", status: 409 };
        if (idem.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (idem.claimToken !== claimToken) return { error: "INVALID_CLAIM_TOKEN", status: 403 };
        if (idem.claimEpoch !== claimEpoch) return { error: "INVALID_CLAIM_EPOCH", status: 403 };
        if (idem.claimedBy !== workerId) return { error: "CLAIM_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) return { error: "CLAIM_EXPIRED", status: 409 };
        const lease = this.ctx.storage.sql.exec(
          `SELECT workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline FROM coordinator_leases WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (!lease) return { error: "LEASE_NOT_FOUND", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken || lease.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
        const executionDeadline = idem.executionDeadline || lease.executionDeadline;
        if (!Number.isInteger(executionDeadline) || executionDeadline <= now) {
          return { error: "EXECUTION_DEADLINE_EXCEEDED", status: 409 };
        }
        const leaseExpiresAt = Math.min(now + LEASE_MS, executionDeadline);
        const claimExpiresAt = Math.min(now + CLAIM_MS, executionDeadline);
        const leaseUpdate = this.ctx.storage.sql.exec(
          `UPDATE coordinator_leases SET leaseExpiresAt=?
           WHERE taskId=? AND workerId=? AND leaseToken=? AND attempt=? AND leaseExpiresAt>?
           RETURNING taskId`,
          leaseExpiresAt, taskId, workerId, leaseToken, attempt, now,
        ).toArray();
        if (leaseUpdate.length !== 1) throw new Error("HEARTBEAT_LEASE_UPDATE_FAILED");
        const claimUpdate = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET claimExpiresAt=?
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND status='claimed' AND attempt=?
             AND claimToken=? AND claimEpoch=? AND claimedBy=? AND claimExpiresAt>?
           RETURNING taskId`,
          claimExpiresAt, scope, operation, key, taskId, attempt, claimToken, claimEpoch, workerId, now,
        ).toArray();
        if (claimUpdate.length !== 1) throw new Error("HEARTBEAT_CLAIM_UPDATE_FAILED");
        return { ok: true, data: { status: "claimed", leaseExpiresAt, claimExpiresAt, executionDeadline } };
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

  async handleStartExecution(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, taskId, workerId, leaseToken, claimToken, claimEpoch, attempt } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(taskId, "taskId") || validateField(workerId, "workerId") || validateField(leaseToken, "leaseToken") ||
      validateField(claimToken, "claimToken") || validateField(claimEpoch, "claimEpoch", "integer") ||
      validateField(attempt, "attempt", "integer");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });

    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, status, attempt, claimToken, claimedBy, claimExpiresAt, claimEpoch,
                  executionStartedAt, executionDeadline
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "NOT_FOUND", status: 404 };
        if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
        if (idem.status !== "claimed") return { error: "INVALID_STATE_FOR_START", status: 409 };
        if (idem.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (idem.claimToken !== claimToken) return { error: "INVALID_CLAIM_TOKEN", status: 403 };
        if (idem.claimEpoch !== claimEpoch) return { error: "INVALID_CLAIM_EPOCH", status: 403 };
        if (idem.claimedBy !== workerId) return { error: "CLAIM_OWNED_BY_ANOTHER_WORKER", status: 403 };
        const executionDeadline = idem.executionDeadline;
        const lease = this.ctx.storage.sql.exec(
          `SELECT workerId, leaseToken, attempt, leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (!lease) return { error: "LEASE_NOT_FOUND", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken || lease.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (idem.executionStartedAt) {
          // State report only: alreadyStarted is not permission to rerun.
          return {
            ok: true, cached: true,
            data: {
              status: "claimed", alreadyStarted: true,
              executionStartedAt: idem.executionStartedAt, claimEpoch, executionDeadline,
            },
          };
        }
        if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) return { error: "CLAIM_EXPIRED", status: 409 };
        if (lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };
        if (!Number.isInteger(executionDeadline) || executionDeadline <= now) {
          return { error: "EXECUTION_DEADLINE_EXCEEDED", status: 409 };
        }
        const updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET executionStartedAt=?
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND status='claimed' AND attempt=?
             AND claimToken=? AND claimEpoch=? AND claimedBy=? AND claimExpiresAt>? AND executionStartedAt IS NULL
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING executionStartedAt`,
          now, scope, operation, key, taskId, attempt, claimToken, claimEpoch, workerId, now,
          workerId, leaseToken, attempt, now,
        ).toArray();
        if (updated.length !== 1) return { error: "EXECUTION_START_CONFLICT", status: 409 };
        return { ok: true, data: { status: "claimed", alreadyStarted: false, executionStartedAt: now, claimEpoch, executionDeadline } };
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

  handleGetRecoveryState(searchParams) {
    const scope = searchParams.get("scope");
    const operation = searchParams.get("operation");
    const key = searchParams.get("key");
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    const now = Date.now();
    const idem = this.ctx.storage.sql.exec(
      `SELECT taskId, status, attempt, claimEpoch, claimExpiresAt, executionStartedAt, executionDeadline, responseData
       FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
    ).toArray()[0];
    if (!idem) return apiError("NOT_FOUND", 404);
    const lease = this.ctx.storage.sql.exec(
      `SELECT leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, idem.taskId,
    ).toArray()[0];
    const payload = this.ctx.storage.sql.exec(
      `SELECT payloadExpiresAt, terminalAt FROM task_payloads WHERE taskId=?`, idem.taskId,
    ).toArray()[0];
    const delivery = this.deliveryStateRow(scope, operation, key);
    let classification;
    if (idem.status === "delivered") classification = "delivered";
    else if (idem.status === "result_ready") classification = "result_ready_delivery_pending";
    else if (idem.status === "delivery_unknown") classification = "delivery_unknown_retry";
    else if (idem.status === "delivery_failed") classification = "delivery_failed_terminal";
    else if (idem.status === "completed" || idem.status === "failed") classification = "terminal";
    else if (idem.status === "unknown") classification = "unknown_reconcile";
    else if (idem.executionStartedAt) classification = "started_no_auto_retry";
    else if (idem.status === "claimed") classification = "lost_claim_recoverable";
    else classification = "accepted_not_started";
    return new Response(JSON.stringify({
      ok: true,
      data: {
        status: idem.status === "processing" ? "accepted" : idem.status,
        classification,
        taskId: idem.taskId,
        attempt: idem.attempt,
        claimEpoch: idem.claimEpoch || 0,
        claimExpiresAt: idem.claimExpiresAt ?? null,
        leaseExpiresAt: lease?.leaseExpiresAt ?? null,
        executionStartedAt: idem.executionStartedAt ?? null,
        executionDeadline: idem.executionDeadline ?? null,
        payloadPresent: !!payload,
        payloadExpiresAt: payload?.payloadExpiresAt ?? null,
        terminalAt: payload?.terminalAt ?? null,
        responseData: idem.responseData ? parseStoredJson(idem.responseData) : null,
        delivery,
        now,
      },
    }), { headers: { "Content-Type": "application/json" } });
  }

  async handleRetirePayload(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, taskId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") ||
      validateField(key, "key") || validateField(taskId, "taskId");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const row = this.ctx.storage.sql.exec(
          `SELECT p.taskId, p.payloadExpiresAt, p.terminalAt, i.status
           FROM task_payloads p JOIN idempotency_keys i
             ON i.scope=p.scope AND i.operation=p.operation AND i.key=p.key AND i.taskId=p.taskId
           WHERE p.scope=? AND p.operation=? AND p.key=? AND p.taskId=?`,
          scope, operation, key, taskId,
        ).toArray()[0];
        if (!row) return { ok: true, data: { retired: true, alreadyRetired: true, taskId } };
        if (!["completed", "failed", "result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(row.status) || !row.terminalAt) {
          return { error: "PAYLOAD_NOT_TERMINAL", status: 409 };
        }
        if (row.payloadExpiresAt > now) return { error: "PAYLOAD_RETENTION_ACTIVE", status: 409 };
        const deleted = this.ctx.storage.sql.exec(
          `DELETE FROM task_payloads WHERE taskId=? AND terminalAt IS NOT NULL AND payloadExpiresAt<=? RETURNING taskId`,
          taskId, now,
        ).toArray();
        if (deleted.length !== 1) throw new Error("PAYLOAD_RETIRE_FAILED");
        return { ok: true, data: { retired: true, alreadyRetired: false, taskId } };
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

  async handleCommitResult(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, requestHash, responseData, taskId, leaseToken, attempt, claimToken, claimEpoch, workerId, historyRecord, journalRecord, botScope, updateId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(requestHash, "requestHash") || validateField(taskId, "taskId") || validateField(leaseToken, "leaseToken") ||
      validateField(attempt, "attempt", "integer") || validateField(claimToken, "claimToken") || validateField(workerId, "workerId") ||
      (claimEpoch === undefined ? null : validateField(claimEpoch, "claimEpoch", "integer")) ||
      validatePair(botScope, updateId) || validateResponseData(responseData) || validateHistoryRecord(historyRecord) || validateJournalRecord(journalRecord);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    if (typeof responseData.text === "string" && responseData.text.length > 32768) {
      return apiError("RESPONSE_TEXT_TOO_LONG", 400);
    }

    const deliverable = isDeliverableResult(payload, responseData);
    const committedStatus = deliverable ? "result_ready" : "completed";
    const terminalContext = makeTerminalContext("commitResult", committedStatus, payload);
    const serializedContext = canonicalJson(terminalContext);
    let result;
    try {
      result = this.ctx.storage.transactionSync(() => {
        const now = Date.now();
        const idem = this.ctx.storage.sql.exec(
          `SELECT taskId, requestHash, status, responseData, attempt, claimToken, claimedBy, claimExpiresAt, terminalContext,
                  claimEpoch, executionStartedAt, executionDeadline
           FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
        ).toArray()[0];
        if (!idem) return { error: "IDEMPOTENCY_NOT_FOUND", status: 409 };
        if (idem.taskId !== taskId) return { error: "TASK_MISMATCH", status: 409 };
        if (idem.requestHash !== requestHash) return { error: "IDEMPOTENCY_CONFLICT", status: 409 };

        if (["completed", "result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(idem.status)) {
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
        if ((idem.claimEpoch || 0) > 0 && claimEpoch !== idem.claimEpoch) return { error: "INVALID_CLAIM_EPOCH", status: 403 };
        if (idem.claimedBy !== workerId) return { error: "CLAIM_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (!Number.isInteger(idem.claimExpiresAt) || idem.claimExpiresAt <= now) return { error: "CLAIM_EXPIRED", status: 409 };
        const storedPayload = this.ctx.storage.sql.exec(
          `SELECT taskId FROM task_payloads WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (storedPayload && !idem.executionStartedAt) return { error: "EXECUTION_NOT_STARTED", status: 409 };

        const lease = this.ctx.storage.sql.exec(
          `SELECT workerId, leaseToken, attempt, leaseExpiresAt FROM coordinator_leases WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (!lease) return { error: "LEASE_NOT_FOUND", status: 409 };
        if (lease.workerId !== workerId) return { error: "LEASE_OWNED_BY_ANOTHER_WORKER", status: 403 };
        if (lease.leaseToken !== leaseToken || lease.attempt !== attempt) return { error: "LEASE_CONFLICT", status: 409 };
        if (!Number.isInteger(lease.leaseExpiresAt) || lease.leaseExpiresAt <= now) return { error: "LEASE_EXPIRED", status: 409 };

        if (typeof botScope === "string") {
          const dedup = this.ctx.storage.sql.exec(`SELECT status FROM inbound_updates WHERE botScope=? AND updateId=?`, botScope, updateId).toArray()[0];
          if (dedup && dedup.status === "retired") return { error: "RETIRED", status: 409 };
          const archived = this.ctx.storage.sql.exec(`SELECT 1 AS hit FROM dedup_tombstone_intervals WHERE botScope=? AND sourceScope='telegram' AND sourceEpoch=1 AND rangeStart<=? AND rangeEnd>=?`, botScope, updateId, updateId).toArray()[0];
          if (archived) return { error: "RETIRED", status: 409 };
          if (!dedup || dedup.status !== "processing") return { error: "UPDATE_DEDUP_INVALID_STATE", status: 409 };
        }

        const updated = this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status=?, responseData=?, terminalContext=?, expiresAt=?,
             claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL
           WHERE scope=? AND operation=? AND key=? AND taskId=? AND requestHash=? AND status='claimed'
             AND attempt=? AND claimToken=? AND claimedBy=? AND claimExpiresAt>?
             AND EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId
               AND l.workerId=? AND l.leaseToken=? AND l.attempt=? AND l.leaseExpiresAt>?)
           RETURNING key`,
          committedStatus, JSON.stringify(responseData), serializedContext,
          now + (deliverable ? DELIVERY_RESULT_RETENTION_MS : 86400000),
          scope, operation, key, taskId, requestHash,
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
        this.insertJournalRecord(journalRecord, taskId, now);
        if (deliverable) {
          // Outbox row and result_ready commit atomically, before any send.
          const outboxInsert = this.ctx.storage.sql.exec(
            `INSERT INTO delivery_outbox
               (deliveryId, scope, operation, key, taskId, botScope, updateId, chatId, text,
                status, attemptCount, deliveryEpoch, claimToken, claimedBy, claimExpiresAt,
                nextAttemptAt, lastAttemptStartedAt, lastErrorCode, telegramMessageId,
                createdAt, updatedAt, deliveredAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, NULL, NULL, NULL, ?, NULL, NULL, NULL, ?, ?, NULL)
             RETURNING deliveryId`,
            deliveryIdFor(taskId), scope, operation, key, taskId, botScope, updateId,
            responseData.chatId, responseData.text, now, now, now,
          ).toArray();
          if (outboxInsert.length !== 1) throw new Error("OUTBOX_INSERT_INTEGRITY_FAILURE");
          // inbound stays 'processing' until markDelivered.
        } else if (typeof botScope === "string") {
          const dedupUpdate = this.ctx.storage.sql.exec(
            `UPDATE inbound_updates SET status='completed', outcome='applied', updatedAt=?
             WHERE botScope=? AND updateId=? AND status='processing' RETURNING updateId`, now, botScope, updateId,
          ).toArray();
          if (dedupUpdate.length !== 1) throw new Error("UPDATE_DEDUP_INTEGRITY_FAILURE");
        }
        if (storedPayload) {
          this.ctx.storage.sql.exec(
            `UPDATE task_payloads SET terminalAt=?, payloadExpiresAt=? WHERE taskId=?`,
            now, now + PAYLOAD_TERMINAL_RETENTION_MS, taskId,
          );
          if (!deliverable && typeof botScope !== "string") {
            this.ctx.storage.sql.exec(
              `UPDATE inbound_updates SET status='completed', outcome='applied', updatedAt=?
               WHERE taskId=? AND status='processing'`, now, taskId,
            );
          }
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


  reserveModelQuotaTransition({ provider, limit: requestedLimit, now = Date.now() }) {
    // Defense in depth: Gemini limit is hard-capped at 20 even if a caller
    // passes a larger value.
    const limit = provider === "gemini"
      ? Math.min(requestedLimit, GEMINI_DAILY_LIMIT_MAX)
      : requestedLimit;
    // Gemini free-tier daily quota resets at midnight Pacific time.
    const quotaDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(now));
    return this.ctx.storage.transactionSync(() => {
      if (provider === "gemini") {
        const circuit = this.ctx.storage.sql.exec(
          `SELECT consecutive503, openUntil FROM model_provider_circuit WHERE provider=?`, provider,
        ).toArray()[0];
        if (circuit?.openUntil > now) {
          const row = this.ctx.storage.sql.exec(
            `SELECT usedCount FROM model_quota_usage WHERE provider=? AND quotaDate=?`, provider, quotaDate,
          ).toArray()[0];
          return {
            allowed: false,
            reason: "GEMINI_CIRCUIT_OPEN",
            circuitOpenUntil: circuit.openUntil,
            consecutive503: circuit.consecutive503,
            provider, quotaDate, used: row?.usedCount || 0, limit,
            remaining: Math.max(0, limit - (row?.usedCount || 0)),
          };
        }
        if (circuit?.openUntil && circuit.openUntil <= now) {
          this.ctx.storage.sql.exec(
            `UPDATE model_provider_circuit SET consecutive503=0, openUntil=0, updatedAt=? WHERE provider=?`, now, provider,
          );
        }
      }
      if (limit === 0) {
        const row = this.ctx.storage.sql.exec(
          `SELECT usedCount FROM model_quota_usage WHERE provider=? AND quotaDate=?`, provider, quotaDate,
        ).toArray()[0];
        return { allowed: false, provider, quotaDate, used: row?.usedCount || 0, limit, remaining: 0 };
      }
      const reserved = this.ctx.storage.sql.exec(
        `INSERT INTO model_quota_usage (provider, quotaDate, usedCount, updatedAt)
         VALUES (?, ?, 1, ?)
         ON CONFLICT(provider, quotaDate) DO UPDATE
           SET usedCount = usedCount + 1, updatedAt = excluded.updatedAt
           WHERE usedCount < ?
         RETURNING usedCount`,
        provider, quotaDate, now, limit,
      ).toArray()[0];
      if (reserved) {
        return { allowed: true, provider, quotaDate, used: reserved.usedCount, limit, remaining: Math.max(0, limit - reserved.usedCount) };
      }
      const row = this.ctx.storage.sql.exec(
        `SELECT usedCount FROM model_quota_usage WHERE provider=? AND quotaDate=?`, provider, quotaDate,
      ).toArray()[0];
      return { allowed: false, provider, quotaDate, used: row?.usedCount || 0, limit, remaining: 0 };
    });
  }

  async handleReserveModelQuota(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { provider, limit } = payload;
    if (!PARTICIPANT_IDS.includes(provider) || !Number.isInteger(limit) || limit < 0 || limit > 100000) {
      return apiError("VALIDATION_FAILED", 400);
    }
    const data = this.reserveModelQuotaTransition({ provider, limit });
    return new Response(JSON.stringify({ ok: true, data }), { headers: { "Content-Type": "application/json" } });
  }

  recordModelProviderOutcomeTransition({ provider, status = 0, outcome = "unknown", quotaDate = null, now = Date.now() }) {
    if (provider !== "gemini") return { recorded: false, provider };
    return this.ctx.storage.transactionSync(() => {
      const isUnknown503 = status === 503 && outcome === "unknown";
      const current = this.ctx.storage.sql.exec(
        `SELECT consecutive503 FROM model_provider_circuit WHERE provider=?`, provider,
      ).toArray()[0];
      const consecutive503 = isUnknown503 ? (current?.consecutive503 || 0) + 1 : 0;
      const openUntil = consecutive503 >= GEMINI_CIRCUIT_THRESHOLD
        ? now + GEMINI_CIRCUIT_COOLDOWN_MS
        : 0;
      this.ctx.storage.sql.exec(
        `INSERT INTO model_provider_circuit (provider, consecutive503, openUntil, updatedAt)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(provider) DO UPDATE SET consecutive503=excluded.consecutive503,
           openUntil=excluded.openUntil, updatedAt=excluded.updatedAt`,
        provider, consecutive503, openUntil, now,
      );
      let quotaRefunded = false;
      if (isUnknown503 && typeof quotaDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(quotaDate)) {
        const refunded = this.ctx.storage.sql.exec(
          `UPDATE model_quota_usage SET usedCount=usedCount-1, updatedAt=?
           WHERE provider=? AND quotaDate=? AND usedCount>0 RETURNING usedCount`,
          now, provider, quotaDate,
        ).toArray();
        quotaRefunded = refunded.length === 1;
      }
      return { recorded: true, provider, consecutive503, circuitOpen: openUntil > now, circuitOpenUntil: openUntil || null, quotaRefunded };
    });
  }

  async handleRecordModelProviderOutcome(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { provider, status, outcome, quotaDate } = payload;
    if (provider !== "gemini" || !Number.isInteger(status) || status < 0 || status > 599 ||
        !["unknown", "definite_failure", "success"].includes(outcome) ||
        (quotaDate !== null && quotaDate !== undefined && (typeof quotaDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(quotaDate)))) {
      return apiError("VALIDATION_FAILED", 400);
    }
    const data = this.recordModelProviderOutcomeTransition({ provider, status, outcome, quotaDate: quotaDate ?? null });
    return new Response(JSON.stringify({ ok: true, data }), { headers: { "Content-Type": "application/json" } });
  }

  insertJournalRecord(journalRecord, taskId, now) {
    if (journalRecord === undefined || journalRecord === null) return;
    const inserted = this.ctx.storage.sql.exec(
      `INSERT INTO gang_journal (id, chatId, taskId, participants, summary, visibility, createdAt)
       VALUES (?, ?, ?, ?, ?, 'open', ?) RETURNING id`,
      crypto.randomUUID(), journalRecord.chatId, taskId,
      JSON.stringify(journalRecord.participants), journalRecord.summary, now,
    ).toArray();
    if (inserted.length !== 1) throw new Error("JOURNAL_INSERT_INTEGRITY_FAILURE");
  }

  journalContext(chatId) {
    const limits = resolveJournalContextLimits(this.env);
    const rows = this.ctx.storage.sql.exec(
      `SELECT summary, participants, createdAt FROM gang_journal
       WHERE chatId=? AND visibility='open' ORDER BY createdAt DESC LIMIT 50`, chatId,
    ).toArray().reverse();
    const bounded = boundJournalContext(rows, limits);
    return { chatId, entries: bounded.entries, contextText: bounded.contextText, truncated: bounded.truncated };
  }

  handleGetJournalContext(searchParams) {
    const chatId = searchParams.get("chatId");
    const v = validateField(chatId, "chatId", "string", 64);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    return new Response(JSON.stringify({ ok: true, data: this.journalContext(chatId) }), {
      headers: { "Content-Type": "application/json" },
    });
  }

  deliveryStateRow(scope, operation, key) {
    const row = this.ctx.storage.sql.exec(
      `SELECT deliveryId, taskId, status, attemptCount, deliveryEpoch, claimedBy,
              claimExpiresAt, nextAttemptAt, lastAttemptStartedAt, lastErrorCode,
              telegramMessageId, nextChunkIndex, chunkCount, createdAt, updatedAt, deliveredAt
       FROM delivery_outbox WHERE scope=? AND operation=? AND key=?`,
      scope, operation, key,
    ).toArray()[0];
    return row || null;
  }

  handleGetDeliveryState(searchParams) {
    const scope = searchParams.get("scope");
    const operation = searchParams.get("operation");
    const key = searchParams.get("key");
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    const idem = this.ctx.storage.sql.exec(
      `SELECT taskId, status FROM idempotency_keys WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
    ).toArray()[0];
    if (!idem) return apiError("NOT_FOUND", 404);
    return new Response(JSON.stringify({
      ok: true,
      data: { taskId: idem.taskId, taskStatus: idem.status, delivery: this.deliveryStateRow(scope, operation, key) },
    }), { headers: { "Content-Type": "application/json" } });
  }

  // Claim one delivery attempt. The claim (epoch + token + lease +
  // attemptCount + lastAttemptStartedAt) is recorded before the external
  // send, so a crash after Telegram accepts but before markDelivered leaves
  // a 'sending' row whose lease expiry makes the outcome delivery_unknown
  // and schedules an at-least-once retry. That retry may duplicate.
  claimDeliveryTransition({ scope, operation, key, workerId, now = Date.now() }) {
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec(
        `SELECT o.*, i.status AS taskStatus FROM delivery_outbox o
         JOIN idempotency_keys i ON i.scope=o.scope AND i.operation=o.operation AND i.key=o.key AND i.taskId=o.taskId
         WHERE o.scope=? AND o.operation=? AND o.key=?`, scope, operation, key,
      ).toArray()[0];
      if (!row) return { error: "DELIVERY_NOT_FOUND", status: 404 };
      const base = {
        deliveryId: row.deliveryId, taskId: row.taskId, chatId: row.chatId,
        attemptCount: row.attemptCount, deliveryEpoch: row.deliveryEpoch,
        telegramMessageId: row.telegramMessageId ?? null,
        nextChunkIndex: row.nextChunkIndex ?? 0,
        chunkCount: row.chunkCount ?? null,
        deliveredAt: row.deliveredAt ?? null,
      };
      if (row.status === "delivered") {
        return { ok: true, data: { ...base, status: "delivered", claimed: false, nextAttemptAt: null, claimExpiresAt: null } };
      }
      if (row.status === "delivery_failed") {
        return { ok: true, data: { ...base, status: "delivery_failed", claimed: false, nextAttemptAt: null, claimExpiresAt: null, lastErrorCode: row.lastErrorCode ?? null } };
      }
      if (row.status === "sending" && Number.isInteger(row.claimExpiresAt) && row.claimExpiresAt > now) {
        return { ok: true, data: { ...base, status: "sending", claimed: false, nextAttemptAt: row.claimExpiresAt, claimExpiresAt: row.claimExpiresAt } };
      }
      if ((row.status === "pending" || row.status === "delivery_unknown") && row.nextAttemptAt > now) {
        return { ok: true, data: { ...base, status: row.status, claimed: false, nextAttemptAt: row.nextAttemptAt, claimExpiresAt: null } };
      }
      const previousOutcomeUnknown = row.status === "delivery_unknown" || row.status === "sending";
      const deliveryEpoch = row.deliveryEpoch + 1;
      const attemptCount = row.attemptCount + 1;
      const claimToken = crypto.randomUUID();
      const claimExpiresAt = now + DELIVERY_LEASE_MS;
      const updated = this.ctx.storage.sql.exec(
        `UPDATE delivery_outbox SET status='sending', attemptCount=?, deliveryEpoch=?,
           claimToken=?, claimedBy=?, claimExpiresAt=?, lastAttemptStartedAt=?, updatedAt=?
         WHERE deliveryId=? AND deliveryEpoch=? AND status=?
         RETURNING deliveryId`,
        attemptCount, deliveryEpoch, claimToken, workerId, claimExpiresAt, now, now,
        row.deliveryId, row.deliveryEpoch, row.status,
      ).toArray();
      if (updated.length !== 1) return { error: "DELIVERY_CLAIM_CONFLICT", status: 409 };
      this.ctx.storage.sql.exec(
        `UPDATE idempotency_keys SET status='result_ready'
         WHERE scope=? AND operation=? AND key=? AND status IN ('result_ready','delivery_unknown')`,
        scope, operation, key,
      );
      return {
        ok: true,
        data: {
          ...base, status: "sending", claimed: true, text: row.text,
          attemptCount, deliveryEpoch, claimToken, claimExpiresAt,
          nextAttemptAt: claimExpiresAt, previousOutcomeUnknown,
        },
      };
    });
  }

  recordDeliveryChunkTransition({ scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, nextChunkIndex, chunkCount, telegramMessageId = null, now = Date.now() }) {
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec(
        `SELECT * FROM delivery_outbox WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
      ).toArray()[0];
      if (!row || row.deliveryId !== deliveryId) return { error: "DELIVERY_NOT_FOUND", status: 404 };
      if (row.status !== "sending") return { error: "DELIVERY_NOT_SENDING", status: 409 };
      if (row.deliveryEpoch !== deliveryEpoch || row.claimToken !== claimToken || row.claimedBy !== workerId) {
        return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      }
      if (row.chunkCount !== null && row.chunkCount !== chunkCount) {
        return { error: "DELIVERY_CHUNK_COUNT_CONFLICT", status: 409 };
      }
      if (nextChunkIndex === row.nextChunkIndex && row.telegramMessageId === telegramMessageId) {
        return { ok: true, cached: true, data: { deliveryId, taskId: row.taskId, nextChunkIndex, chunkCount, telegramMessageId } };
      }
      if (nextChunkIndex !== row.nextChunkIndex + 1 || nextChunkIndex > chunkCount) {
        return { error: "DELIVERY_CHUNK_SEQUENCE_CONFLICT", status: 409 };
      }
      const updated = this.ctx.storage.sql.exec(
        `UPDATE delivery_outbox SET nextChunkIndex=?, chunkCount=?, telegramMessageId=?, updatedAt=?
         WHERE deliveryId=? AND status='sending' AND deliveryEpoch=? AND claimToken=? AND claimedBy=?
           AND nextChunkIndex=? RETURNING deliveryId`,
        nextChunkIndex, chunkCount, telegramMessageId, now, deliveryId,
        deliveryEpoch, claimToken, workerId, row.nextChunkIndex,
      ).toArray();
      if (updated.length !== 1) return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      return { ok: true, data: { deliveryId, taskId: row.taskId, nextChunkIndex, chunkCount, telegramMessageId } };
    });
  }

  async handleRecordDeliveryChunk(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, nextChunkIndex, chunkCount, telegramMessageId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") ||
      validateField(key, "key") || validateField(deliveryId, "deliveryId") ||
      validateField(workerId, "workerId") || validateField(claimToken, "claimToken") ||
      validateField(deliveryEpoch, "deliveryEpoch", "integer") ||
      validateField(nextChunkIndex, "nextChunkIndex", "integer") ||
      validateField(chunkCount, "chunkCount", "integer") ||
      (telegramMessageId === undefined || telegramMessageId === null ? null : validateField(telegramMessageId, "telegramMessageId", "integer")) ||
      (nextChunkIndex > chunkCount ? "nextChunkIndex exceeds chunkCount" : null);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    let result;
    try {
      result = this.recordDeliveryChunkTransition({
        scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch,
        nextChunkIndex, chunkCount, telegramMessageId: telegramMessageId ?? null,
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) return apiError(result.error, result.status);
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async handleClaimDelivery(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, workerId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") ||
      validateField(key, "key") || validateField(workerId, "workerId");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    let result;
    try {
      result = this.claimDeliveryTransition({ scope, operation, key, workerId });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) return apiError(result.error, result.status);
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  markDeliveredTransition({ scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, telegramMessageId = null, now = Date.now() }) {
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec(
        `SELECT * FROM delivery_outbox WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
      ).toArray()[0];
      if (!row || row.deliveryId !== deliveryId) return { error: "DELIVERY_NOT_FOUND", status: 404 };
      if (row.status === "delivered") {
        if (row.deliveryEpoch === deliveryEpoch &&
            (telegramMessageId === null || row.telegramMessageId === telegramMessageId)) {
          return { ok: true, cached: true, data: { status: "delivered", deliveryId, taskId: row.taskId, deliveryEpoch: row.deliveryEpoch, attemptCount: row.attemptCount, telegramMessageId: row.telegramMessageId ?? null, deliveredAt: row.deliveredAt } };
        }
        return { error: "DELIVERY_ALREADY_DELIVERED", status: 409 };
      }
      if (row.status !== "sending") return { error: "DELIVERY_NOT_SENDING", status: 409 };
      if (row.deliveryEpoch !== deliveryEpoch || row.claimToken !== claimToken || row.claimedBy !== workerId) {
        return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      }
      // Even if the delivery lease expired while Telegram was answering,
      // the current epoch/token holder may still mark delivered: fencing is
      // epoch+token, and nobody else has claimed a newer epoch yet. If a
      // newer epoch exists, the check above rejects this stale holder.
      const updated = this.ctx.storage.sql.exec(
        `UPDATE delivery_outbox SET status='delivered', claimToken=NULL, claimedBy=NULL,
           claimExpiresAt=NULL, telegramMessageId=?, deliveredAt=?, updatedAt=?, lastErrorCode=NULL
         WHERE deliveryId=? AND status='sending' AND deliveryEpoch=? AND claimToken=? AND claimedBy=?
         RETURNING deliveryId`,
        telegramMessageId, now, now, deliveryId, deliveryEpoch, claimToken, workerId,
      ).toArray();
      if (updated.length !== 1) return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      const taskUpdated = this.ctx.storage.sql.exec(
        `UPDATE idempotency_keys SET status='delivered', expiresAt=?
         WHERE scope=? AND operation=? AND key=? AND status IN ('result_ready','delivery_unknown')
         RETURNING key`,
        now + 86400000, scope, operation, key,
      ).toArray();
      if (taskUpdated.length !== 1) throw new Error("DELIVERED_TASK_UPDATE_FAILED");
      this.ctx.storage.sql.exec(
        `UPDATE inbound_updates SET status='completed', outcome='applied', updatedAt=?
         WHERE botScope=? AND updateId=? AND status='processing'`,
        now, row.botScope, row.updateId,
      );
      return { ok: true, data: { status: "delivered", deliveryId, taskId: row.taskId, deliveryEpoch, attemptCount: row.attemptCount, telegramMessageId, deliveredAt: now } };
    });
  }

  async handleMarkDelivered(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, telegramMessageId } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") ||
      validateField(key, "key") || validateField(deliveryId, "deliveryId") ||
      validateField(workerId, "workerId") || validateField(claimToken, "claimToken") ||
      validateField(deliveryEpoch, "deliveryEpoch", "integer") ||
      (telegramMessageId === undefined || telegramMessageId === null ? null : validateField(telegramMessageId, "telegramMessageId", "integer"));
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    let result;
    try {
      result = this.markDeliveredTransition({
        scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch,
        telegramMessageId: telegramMessageId ?? null,
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) return apiError(result.error, result.status);
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  markDeliveryFailedTransition({ scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, outcome, errorCode, retryAfterMs = null, now = Date.now() }) {
    return this.ctx.storage.transactionSync(() => {
      const row = this.ctx.storage.sql.exec(
        `SELECT * FROM delivery_outbox WHERE scope=? AND operation=? AND key=?`, scope, operation, key,
      ).toArray()[0];
      if (!row || row.deliveryId !== deliveryId) return { error: "DELIVERY_NOT_FOUND", status: 404 };
      if (row.status === "delivered") return { error: "DELIVERY_ALREADY_DELIVERED", status: 409 };
      if (row.status !== "sending") return { error: "DELIVERY_NOT_SENDING", status: 409 };
      if (row.deliveryEpoch !== deliveryEpoch || row.claimToken !== claimToken || row.claimedBy !== workerId) {
        return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      }
      const permanent = outcome === "permanent_failure";
      const unknown = outcome === "unknown";
      const nextStatus = permanent ? "delivery_failed" : (unknown ? "delivery_unknown" : "pending");
      const taskStatus = permanent ? "delivery_failed" : (unknown ? "delivery_unknown" : "result_ready");
      const backoffMs = permanent ? null : deliveryBackoffMs(row.attemptCount, retryAfterMs);
      const nextAttemptAt = permanent ? now : now + backoffMs;
      const updated = this.ctx.storage.sql.exec(
        `UPDATE delivery_outbox SET status=?, claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL,
           nextAttemptAt=?, lastErrorCode=?, updatedAt=?
         WHERE deliveryId=? AND status='sending' AND deliveryEpoch=? AND claimToken=? AND claimedBy=?
         RETURNING deliveryId`,
        nextStatus, nextAttemptAt, errorCode, now, deliveryId, deliveryEpoch, claimToken, workerId,
      ).toArray();
      if (updated.length !== 1) return { error: "DELIVERY_FENCING_CONFLICT", status: 403 };
      this.ctx.storage.sql.exec(
        `UPDATE idempotency_keys SET status=?, expiresAt=?
         WHERE scope=? AND operation=? AND key=? AND status IN ('result_ready','delivery_unknown')`,
        taskStatus, permanent ? now + 86400000 : now + DELIVERY_RESULT_RETENTION_MS,
        scope, operation, key,
      );
      if (permanent) {
        this.ctx.storage.sql.exec(
          `UPDATE inbound_updates SET status='failed', outcome='failed', updatedAt=?
           WHERE botScope=? AND updateId=? AND status='processing'`,
          now, row.botScope, row.updateId,
        );
      }
      return {
        ok: true,
        data: {
          status: nextStatus, deliveryId, taskId: row.taskId, deliveryEpoch,
          attemptCount: row.attemptCount, nextAttemptAt: permanent ? null : nextAttemptAt,
          backoffMs, lastErrorCode: errorCode,
        },
      };
    });
  }

  async handleMarkDeliveryFailed(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch, outcome, errorCode, retryAfterMs } = payload;
    const v = validateField(scope, "scope") || validateField(operation, "operation") ||
      validateField(key, "key") || validateField(deliveryId, "deliveryId") ||
      validateField(workerId, "workerId") || validateField(claimToken, "claimToken") ||
      validateField(deliveryEpoch, "deliveryEpoch", "integer") ||
      (!["definite_failure", "unknown", "permanent_failure"].includes(outcome) ? "Invalid outcome" : null) ||
      (typeof errorCode !== "string" || !/^[A-Z0-9_]{1,80}$/.test(errorCode) ? "Invalid errorCode" : null) ||
      (retryAfterMs === undefined || retryAfterMs === null || (Number.isFinite(retryAfterMs) && retryAfterMs >= 0) ? null : "Invalid retryAfterMs");
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    let result;
    try {
      result = this.markDeliveryFailedTransition({
        scope, operation, key, deliveryId, workerId, claimToken, deliveryEpoch,
        outcome, errorCode, retryAfterMs: retryAfterMs ?? null,
      });
    } catch (err) {
      return this.handleError(err, { scope, operation, key });
    }
    if (result.error) return apiError(result.error, result.status);
    await this.scheduleAlarm();
    return new Response(JSON.stringify(result), { headers: { "Content-Type": "application/json" } });
  }

  async handleReconcile(payload) {
    const vp = validatePayload(payload);
    if (vp) return apiError("INVALID_PAYLOAD", 400);
    const { scope, operation, key, requestHash, actualOutcome, resolvedData, failureData, taskId, historyRecord, journalRecord, botScope, updateId } = payload;
    const normalizedFailure = actualOutcome === "failed" ? normalizeFailureData(failureData) : null;
    const v = validateField(scope, "scope") || validateField(operation, "operation") || validateField(key, "key") ||
      validateField(requestHash, "requestHash") || validateField(taskId, "taskId") || validatePair(botScope, updateId) ||
      (actualOutcome === "applied" ? validateResponseData(resolvedData) : null) ||
      (actualOutcome === "failed" && !normalizedFailure ? "failureData must contain code, category and only approved optional fields" : null) ||
      validateHistoryRecord(historyRecord) || validateJournalRecord(journalRecord);
    if (v) return new Response(JSON.stringify({ ok: false, error: { code: "VALIDATION_FAILED", message: v } }), { status: 400 });
    if (actualOutcome !== "applied" && actualOutcome !== "failed") return apiError("INVALID_OUTCOME", 400);
    if (actualOutcome === "applied" && typeof resolvedData?.text === "string" && resolvedData.text.length > 32768) {
      return apiError("RESPONSE_TEXT_TOO_LONG", 400);
    }

    const deliverable = actualOutcome === "applied" && isDeliverableResult(payload, resolvedData);
    const nextStatus = actualOutcome === "applied" ? (deliverable ? "result_ready" : "completed") : "failed";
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

        if (["completed", "failed", "result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(idem.status)) {
          if (typeof idem.terminalContext !== "string") return { error: "TERMINAL_CONTEXT_UNVERIFIABLE", status: 409 };
          let stored;
          try { stored = parseStoredJson(idem.responseData); } catch { return { error: "STORED_RESULT_INVALID", status: 500 }; }
          const statusMatches = idem.status === nextStatus ||
            (deliverable && ["result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(idem.status));
          if (statusMatches && sameJson(stored, nextData) && sameJson(JSON.parse(idem.terminalContext), terminalContext)) {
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
          const dedup = this.ctx.storage.sql.exec(`SELECT status FROM inbound_updates WHERE botScope=? AND updateId=?`, botScope, updateId).toArray()[0];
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
          nextStatus, JSON.stringify(nextData), serializedContext,
          now + (deliverable ? DELIVERY_RESULT_RETENTION_MS : 86400000),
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
        if (actualOutcome === "applied") this.insertJournalRecord(journalRecord, taskId, now);
        if (deliverable) {
          const outboxInsert = this.ctx.storage.sql.exec(
            `INSERT INTO delivery_outbox
               (deliveryId, scope, operation, key, taskId, botScope, updateId, chatId, text,
                status, attemptCount, deliveryEpoch, claimToken, claimedBy, claimExpiresAt,
                nextAttemptAt, lastAttemptStartedAt, lastErrorCode, telegramMessageId,
                createdAt, updatedAt, deliveredAt)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 0, 0, NULL, NULL, NULL, ?, NULL, NULL, NULL, ?, ?, NULL)
             RETURNING deliveryId`,
            deliveryIdFor(taskId), scope, operation, key, taskId, botScope, updateId,
            resolvedData.chatId, resolvedData.text, now, now, now,
          ).toArray();
          if (outboxInsert.length !== 1) throw new Error("OUTBOX_INSERT_INTEGRITY_FAILURE");
        } else if (typeof botScope === "string") {
          const dedupUpdate = this.ctx.storage.sql.exec(
            `UPDATE inbound_updates SET status=?, outcome=?, updatedAt=?
             WHERE botScope=? AND updateId=? AND status='processing' RETURNING updateId`,
            nextStatus, actualOutcome === "applied" ? "applied" : "failed", now, botScope, updateId,
          ).toArray();
          if (dedupUpdate.length !== 1) throw new Error("UPDATE_DEDUP_INTEGRITY_FAILURE");
        }
        const storedPayload = this.ctx.storage.sql.exec(
          `SELECT taskId FROM task_payloads WHERE taskId=?`, taskId,
        ).toArray()[0];
        if (storedPayload) {
          this.ctx.storage.sql.exec(
            `UPDATE task_payloads SET terminalAt=?, payloadExpiresAt=? WHERE taskId=?`,
            now, now + PAYLOAD_TERMINAL_RETENTION_MS, taskId,
          );
          if (!deliverable && typeof botScope !== "string") {
            this.ctx.storage.sql.exec(
              `UPDATE inbound_updates SET status=?, outcome=?, updatedAt=?
               WHERE taskId=? AND status IN ('processing','unknown')`,
              nextStatus, actualOutcome === "applied" ? "applied" : "failed", now, taskId,
            );
          }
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


  async recoverDueExecutions(now = Date.now()) {
    const rows = this.ctx.storage.sql.exec(
      `SELECT i.scope, i.operation, i.key, i.taskId, i.requestHash, i.status, i.attempt,
              i.claimEpoch, i.claimRequestId, i.executionDeadline,
              p.chatId, p.updateId, p.normalizedText, p.modelRoute, p.participants, p.visibility
       FROM idempotency_keys i
       JOIN task_payloads p ON p.taskId=i.taskId
       LEFT JOIN coordinator_leases l ON l.taskId=i.taskId
       WHERE i.status IN ('processing','claimed')
         AND i.executionStartedAt IS NULL
         AND i.executionDeadline > ?
         AND (l.taskId IS NULL OR l.leaseExpiresAt <= ?
              OR i.status='claimed' AND (i.claimExpiresAt IS NULL OR i.claimExpiresAt <= ?))
       ORDER BY i.executionDeadline ASC
       LIMIT 10`,
      now, now, now,
    ).toArray();

    for (const row of rows) {
      const payload = {
        chatId: row.chatId,
        updateId: row.updateId,
        operation: row.operation,
        normalizedText: row.normalizedText,
        modelRoute: row.modelRoute,
        participants: row.participants ? JSON.parse(row.participants) : null,
        visibility: row.visibility || "open",
      };
      try {
        const claimRequestId = await claimRequestIdFor(row.taskId, row.attempt);
        await runPreparedExecution({
          payload,
          prepare: async () => {
            const transition = this.prepareExecutionTransition({
              mode: "alarm",
              scope: row.scope,
              operation: row.operation,
              key: row.key,
              taskId: row.taskId,
              workerId: ALARM_EXECUTOR_ID,
              attempt: row.attempt,
              claimRequestId,
              expectedClaimEpoch: row.claimEpoch || 0,
              now,
            });
            if (transition.error) {
              const error = new Error(transition.error);
              error.code = transition.error;
              throw error;
            }
            const prepared = transition.prepared;
            const started = await this.handleStartExecution({
              scope: row.scope, operation: row.operation, key: row.key, taskId: row.taskId,
              workerId: ALARM_EXECUTOR_ID, leaseToken: prepared.leaseToken,
              claimToken: prepared.claimToken, claimEpoch: prepared.claimEpoch, attempt: prepared.attempt,
            });
            const startedBody = await started.json();
            if (!started.ok || startedBody.data?.alreadyStarted) {
              const error = new Error(startedBody.error?.code || "EXECUTION_ALREADY_STARTED");
              error.code = startedBody.error?.code || "EXECUTION_ALREADY_STARTED";
              throw error;
            }
            return prepared;
          },
          execute: async (taskPayload, prepared, signal) => {
            if (taskPayload.modelRoute === "routing_error") return taskPayload.normalizedText;
            if (taskPayload.operation === "telegram_start" || taskPayload.modelRoute === "system" ||
                taskPayload.modelRoute === "placeholder" || !taskPayload.normalizedText) {
              return placeholderReply(taskPayload);
            }
            // Closed tasks are fully isolated: no journal read or write.
            const journalContextText = taskPayload.visibility === "closed"
              ? ""
              : this.journalContext(taskPayload.chatId).contextText;
            const result = await runWorkers({
              env: this.env, payload: taskPayload, journalContextText,
              deadlineAt: prepared?.executionDeadline ?? row.executionDeadline ?? null,
              reserveQuota: async ({ provider, limit }) => this.reserveModelQuotaTransition({ provider, limit }),
              recordProviderOutcome: async (outcome) => this.recordModelProviderOutcomeTransition(outcome),
              signal,
            });
            return result.reply;
          },
          heartbeat: async (prepared) => {
            const beat = await this.handleHeartbeat({
              scope: row.scope, operation: row.operation, key: row.key, taskId: row.taskId,
              workerId: ALARM_EXECUTOR_ID, leaseToken: prepared.leaseToken,
              claimToken: prepared.claimToken, claimEpoch: prepared.claimEpoch, attempt: prepared.attempt,
            });
            if (!beat.ok) {
              const body = await beat.json().catch(() => null);
              const error = new Error(body?.error?.code || "HEARTBEAT_FAILED");
              error.code = body?.error?.code || "HEARTBEAT_FAILED";
              throw error;
            }
            return beat;
          },
          finalize: async (prepared, reply) => {
            const committed = await this.handleCommitResult({
              scope: row.scope, operation: row.operation, key: row.key, requestHash: row.requestHash,
              responseData: { chatId: row.chatId, updateId: row.updateId, text: reply },
              taskId: row.taskId, leaseToken: prepared.leaseToken, attempt: prepared.attempt,
              claimToken: prepared.claimToken, claimEpoch: prepared.claimEpoch, workerId: ALARM_EXECUTOR_ID,
              historyRecord: row.visibility === "closed" ? null : { chatId: row.chatId, model: row.modelRoute, role: "assistant", content: boundText(reply, 4000) },
              journalRecord: row.visibility === "closed" || row.operation === "telegram_start" || row.modelRoute === "routing_error" || !row.normalizedText ? null : {
                chatId: row.chatId,
                participants: payload.participants || [],
                summary: summarizeJournalEntry({
                  taskText: row.normalizedText, reply, participants: payload.participants || [],
                }),
                visibility: "open",
              },
              botScope: "telegram", updateId: row.updateId,
            });
            if (!committed.ok) {
              const body = await committed.json().catch(() => null);
              const error = new Error(body?.error?.code || "ALARM_RECOVERY_COMMIT_FAILED");
              error.code = body?.error?.code || "ALARM_RECOVERY_COMMIT_FAILED";
              throw error;
            }
            return committed;
          },
        });
      } catch (err) {
        if (["EXECUTION_NOT_DUE", "CLAIM_EPOCH_CONFLICT", "EXECUTION_ALREADY_STARTED"].includes(err?.code)) continue;
        this.safeLog("ALARM_RECOVERY_FAILED", {
          scope: row.scope, operation: row.operation, taskId: row.taskId,
          error: typeof err?.message === "string" ? err.message : "unknown",
        });
      }
    }
  }


  async deliverDueOutbox(now = Date.now()) {
    const rows = this.ctx.storage.sql.exec(
      `SELECT scope, operation, key, taskId FROM delivery_outbox
       WHERE (status IN ('pending','delivery_unknown') AND nextAttemptAt<=?)
          OR (status='sending' AND (claimExpiresAt IS NULL OR claimExpiresAt<=?))
       ORDER BY nextAttemptAt ASC
       LIMIT 10`, now, now,
    ).toArray();
    for (const row of rows) {
      const claimed = this.claimDeliveryTransition({
        scope: row.scope, operation: row.operation, key: row.key,
        workerId: ALARM_DELIVERY_ID, now: Date.now(),
      });
      if (claimed.error || !claimed.data?.claimed) continue;
      const delivery = claimed.data;
      try {
        const sent = await sendTelegramMessage(this.env, delivery.chatId, delivery.text, {
          startChunkIndex: delivery.nextChunkIndex ?? 0,
          expectedChunkCount: delivery.chunkCount ?? null,
          previousMessageId: delivery.telegramMessageId ?? null,
          onChunkSent: async ({ nextChunkIndex, chunkCount, messageId }) => {
            const result = this.recordDeliveryChunkTransition({
              scope: row.scope, operation: row.operation, key: row.key,
              deliveryId: delivery.deliveryId, workerId: ALARM_DELIVERY_ID,
              claimToken: delivery.claimToken, deliveryEpoch: delivery.deliveryEpoch,
              nextChunkIndex, chunkCount, telegramMessageId: messageId,
            });
            if (result.error) {
              const error = new Error(result.error);
              error.code = result.error;
              error.outcome = "unknown";
              throw error;
            }
            return result;
          },
        });
        const marked = this.markDeliveredTransition({
          scope: row.scope, operation: row.operation, key: row.key,
          deliveryId: delivery.deliveryId, workerId: ALARM_DELIVERY_ID,
          claimToken: delivery.claimToken, deliveryEpoch: delivery.deliveryEpoch,
          telegramMessageId: sent.messageId,
        });
        if (marked.error) {
          // Send succeeded but marking was fenced out (a newer epoch owns
          // delivery now). The newer attempt may duplicate; that is the
          // documented at-least-once window, not a lost result.
          this.safeLog("DELIVERY_MARK_FENCED", { scope: row.scope, operation: row.operation, taskId: row.taskId });
        }
      } catch (err) {
        const failed = this.markDeliveryFailedTransition({
          scope: row.scope, operation: row.operation, key: row.key,
          deliveryId: delivery.deliveryId, workerId: ALARM_DELIVERY_ID,
          claimToken: delivery.claimToken, deliveryEpoch: delivery.deliveryEpoch,
          outcome: err?.outcome || "unknown",
          errorCode: /^[A-Z0-9_]{1,80}$/.test(err?.errorCode || "") ? err.errorCode : "TELEGRAM_SEND_UNKNOWN",
          retryAfterMs: err?.retryAfterMs ?? null,
        });
        if (failed.error) {
          this.safeLog("DELIVERY_MARK_FENCED", { scope: row.scope, operation: row.operation, taskId: row.taskId });
        }
      }
    }
  }

  async alarm() {
    const now = Date.now();
    const diagnostics = [];
    await this.recoverDueExecutions(now);
    await this.deliverDueOutbox(Date.now());
    try {
      this.ctx.storage.transactionSync(() => {
        this.ctx.storage.sql.exec(
          `UPDATE delivery_outbox SET status='delivery_unknown', claimToken=NULL, claimedBy=NULL,
             claimExpiresAt=NULL, nextAttemptAt=?, lastErrorCode='DELIVERY_CLAIM_EXPIRED_UNKNOWN', updatedAt=?
           WHERE status='sending' AND (claimExpiresAt IS NULL OR claimExpiresAt<=?)`, now, now, now,
        );
        this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='delivery_unknown'
           WHERE status='result_ready' AND EXISTS (
             SELECT 1 FROM delivery_outbox o
             WHERE o.scope=idempotency_keys.scope AND o.operation=idempotency_keys.operation
               AND o.key=idempotency_keys.key AND o.status='delivery_unknown'
               AND o.lastErrorCode='DELIVERY_CLAIM_EXPIRED_UNKNOWN'
           )`,
        );
        this.ctx.storage.sql.exec(
          `UPDATE idempotency_keys SET status='unknown', unknownSince=COALESCE(unknownSince, ?),
             unknownExpiresAt=COALESCE(unknownExpiresAt, ?), claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL
           WHERE status IN ('processing','claimed') AND (
             NOT EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=idempotency_keys.taskId AND l.leaseExpiresAt>?)
             OR (status='claimed' AND (claimExpiresAt IS NULL OR claimExpiresAt<=?))
           ) AND (
             executionStartedAt IS NOT NULL
             OR NOT EXISTS (SELECT 1 FROM task_payloads p WHERE p.taskId=idempotency_keys.taskId)
             OR executionDeadline IS NULL OR executionDeadline<=?
           )`, now, now + UNKNOWN_RETENTION_MS, now, now, now,
        );
        this.ctx.storage.sql.exec(
          `DELETE FROM task_payloads WHERE terminalAt IS NOT NULL AND payloadExpiresAt<=?`, now,
        );
        this.ctx.storage.sql.exec(`DELETE FROM coordinator_leases WHERE leaseExpiresAt<=?`, now);
        this.ctx.storage.sql.exec(`UPDATE confirmations SET status='expired' WHERE expiresAt<=? AND status='pending'`, now);
        this.ctx.storage.sql.exec(`DELETE FROM confirmations WHERE expiresAt<=? AND status='expired'`, now);
        this.ctx.storage.sql.exec(`UPDATE inbound_updates SET status='retired', retiredAt=?, leaseToken='', leaseExpiresAt=0 WHERE updatedAt<=? AND status IN ('completed','failed')`, now, now - 86400000);
        const expiredRetired = this.ctx.storage.sql.exec(
          `SELECT botScope, updateId FROM inbound_updates WHERE status='retired' AND retiredAt IS NOT NULL AND retiredAt<=? ORDER BY botScope, updateId`, now - 30 * 86400000,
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
          this.ctx.storage.sql.exec(`DELETE FROM inbound_updates WHERE botScope=? AND updateId=? AND status='retired'`, row.botScope, row.updateId);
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
           FROM idempotency_keys WHERE status IN ('completed','failed','delivered','delivery_failed') AND expiresAt<=?`, now,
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
          this.ctx.storage.sql.exec(
            `DELETE FROM delivery_outbox WHERE scope=? AND operation=? AND key=? AND taskId=?
               AND status IN ('delivered','delivery_failed')`,
            row.scope, row.operation, row.key, row.taskId,
          );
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
    await this.scheduleAlarm(diagnostics.length ? 60000 : 1000);
  }

  async scheduleAlarm(minDelayMs = 1000) {
    const now = Date.now();
    const queries = [
      `SELECT MIN(expiresAt) AS exp FROM confirmations WHERE status='pending'`,
      `SELECT MIN(leaseExpiresAt) AS exp FROM coordinator_leases`,
      `SELECT MIN(claimExpiresAt) AS exp FROM idempotency_keys WHERE status='claimed'`,
      `SELECT MIN(executionDeadline) AS exp FROM idempotency_keys WHERE status IN ('processing','claimed')`,
      `SELECT MIN(unknownExpiresAt) AS exp FROM idempotency_keys i
        WHERE i.status='unknown'
          AND NOT EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=i.taskId AND l.leaseExpiresAt>${now})
          AND (i.claimExpiresAt IS NULL OR i.claimExpiresAt<=${now})`,
      `SELECT MIN(expiresAt) AS exp FROM idempotency_keys i
        WHERE i.status IN ('completed','failed','delivered','delivery_failed')
          AND NOT EXISTS (SELECT 1 FROM coordinator_leases l WHERE l.taskId=i.taskId AND l.leaseExpiresAt>${now})
          AND (i.claimExpiresAt IS NULL OR i.claimExpiresAt<=${now})`,
      `SELECT MIN(payloadExpiresAt) AS exp FROM task_payloads WHERE terminalAt IS NOT NULL`,
      `SELECT MIN(updatedAt + 86400000) AS exp FROM inbound_updates WHERE status IN ('completed','failed')`,
      `SELECT MIN(retiredAt + 2592000000) AS exp FROM inbound_updates WHERE status='retired' AND retiredAt IS NOT NULL`,
      `SELECT MIN(nextAttemptAt) AS exp FROM delivery_outbox WHERE status IN ('pending','delivery_unknown')`,
      `SELECT MIN(claimExpiresAt) AS exp FROM delivery_outbox WHERE status='sending'`,
    ];
    const candidates = queries
      .map((query) => this.ctx.storage.sql.exec(query).one().exp)
      .filter((exp) => typeof exp === "number" && Number.isFinite(exp));

    if (candidates.length > 0) {
      const next = Math.min(...candidates);
      // Overdue work is due ASAP; it must never disappear from the schedule.
      await this.ctx.storage.setAlarm(next <= now ? now + Math.max(1000, minDelayMs) : Math.max(now + 1000, next));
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
    const ALLOWED_CODES = ["AUTH_FAILED", "UNHANDLED_ERROR", "INTERNAL_ERROR", "ALARM_TRANSACTION_FAILED", "TOMBSTONE_IDENTITY_CONFLICT", "RECONCILE_FAILED", "IDEMPOTENCY_NOT_FOUND", "IDEMPOTENCY_CONFLICT", "TASK_MISMATCH", "LEASE_EXPIRED_REQUIRES_RECONCILE", "INVALID_STATE", "LEASE_NOT_FOUND", "LEASE_CONFLICT", "LEASE_EXPIRED", "KEY_NOT_FOUND", "HASH_MISMATCH", "INVALID_STATE_FOR_RECONCILE", "INVALID_OUTCOME", "UPDATE_DEDUP_NOT_FOUND_OR_ALREADY_DONE", "UPDATE_DEDUP_INVALID_STATE", "UPDATE_DEDUP_NOT_FOUND", "INVALID_STATE_COMPLETED", "INVALID_STATE_FAILED", "INVALID_STATE_UNKNOWN_REQUIRES_RECONCILE", "LEASE_OWNED_BY_ANOTHER_WORKER", "ORPHANED_LEASE_DETECTED", "TRANSACTION_ROLLBACK", "MUTATION_FAILED", "ROLLBACK_IDEMPOTENCY_UPDATE_FAILED", "ROLLBACK_HISTORY_INSERT_FAILED", "ROLLBACK_DEDUP_UPDATE_FAILED", "ROLLBACK_LEASE_DELETE_FAILED", "ROLLBACK_IDEM_ATTEMPT_UPDATE_FAILED", "ROLLBACK_LEASE_UPDATE_FAILED", "ROLLBACK_LEASE_INSERT_FAILED", "ROLLBACK_IDEM_INSERT_FAILED", "CONCURRENT_CLAIM", "ALREADY_CLAIMED", "REQUIRES_RECONCILE", "ALREADY_COMPLETED", "INVALID_CLAIM_TOKEN", "CLAIM_OWNED_BY_ANOTHER_WORKER", "CLAIM_EXPIRED", "INVALID_CLAIM_EPOCH", "CLAIM_EPOCH_CONFLICT", "EXECUTION_ALREADY_STARTED", "EXECUTION_NOT_STARTED", "EXECUTION_DEADLINE_EXCEEDED", "PAYLOAD_NOT_TERMINAL", "PAYLOAD_RETENTION_ACTIVE", "INVALID_CLAIM_REQUEST", "DELIVERY_MARK_FENCED", "DELIVERY_NOT_FOUND", "DELIVERY_FENCING_CONFLICT", "INVALID_STATE_RESULT_READY", "INVALID_STATE_DELIVERED", "INVALID_STATE_DELIVERY_FAILED"];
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