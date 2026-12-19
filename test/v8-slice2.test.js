import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import { runMigrations, deliveryBackoffMs } from "../src/ThreeDrotsCoordinator.js";
import { MIGRATIONS } from "../src/migrations.js";
import { resolveHeartbeatIntervalMs, MAX_HEARTBEAT_INTERVAL_MS } from "../src/executor.js";
import { sendTelegramMessage } from "../src/telegram.js";
import {
  claimDelivery,
  recordDeliveryChunk,
  markDelivered,
  markDeliveryFailed,
  getDeliveryState,
  getStatus,
} from "../coordinator/client.js";

const INTERNAL = { Authorization: "Bearer test_secret" };
const RECONCILE = { Authorization: "Bearer test_reconcile_secret" };
const json = (value) => JSON.stringify(value);

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
}
function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}
async function acceptPayload(updateId, overrides = {}) {
  const payload = {
    chatId: "123", updateId, operation: "telegram_message", normalizedText: "hello",
    modelRoute: "placeholder", payloadVersion: 1, contractVersion: 1, ...overrides,
  };
  return {
    botScope: "telegram", taskId: `telegram_${updateId}`, workerId: "telegram-worker-v1",
    scope: `telegram:${payload.chatId}`, operation: payload.operation, key: String(updateId),
    requestHash: await sha256(canonicalJson(payload)), ...payload,
  };
}
function stubFor(name) {
  return env.THREE_DROTS_COORDINATOR.get(env.THREE_DROTS_COORDINATOR.idFromName(`v8s2-${name}`));
}
async function post(stub, path, body, headers = INTERNAL) {
  const res = await stub.fetch(`https://do/${path}`, { method: "POST", headers, body: json(body) });
  return { res, body: await res.json() };
}
async function resultReady(name, updateId) {
  const stub = stubFor(name);
  const payload = await acceptPayload(updateId);
  const accepted = await post(stub, "acceptTask", payload);
  expect(accepted.res.status).toBe(200);
  const claimRequestId = await sha256(`${payload.taskId}:1:claim-v1`);
  const claimed = await post(stub, "claimExecution", {
    scope: payload.scope, operation: payload.operation, key: payload.key,
    workerId: payload.workerId, leaseToken: accepted.body.data.leaseToken, claimRequestId,
  });
  expect(claimed.res.status).toBe(200);
  const started = await post(stub, "startExecution", {
    scope: payload.scope, operation: payload.operation, key: payload.key, taskId: payload.taskId,
    workerId: payload.workerId, leaseToken: accepted.body.data.leaseToken,
    claimToken: claimed.body.data.claimToken, claimEpoch: claimed.body.data.claimEpoch, attempt: 1,
  });
  expect(started.res.status).toBe(200);
  const commitBody = {
    scope: payload.scope, operation: payload.operation, key: payload.key,
    requestHash: payload.requestHash,
    responseData: { chatId: "123", updateId, text: `reply ${updateId}` },
    taskId: payload.taskId, leaseToken: accepted.body.data.leaseToken, attempt: 1,
    claimToken: claimed.body.data.claimToken, claimEpoch: claimed.body.data.claimEpoch,
    workerId: payload.workerId,
    historyRecord: { chatId: "123", model: "placeholder", role: "assistant", content: `reply ${updateId}` },
    botScope: "telegram", updateId,
  };
  const committed = await post(stub, "commitResult", commitBody);
  expect(committed.res.status).toBe(200);
  return { stub, payload, accepted: accepted.body.data, claimed: claimed.body.data, commitBody };
}
function deliveryIdentity(payload, claim, workerId = "telegram-worker-v1") {
  return {
    scope: payload.scope, operation: payload.operation, key: payload.key,
    deliveryId: claim.deliveryId, workerId, claimToken: claim.claimToken,
    deliveryEpoch: claim.deliveryEpoch,
  };
}
async function claim(stub, payload, workerId = "telegram-worker-v1") {
  return post(stub, "claimDelivery", {
    scope: payload.scope, operation: payload.operation, key: payload.key, workerId,
  });
}

describe("Three Drots V8 slice 2 outbox", () => {
  it("commitResult atomically creates result_ready + outbox; exact repeat and repeat accept do not duplicate", async () => {
    const { stub, payload, commitBody } = await resultReady("commit-outbox", 8201);
    const repeat = await post(stub, "commitResult", commitBody);
    expect(repeat.res.status).toBe(200);
    expect(repeat.body.cached).toBe(true);
    const acceptAgain = await post(stub, "acceptTask", payload);
    expect(acceptAgain.res.status).toBe(200);
    expect(acceptAgain.body.data).toMatchObject({ status: "result_ready", leaseToken: null, leaseExpiresAt: null });
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key='8201'`).one().status).toBe("result_ready");
      expect(state.storage.sql.exec(`SELECT status FROM inbound_updates WHERE updateId=8201`).one().status).toBe("processing");
      const outbox = state.storage.sql.exec(`SELECT status, text, attemptCount, deliveryEpoch FROM delivery_outbox WHERE taskId=?`, payload.taskId).toArray();
      expect(outbox).toEqual([{ status: "pending", text: "reply 8201", attemptCount: 0, deliveryEpoch: 0 }]);
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM chat_history WHERE content='reply 8201'`).one().n).toBe(1);
    });
  });

  it("claim + markDelivered fences, is idempotent, and delivered is never reclaimed", async () => {
    const { stub, payload } = await resultReady("delivered", 8202);
    const claimed = await claim(stub, payload);
    expect(claimed.res.status).toBe(200);
    expect(claimed.body.data).toMatchObject({ status: "sending", claimed: true, attemptCount: 1, deliveryEpoch: 1, previousOutcomeUnknown: false });
    const foreign = await post(stub, "markDelivered", {
      ...deliveryIdentity(payload, claimed.body.data), claimToken: "foreign", telegramMessageId: 9,
    });
    expect(foreign.res.status).toBe(403);
    const marked = await post(stub, "markDelivered", {
      ...deliveryIdentity(payload, claimed.body.data), telegramMessageId: 9,
    });
    expect(marked.res.status).toBe(200);
    expect(marked.body.data.status).toBe("delivered");
    const markedAgain = await post(stub, "markDelivered", {
      ...deliveryIdentity(payload, claimed.body.data), telegramMessageId: 9,
    });
    expect(markedAgain.res.status).toBe(200);
    expect(markedAgain.body.cached).toBe(true);
    const reclaim = await claim(stub, payload);
    expect(reclaim.body.data).toMatchObject({ status: "delivered", claimed: false, telegramMessageId: 9 });
    const acceptAgain = await post(stub, "acceptTask", payload);
    expect(acceptAgain.body.data.status).toBe("delivered");
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM inbound_updates WHERE updateId=8202`).one().status).toBe("completed");
    });
  });

  it("parallel claimDelivery grants exactly one sender", async () => {
    const { stub, payload } = await resultReady("claim-race", 8203);
    const [a, b] = await Promise.all([claim(stub, payload, "worker-a"), claim(stub, payload, "worker-b")]);
    const claimed = [a.body.data, b.body.data].filter((d) => d.claimed);
    const waiting = [a.body.data, b.body.data].filter((d) => !d.claimed);
    expect(claimed).toHaveLength(1);
    expect(waiting).toHaveLength(1);
    expect(waiting[0].status).toBe("sending");
    expect(waiting[0].claimToken).toBeUndefined();
  });

  it("definite failure backs off to pending and retry knows previous outcome was not unknown", async () => {
    const { stub, payload } = await resultReady("definite", 8204);
    const first = (await claim(stub, payload)).body.data;
    const before = Date.now();
    const failed = await post(stub, "markDeliveryFailed", {
      ...deliveryIdentity(payload, first), outcome: "definite_failure", errorCode: "TELEGRAM_HTTP_429", retryAfterMs: 60000,
    });
    expect(failed.res.status).toBe(200);
    expect(failed.body.data.status).toBe("pending");
    expect(failed.body.data.nextAttemptAt).toBeGreaterThanOrEqual(before + 60000);
    const notDue = await claim(stub, payload);
    expect(notDue.body.data).toMatchObject({ status: "pending", claimed: false });
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET nextAttemptAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const second = (await claim(stub, payload)).body.data;
    expect(second).toMatchObject({ claimed: true, attemptCount: 2, deliveryEpoch: 2, previousOutcomeUnknown: false });
  });

  it("persists sent chunk progress and retry resumes without replaying earlier chunks", async () => {
    const { stub, payload } = await resultReady("chunk-progress", 8215);
    const first = (await claim(stub, payload)).body.data;
    expect(first).toMatchObject({ nextChunkIndex: 0, chunkCount: null, telegramMessageId: null });
    const foreign = await post(stub, "recordDeliveryChunk", {
      ...deliveryIdentity(payload, first), claimToken: "foreign", nextChunkIndex: 1, chunkCount: 3, telegramMessageId: 51,
    });
    expect(foreign.res.status).toBe(403);
    const skipped = await post(stub, "recordDeliveryChunk", {
      ...deliveryIdentity(payload, first), nextChunkIndex: 2, chunkCount: 3, telegramMessageId: 52,
    });
    expect(skipped.res.status).toBe(409);
    const checkpoint = await post(stub, "recordDeliveryChunk", {
      ...deliveryIdentity(payload, first), nextChunkIndex: 1, chunkCount: 3, telegramMessageId: 51,
    });
    expect(checkpoint.res.status).toBe(200);
    expect(checkpoint.body.data).toMatchObject({ nextChunkIndex: 1, chunkCount: 3, telegramMessageId: 51 });
    const failed = await post(stub, "markDeliveryFailed", {
      ...deliveryIdentity(payload, first), outcome: "unknown", errorCode: "TELEGRAM_HTTP_503_UNKNOWN",
    });
    expect(failed.body.data.status).toBe("delivery_unknown");
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET nextAttemptAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const second = (await claim(stub, payload)).body.data;
    expect(second).toMatchObject({ claimed: true, nextChunkIndex: 1, chunkCount: 3, telegramMessageId: 51 });
    const nextCheckpoint = await post(stub, "recordDeliveryChunk", {
      ...deliveryIdentity(payload, second), nextChunkIndex: 2, chunkCount: 3, telegramMessageId: 52,
    });
    expect(nextCheckpoint.res.status).toBe(200);
    await runInDurableObject(stub, (_i, state) => {
      const row = state.storage.sql.exec(`SELECT nextChunkIndex, chunkCount, telegramMessageId FROM delivery_outbox WHERE taskId=?`, payload.taskId).one();
      expect(row).toEqual({ nextChunkIndex: 2, chunkCount: 3, telegramMessageId: 52 });
    });
  });

  it("unknown failure becomes delivery_unknown with backoff and honest previousOutcomeUnknown", async () => {
    const { stub, payload } = await resultReady("unknown", 8205);
    const first = (await claim(stub, payload)).body.data;
    const failed = await post(stub, "markDeliveryFailed", {
      ...deliveryIdentity(payload, first), outcome: "unknown", errorCode: "TELEGRAM_NETWORK_UNKNOWN",
    });
    expect(failed.body.data.status).toBe("delivery_unknown");
    expect(failed.body.data.backoffMs).toBe(5000);
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key='8205'`).one().status).toBe("delivery_unknown");
      state.storage.sql.exec(`UPDATE delivery_outbox SET nextAttemptAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const second = (await claim(stub, payload)).body.data;
    expect(second.previousOutcomeUnknown).toBe(true);
  });

  it("crash after claim/send before mark: expired sending retries via Alarm and may duplicate, result not lost", async () => {
    const { stub, payload } = await resultReady("crash-window", 8206);
    const first = (await claim(stub, payload)).body.data;
    expect(first.claimed).toBe(true);
    // Simulate: Telegram accepted this send, then the worker died before mark.
    let telegramSends = 1;
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET claimExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => {
      telegramSends += 1;
      return new Response(JSON.stringify({ ok: true, result: { message_id: 77 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    try {
      await runInDurableObject(stub, async (instance) => instance.alarm());
    } finally {
      globalThis.fetch = originalFetch;
    }
    // At-least-once: the retry is a second visible message. No exactly-once claim.
    expect(telegramSends).toBe(2);
    await runInDurableObject(stub, (_i, state) => {
      const row = state.storage.sql.exec(`SELECT status, attemptCount, deliveryEpoch, telegramMessageId FROM delivery_outbox WHERE taskId=?`, payload.taskId).one();
      expect(row).toMatchObject({ status: "delivered", attemptCount: 2, deliveryEpoch: 2, telegramMessageId: 77 });
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key='8206'`).one().status).toBe("delivered");
    });
  });

  it("stale delivery holder cannot mark after a newer epoch claims; same-epoch late mark still works", async () => {
    const { stub, payload } = await resultReady("stale-holder", 8207);
    const first = (await claim(stub, payload, "worker-a")).body.data;
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET claimExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const second = (await claim(stub, payload, "worker-b")).body.data;
    expect(second.deliveryEpoch).toBe(2);
    const stale = await post(stub, "markDelivered", {
      ...deliveryIdentity(payload, first, "worker-a"), telegramMessageId: 1,
    });
    expect(stale.res.status).toBe(403);
    const marked = await post(stub, "markDelivered", {
      ...deliveryIdentity(payload, second, "worker-b"), telegramMessageId: 2,
    });
    expect(marked.res.status).toBe(200);

    const late = await resultReady("late-mark", 8208);
    const lateClaim = (await claim(late.stub, late.payload)).body.data;
    await runInDurableObject(late.stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET claimExpiresAt=? WHERE taskId=?`, Date.now() - 1, late.payload.taskId);
    });
    const lateMarked = await post(late.stub, "markDelivered", {
      ...deliveryIdentity(late.payload, lateClaim), telegramMessageId: 3,
    });
    expect(lateMarked.res.status).toBe(200);
  });

  it("permanent failure is terminal delivery_failed and never retries", async () => {
    const { stub, payload } = await resultReady("permanent", 8209);
    const first = (await claim(stub, payload)).body.data;
    const failed = await post(stub, "markDeliveryFailed", {
      ...deliveryIdentity(payload, first), outcome: "permanent_failure", errorCode: "TELEGRAM_HTTP_403",
    });
    expect(failed.body.data).toMatchObject({ status: "delivery_failed", nextAttemptAt: null });
    const reclaim = await claim(stub, payload);
    expect(reclaim.body.data).toMatchObject({ status: "delivery_failed", claimed: false });
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key='8209'`).one().status).toBe("delivery_failed");
      expect(state.storage.sql.exec(`SELECT status FROM inbound_updates WHERE updateId=8209`).one().status).toBe("failed");
    });
  });

  it("Alarm delivers pending outbox and scheduleAlarm includes outbox due time", async () => {
    const { stub, payload } = await resultReady("alarm-deliver", 8210);
    await runInDurableObject(stub, async (instance, state) => {
      await instance.scheduleAlarm();
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
    const originalFetch = globalThis.fetch;
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ ok: true, result: { message_id: 55 } }), { status: 200, headers: { "Content-Type": "application/json" } });
    });
    try {
      await runInDurableObject(stub, async (instance) => instance.alarm());
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(calls).toEqual([expect.objectContaining({ chat_id: "123", text: "reply 8210" })]);
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM delivery_outbox WHERE taskId=?`, payload.taskId).one().status).toBe("delivered");
    });
  });

  it("reconcile applied with a Telegram result creates outbox instead of completed", async () => {
    const stub = stubFor("reconcile-outbox");
    const payload = await acceptPayload(8211);
    const accepted = await post(stub, "acceptTask", payload);
    const claimRequestId = await sha256(`${payload.taskId}:1:claim-v1`);
    const claimed = await post(stub, "claimExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      workerId: payload.workerId, leaseToken: accepted.body.data.leaseToken, claimRequestId,
    });
    await post(stub, "startExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key, taskId: payload.taskId,
      workerId: payload.workerId, leaseToken: accepted.body.data.leaseToken,
      claimToken: claimed.body.data.claimToken, claimEpoch: claimed.body.data.claimEpoch, attempt: 1,
    });
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, Date.now() - 1, payload.key);
    });
    await runInDurableObject(stub, async (instance) => instance.alarm());
    const reconciled = await post(stub, "reconcile", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      requestHash: payload.requestHash, actualOutcome: "applied",
      resolvedData: { chatId: "123", updateId: 8211, text: "reconciled reply" },
      taskId: payload.taskId, botScope: "telegram", updateId: 8211,
    }, RECONCILE);
    expect(reconciled.res.status).toBe(200);
    await runInDurableObject(stub, (_i, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key='8211'`).one().status).toBe("result_ready");
      expect(state.storage.sql.exec(`SELECT status, text FROM delivery_outbox WHERE taskId=?`, payload.taskId).one())
        .toMatchObject({ status: "pending", text: "reconciled reply" });
    });
  });

  it("migrates populated V8 to V9 preserving rows, tombstones, related tables and indexes; rerun is idempotent", async () => {
    const stub = stubFor("migration-v8-v9");
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      const objects = sql.exec(
        `SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('trigger','table') ORDER BY type DESC, name`,
      ).toArray();
      for (const object of objects) sql.exec(`DROP ${object.type === "trigger" ? "TRIGGER" : "TABLE"} IF EXISTS "${object.name}"`);
      const now = 1700000000000;
      runMigrations(sql, MIGRATIONS.slice(0, 8), now);
      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(8);

      // Every V8 idempotency status, with claim/unknown/terminal fields set.
      const idemRows = [
        ["7001", "processing", null, null, null, null],
        ["7002", "claimed", "claim-7002", "worker-a", now + 60000, null],
        ["7003", "completed", null, null, null, '{"chatId":"123","text":"done"}'],
        ["7004", "failed", null, null, null, null],
        ["7005", "unknown", "claim-7005", "worker-b", now - 1000, null],
      ];
      for (const [key, status, claimToken, claimedBy, claimExpiresAt, responseData] of idemRows) {
        sql.exec(
          `INSERT INTO idempotency_keys
             (scope, operation, key, taskId, requestHash, responseData, status, expiresAt, createdAt, attempt,
              claimToken, claimedBy, claimExpiresAt, unknownSince, unknownExpiresAt, terminalContext,
              claimRequestId, claimEpoch, executionStartedAt, executionDeadline)
           VALUES ('telegram:123','telegram_message',?,?,'hash-' || ?,?,?,?, ?,2,?,?,?,?,?,?,?,?,?,?)`,
          key, `telegram_${key}`, key, responseData, status, now + 86400000, now - 5000,
          claimToken, claimedBy, claimExpiresAt,
          status === "unknown" ? now - 4000 : null,
          status === "unknown" ? now + 604800000 : null,
          status === "unknown" ? '{"reason":"lease-expired"}' : null,
          `claim-req-${key}`, 3, now - 3000, now + 300000,
        );
      }
      // Tombstones for every V8 sourceStatus.
      for (const [key, sourceStatus] of [["7101", "unknown"], ["7102", "completed"], ["7103", "failed"]]) {
        sql.exec(
          `INSERT INTO idempotency_tombstones
             (scope, operation, key, taskId, requestHash, reason, sourceStatus, terminalContext, createdAt, retentionExpiresAt)
           VALUES ('telegram:123','telegram_message',?,?,'hash-' || ?,'expired',?,'{"kept":true}',?,?)`,
          key, `telegram_${key}`, key, sourceStatus, now - 2000, now + 86400000,
        );
      }
      // Related tables: inbound dedup in several states, payload, lease,
      // history, note, confirmation, dedup interval.
      const inboundRows = [
        [7001, "processing", "pending", null], [7003, "completed", "applied", null],
        [7004, "failed", "failed", null], [7005, "unknown", "pending", null],
        [7006, "retired", "applied", now - 1000],
      ];
      for (const [updateId, status, outcome, retiredAt] of inboundRows) {
        sql.exec(
          `INSERT INTO inbound_updates
             (botScope, updateId, chatId, taskId, requestHash, status, outcome, leaseToken, attempt, leaseExpiresAt, createdAt, updatedAt, retiredAt)
           VALUES ('telegram',?,'123',?,'hash-' || ?,?,?,'lease-' || ?,1,?,?,?,?)`,
          updateId, `telegram_${updateId}`, updateId, status, outcome, updateId,
          now + 60000, now - 5000, now - 1000, retiredAt,
        );
      }
      sql.exec(
        `INSERT INTO task_payloads
           (taskId, scope, operation, key, chatId, updateId, normalizedText, modelRoute, requestHash,
            payloadVersion, contractVersion, createdAt, payloadExpiresAt, terminalAt)
         VALUES ('telegram_7002','telegram:123','telegram_message','7002','123',7002,'hello v8','placeholder','hash-7002',1,1,?,?,NULL)`,
        now - 5000, now + 86400000,
      );
      sql.exec(
        `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt, executionDeadline)
         VALUES ('telegram_7002','worker-a','lease-7002',2,?,?)`,
        now + 60000, now + 300000,
      );
      sql.exec(`INSERT INTO chat_history (id, chatId, model, role, content, createdAt) VALUES ('h1','123','placeholder','assistant','done',?)`, now - 4000);
      sql.exec(`INSERT INTO project_notes (id, text, tags, createdAt, updatedAt, createdBy, sourceChatId) VALUES ('n1','keep me','v8',?,?,'anya','123')`, now - 4000, now - 1000);
      sql.exec(`INSERT INTO confirmations (id, chatId, actionType, status, payload, expiresAt, createdAt) VALUES ('c1','123','deploy','pending','{}',?,?)`, now + 60000, now - 4000);
      sql.exec(`INSERT INTO dedup_tombstone_intervals (botScope, sourceScope, sourceEpoch, rangeStart, rangeEnd, createdAt) VALUES ('telegram','telegram:123',1,6000,6010,?)`, now - 4000);

      const snapshot = () => ({
        idem: sql.exec(`SELECT * FROM idempotency_keys ORDER BY key`).toArray(),
        tombstones: sql.exec(`SELECT * FROM idempotency_tombstones ORDER BY key`).toArray(),
        inbound: sql.exec(`SELECT * FROM inbound_updates ORDER BY updateId`).toArray(),
        payloads: sql.exec(`SELECT taskId, scope, operation, key, chatId, updateId, normalizedText, modelRoute, requestHash, payloadVersion, contractVersion, createdAt, payloadExpiresAt, terminalAt FROM task_payloads ORDER BY taskId`).toArray(),
        leases: sql.exec(`SELECT * FROM coordinator_leases ORDER BY taskId`).toArray(),
        history: sql.exec(`SELECT * FROM chat_history ORDER BY id`).toArray(),
        notes: sql.exec(`SELECT * FROM project_notes ORDER BY id`).toArray(),
        confirmations: sql.exec(`SELECT * FROM confirmations ORDER BY id`).toArray(),
        intervals: sql.exec(`SELECT * FROM dedup_tombstone_intervals ORDER BY rangeStart`).toArray(),
      });
      const before = snapshot();
      expect(before.idem.map((r) => r.status)).toEqual(["processing", "claimed", "completed", "failed", "unknown"]);
      expect(before.tombstones.map((r) => r.sourceStatus)).toEqual(["unknown", "completed", "failed"]);

      runMigrations(sql, MIGRATIONS, now + 1000);
      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(12);
      // All pre-existing values survive the table rebuilds byte for byte.
      expect(snapshot()).toEqual(before);
      // Legacy completed is not backfilled into invented deliveries.
      expect(sql.exec(`SELECT COUNT(*) AS n FROM delivery_outbox`).one().n).toBe(0);
      // Indexes on rebuilt and new tables exist.
      const indexes = sql.exec(
        `SELECT name FROM sqlite_master WHERE type='index' AND name NOT LIKE 'sqlite_%' ORDER BY name`,
      ).toArray().map((r) => r.name);
      for (const name of [
        "idx_idem_status_expiry", "idx_idem_expiry", "idx_idem_task", "idx_idem_unknown_expiry",
        "idx_idem_claim_expiry", "idx_idem_deadline", "idx_tombstone_task", "idx_tombstone_expiry",
        "idx_outbox_due", "idx_outbox_claim_expiry", "idx_outbox_task",
        "idx_inbound_status_updated", "idx_inbound_task", "idx_task_payload_expiry",
      ]) expect(indexes).toContain(name);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM migration_audit WHERE migrationVersion=9`).one().n).toBe(1);

      // Rerunning the full migration set changes nothing.
      runMigrations(sql, MIGRATIONS, now + 2000);
      runMigrations(sql, MIGRATIONS, now + 3000);
      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(12);
      expect(snapshot()).toEqual(before);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM delivery_outbox`).one().n).toBe(0);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM migration_audit WHERE migrationVersion=9`).one().n).toBe(1);

      // New V9 statuses are accepted by the rebuilt CHECK constraints.
      sql.exec(
        `INSERT INTO idempotency_keys
           (scope, operation, key, taskId, requestHash, responseData, status, expiresAt, createdAt, attempt, claimEpoch)
         VALUES ('telegram:123','telegram_message','7007','telegram_7007','hash-7007','{"text":"ready"}','result_ready',?,?,1,1)`,
        now + 86400000, now,
      );
      sql.exec(
        `INSERT INTO idempotency_tombstones
           (scope, operation, key, taskId, requestHash, reason, sourceStatus, terminalContext, createdAt, retentionExpiresAt)
         VALUES ('telegram:123','telegram_message','7104','telegram_7104','hash-7104','expired','delivered',NULL,?,?)`,
        now, now + 86400000,
      );
      expect(sql.exec(`SELECT status FROM idempotency_keys WHERE key='7007'`).one().status).toBe("result_ready");
    });
  });

  it("backoff grows exponentially, caps, and honors retry_after", () => {
    expect(deliveryBackoffMs(1)).toBe(5000);
    expect(deliveryBackoffMs(2)).toBe(10000);
    expect(deliveryBackoffMs(3)).toBe(20000);
    expect(deliveryBackoffMs(30)).toBe(15 * 60 * 1000);
    expect(deliveryBackoffMs(1, 60000)).toBe(60000);
    expect(deliveryBackoffMs(1, 999999999)).toBe(60 * 60 * 1000);
  });

  it("heartbeat interval is capped below the 60s lease", () => {
    expect(MAX_HEARTBEAT_INTERVAL_MS).toBe(30000);
    expect(resolveHeartbeatIntervalMs(120000)).toBe(30000);
    expect(resolveHeartbeatIntervalMs(60000)).toBe(30000);
    expect(resolveHeartbeatIntervalMs(20000)).toBe(20000);
    expect(resolveHeartbeatIntervalMs("bad")).toBe(20000);
    expect(resolveHeartbeatIntervalMs(0)).toBe(20000);
  });

  it("Telegram classification separates definite, permanent and unknown outcomes", async () => {
    const envT = { TELEGRAM_BOT_TOKEN: "test_token" };
    const respond = (status, body) => async () => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: respond(200, { ok: true, result: { message_id: 5 } }) }))
      .resolves.toEqual({ messageId: 5, messageIds: [5], chunkCount: 1, nextChunkIndex: 1 });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: respond(429, { ok: false, error_code: 429, parameters: { retry_after: 7 } }) }))
      .rejects.toMatchObject({ outcome: "definite_failure", errorCode: "TELEGRAM_HTTP_429", retryAfterMs: 7000 });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: respond(403, { ok: false, error_code: 403 }) }))
      .rejects.toMatchObject({ outcome: "permanent_failure" });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: respond(500, { ok: false, error_code: 500 }) }))
      .rejects.toMatchObject({ outcome: "unknown" });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: async () => { throw new Error("socket"); } }))
      .rejects.toMatchObject({ outcome: "unknown", errorCode: "TELEGRAM_NETWORK_UNKNOWN" });
    await expect(sendTelegramMessage(envT, "1", "x", { fetchImpl: async () => new Response("nope", { status: 200 }) }))
      .rejects.toMatchObject({ outcome: "unknown", errorCode: "TELEGRAM_INVALID_JSON_UNKNOWN" });
  });

  it("resumes Telegram delivery at the first uncheckpointed chunk", async () => {
    const envT = { TELEGRAM_BOT_TOKEN: "test_token" };
    const text = "x".repeat(9000);
    let nextChunkIndex = 0;
    let previousMessageId = null;
    let firstAttemptSends = 0;
    await expect(sendTelegramMessage(envT, "1", text, {
      fetchImpl: async () => {
        firstAttemptSends += 1;
        if (firstAttemptSends === 3) {
          return new Response(JSON.stringify({ ok: false, error_code: 503 }), { status: 503, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: firstAttemptSends } }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
      onChunkSent: async (progress) => {
        nextChunkIndex = progress.nextChunkIndex;
        previousMessageId = progress.messageId;
      },
    })).rejects.toMatchObject({ outcome: "unknown" });
    expect(firstAttemptSends).toBe(3);
    expect(nextChunkIndex).toBe(2);
    expect(previousMessageId).toBe(2);

    let retrySends = 0;
    const resumed = await sendTelegramMessage(envT, "1", text, {
      startChunkIndex: nextChunkIndex,
      expectedChunkCount: 3,
      previousMessageId,
      fetchImpl: async () => {
        retrySends += 1;
        return new Response(JSON.stringify({ ok: true, result: { message_id: 3 } }), { status: 200, headers: { "Content-Type": "application/json" } });
      },
      onChunkSent: async (progress) => { nextChunkIndex = progress.nextChunkIndex; },
    });
    expect(retrySends).toBe(1);
    expect(nextChunkIndex).toBe(3);
    expect(resumed).toMatchObject({ messageId: 3, chunkCount: 3, nextChunkIndex: 3 });
  });

  it("client validates delivery endpoint shapes", async () => {
    const envWith = (data) => ({
      INTERNAL_SECRET: "test-secret",
      THREE_DROTS_COORDINATOR: {
        idFromName: vi.fn(() => "main-id"),
        get: vi.fn(() => ({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) }) })),
      },
    });
    await expect(claimDelivery(envWith({
      status: "sending", claimed: true, deliveryId: "d1", taskId: "t1", chatId: "123",
      attemptCount: 1, deliveryEpoch: 1, nextChunkIndex: 0, chunkCount: null,
      text: "hi", claimExpiresAt: 123, previousOutcomeUnknown: false,
    }), {})).rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.claimToken" });
    await expect(recordDeliveryChunk(envWith({ deliveryId: "d1", taskId: "t1", nextChunkIndex: 1, chunkCount: 3, telegramMessageId: 51 }), {}))
      .resolves.toMatchObject({ nextChunkIndex: 1, chunkCount: 3 });
    await expect(markDelivered(envWith({ status: "sending", deliveryId: "d1", deliveryEpoch: 1, deliveredAt: 1 }), {}))
      .rejects.toMatchObject({ details: "data.status" });
    await expect(markDeliveryFailed(envWith({ status: "delivery_unknown", deliveryId: "d1", deliveryEpoch: 1, nextAttemptAt: 123 }), {}))
      .resolves.toMatchObject({ status: "delivery_unknown" });
    await expect(getDeliveryState(envWith({ taskId: "t1", taskStatus: "result_ready", delivery: { status: "bogus" } }), { scope: "s", operation: "o", key: "k" }))
      .rejects.toMatchObject({ details: "data.delivery.status" });
    await expect(getStatus(envWith({ status: "delivery_unknown", responseData: { text: "x" }, delivery: { status: "delivery_unknown" } }), { scope: "s", operation: "o", key: "k" }))
      .resolves.toMatchObject({ status: "delivery_unknown" });
  });
});

describe("Three Drots V8 slice 2 webhook delivery", () => {
  const testEnv = {
    ...env, TELEGRAM_WEBHOOK_SECRET: "test_secret", TELEGRAM_BOT_TOKEN: "test_token",
    INTERNAL_SECRET: "test_secret", RECONCILE_SECRET: "test_reconcile_secret",
    TELEGRAM_ALLOWED_USER_IDS: "123456",
  };
  const headers = { "X-Telegram-Bot-Api-Secret-Token": "test_secret", "Content-Type": "application/json" };
  let originalFetch;
  let telegramCalls;
  let failNext;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    telegramCalls = [];
    failNext = false;
    globalThis.fetch = vi.fn(async (url, init) => {
      const target = typeof url === "string" ? url : url?.url || "";
      if (target.startsWith("https://api.telegram.org/bottest_token/sendMessage")) {
        telegramCalls.push(JSON.parse(init.body));
        if (failNext) {
          failNext = false;
          return new Response(JSON.stringify({ ok: false, error_code: 500 }), { status: 500, headers: { "Content-Type": "application/json" } });
        }
        return new Response(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }), { status: 200, headers: { "Content-Type": "application/json" } });
      }
      return originalFetch(url, init);
    });
  });
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  it("unknown Telegram outcome keeps result, repeat webhook after backoff delivers once more, then stops", async () => {
    const update = {
      update_id: 9211,
      message: { from: { id: 123456 }, text: "deliver me", chat: { id: 123456 } },
    };
    const webhook = () => worker.fetch(new Request("https://example.com/webhook", {
      method: "POST", headers, body: JSON.stringify(update),
    }), testEnv);
    failNext = true;
    const first = await webhook();
    expect(first.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);
    const unknown = await getDeliveryState(testEnv, { scope: "telegram:123456", operation: "telegram_message", key: "9211" });
    expect(unknown.taskStatus).toBe("delivery_unknown");
    expect(unknown.delivery.status).toBe("delivery_unknown");

    const stub = testEnv.THREE_DROTS_COORDINATOR.get(testEnv.THREE_DROTS_COORDINATOR.idFromName("main"));
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET nextAttemptAt=? WHERE updateId=9211`, Date.now() - 1);
    });
    const second = await webhook();
    expect(second.status).toBe(200);
    expect(telegramCalls).toHaveLength(2);
    const delivered = await getDeliveryState(testEnv, { scope: "telegram:123456", operation: "telegram_message", key: "9211" });
    expect(delivered.taskStatus).toBe("delivered");
    const third = await webhook();
    expect(third.status).toBe(200);
    expect(telegramCalls).toHaveLength(2);
  });

  it("crash after real Telegram send, before markDelivered: lease expiry + Alarm retries (duplicate), then delivered and stops", async () => {
    const update = {
      update_id: 9212,
      message: { from: { id: 123456 }, text: "crash window", chat: { id: 123456 } },
    };
    // First markDelivered never reaches the coordinator: the worker dies /
    // the mark response is lost after Telegram already accepted the send.
    let markAttempts = 0;
    const crashingEnv = {
      ...testEnv,
      THREE_DROTS_COORDINATOR: {
        idFromName: (name) => testEnv.THREE_DROTS_COORDINATOR.idFromName(name),
        get: (id) => {
          const real = testEnv.THREE_DROTS_COORDINATOR.get(id);
          return {
            fetch: async (url, init) => {
              if (String(url).includes("/markDelivered")) {
                markAttempts += 1;
                if (markAttempts === 1) throw new Error("simulated crash before markDelivered");
              }
              return real.fetch(url, init);
            },
          };
        },
      },
    };
    const first = await worker.fetch(new Request("https://example.com/webhook", {
      method: "POST", headers, body: JSON.stringify(update),
    }), crashingEnv);
    expect(first.status).toBe(200);
    // The first send really happened through sendTelegramMessage.
    expect(telegramCalls).toHaveLength(1);
    expect(markAttempts).toBe(1);
    const stuck = await getDeliveryState(testEnv, { scope: "telegram:123456", operation: "telegram_message", key: "9212" });
    expect(stuck.taskStatus).toBe("result_ready");
    expect(stuck.delivery.status).toBe("sending");
    expect(stuck.delivery.attemptCount).toBe(1);

    // Lease expires with no mark: chunk checkpoint was saved, so Alarm
    // finalizes delivery without resending the checkpointed chunk.
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(testEnv.THREE_DROTS_COORDINATOR.idFromName("main"));
    await runInDurableObject(stub, (_i, state) => {
      state.storage.sql.exec(`UPDATE delivery_outbox SET claimExpiresAt=? WHERE updateId=9212`, Date.now() - 1);
    });
    await runInDurableObject(stub, async (instance) => instance.alarm());
    expect(telegramCalls).toHaveLength(1);
    const delivered = await getDeliveryState(testEnv, { scope: "telegram:123456", operation: "telegram_message", key: "9212" });
    expect(delivered.taskStatus).toBe("delivered");
    expect(delivered.delivery.status).toBe("delivered");
    expect(delivered.delivery.attemptCount).toBe(2);
    expect(delivered.delivery.telegramMessageId).toBe(1);

    // Delivered is final: a repeat webhook sends nothing more.
    const third = await worker.fetch(new Request("https://example.com/webhook", {
      method: "POST", headers, body: JSON.stringify(update),
    }), testEnv);
    expect(third.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);
  });
});
