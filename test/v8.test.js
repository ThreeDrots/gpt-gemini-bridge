import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import { runMigrations } from "../src/ThreeDrotsCoordinator.js";
import { MIGRATIONS } from "../src/migrations.js";
import { runPreparedExecution } from "../src/executor.js";
import {
  acceptTask,
  claimExecution,
  recoverClaim,
  heartbeat,
  startExecution,
  commitResult,
  getRecoveryState,
  retirePayload,
  getStatus,
} from "../coordinator/client.js";

const INTERNAL = { Authorization: "Bearer test_secret" };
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

async function acceptPayload(overrides = {}) {
  const payload = {
    chatId: "123",
    updateId: 8001,
    operation: "telegram_message",
    normalizedText: "hello",
    modelRoute: "placeholder",
    payloadVersion: 1,
    contractVersion: 1,
    ...overrides,
  };
  const requestHash = overrides.requestHash || await sha256(canonicalJson(payload));
  return {
    botScope: "telegram",
    taskId: `telegram_${payload.updateId}`,
    workerId: "telegram-worker-v1",
    scope: `telegram:${payload.chatId}`,
    operation: payload.operation,
    key: String(payload.updateId),
    requestHash,
    ...payload,
  };
}

function stubFor(name) {
  const id = env.THREE_DROTS_COORDINATOR.idFromName(`v8-${name}`);
  return env.THREE_DROTS_COORDINATOR.get(id);
}

async function post(stub, path, body) {
  const res = await stub.fetch(`https://do/${path}`, { method: "POST", headers: INTERNAL, body: json(body) });
  return { res, body: await res.json() };
}

async function acceptAndClaim(name, overrides = {}) {
  const stub = stubFor(name);
  const payload = await acceptPayload(overrides);
  const accepted = await post(stub, "acceptTask", payload);
  expect(accepted.res.status).toBe(200);
  const claimRequestId = await sha256(`${payload.taskId}:1:claim-v1`);
  const claimed = await post(stub, "claimExecution", {
    scope: payload.scope,
    operation: payload.operation,
    key: payload.key,
    workerId: payload.workerId,
    leaseToken: accepted.body.data.leaseToken,
    claimRequestId,
  });
  expect(claimed.res.status).toBe(200);
  return { stub, payload, accepted: accepted.body.data, claimed: claimed.body.data, claimRequestId };
}

describe("Three Drots V8 slice 1", () => {
  it("acceptTask stores minimal payload in inbound_updates and rejects same update with different hash", async () => {
    const stub = stubFor("accept-hash");
    const payload = await acceptPayload({ updateId: 8001 });
    const first = await post(stub, "acceptTask", payload);
    expect(first.res.status).toBe(200);
    expect(first.body.data.status).toBe("accepted");

    const changed = await acceptPayload({ updateId: 8001, normalizedText: "different" });
    const conflict = await post(stub, "acceptTask", changed);
    expect(conflict.res.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    await runInDurableObject(stub, (_instance, state) => {
      const inbound = state.storage.sql.exec(
        `SELECT taskId, requestHash, status FROM inbound_updates WHERE botScope='telegram' AND updateId=8001`,
      ).one();
      expect(inbound.taskId).toBe(payload.taskId);
      expect(inbound.requestHash).toBe(payload.requestHash);
      const stored = state.storage.sql.exec(
        `SELECT normalizedText, modelRoute, payloadVersion, contractVersion FROM task_payloads WHERE taskId=?`,
        payload.taskId,
      ).one();
      expect(stored).toMatchObject({ normalizedText: "hello", modelRoute: "placeholder", payloadVersion: 1, contractVersion: 1 });
      const legacy = state.storage.sql.exec(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='update_dedup'`,
      ).toArray();
      expect(legacy).toHaveLength(0);
    });
  });

  it("two parallel recoverClaim calls rotate epoch only once and old token/epoch cannot commit", async () => {
    const { stub, payload, accepted, claimed, claimRequestId } = await acceptAndClaim("recover-race", { updateId: 8002 });
    const recoverBody = {
      scope: payload.scope,
      operation: payload.operation,
      key: payload.key,
      taskId: payload.taskId,
      workerId: payload.workerId,
      leaseToken: accepted.leaseToken,
      attempt: 1,
      claimRequestId,
      expectedClaimEpoch: claimed.claimEpoch,
    };
    const [a, b] = await Promise.all([
      post(stub, "recoverClaim", recoverBody),
      post(stub, "recoverClaim", recoverBody),
    ]);
    expect([a.res.status, b.res.status].sort()).toEqual([200, 409]);
    const winner = a.res.status === 200 ? a.body.data : b.body.data;
    expect(winner.claimEpoch).toBe(claimed.claimEpoch + 1);

    const oldCommit = await post(stub, "commitResult", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      requestHash: payload.requestHash,
      responseData: { chatId: "123", updateId: 8002, text: "old" },
      taskId: payload.taskId, leaseToken: accepted.leaseToken, attempt: 1,
      claimToken: claimed.claimToken, claimEpoch: claimed.claimEpoch,
      workerId: payload.workerId, botScope: "telegram", updateId: 8002,
    });
    expect(oldCommit.res.status).toBe(403);

    const started = await post(stub, "startExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      taskId: payload.taskId, workerId: payload.workerId, leaseToken: accepted.leaseToken,
      claimToken: winner.claimToken, claimEpoch: winner.claimEpoch, attempt: 1,
    });
    expect(started.res.status).toBe(200);
    const startedAgain = await post(stub, "startExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      taskId: payload.taskId, workerId: payload.workerId, leaseToken: accepted.leaseToken,
      claimToken: winner.claimToken, claimEpoch: winner.claimEpoch, attempt: 1,
    });
    expect(started.body.data.alreadyStarted).toBe(false);
    expect(startedAgain.res.status).toBe(200);
    expect(startedAgain.body.data.alreadyStarted).toBe(true);
    expect(startedAgain.body.data.executionStartedAt).toBe(started.body.data.executionStartedAt);

    const committed = await post(stub, "commitResult", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      requestHash: payload.requestHash,
      responseData: { chatId: "123", updateId: 8002, text: "new" },
      taskId: payload.taskId, leaseToken: accepted.leaseToken, attempt: 1,
      claimToken: winner.claimToken, claimEpoch: winner.claimEpoch,
      workerId: payload.workerId, botScope: "telegram", updateId: 8002,
    });
    expect(committed.res.status).toBe(200);
  });

  it("heartbeat rejects foreign token and never extends past immutable deadline", async () => {
    const { stub, payload, accepted, claimed } = await acceptAndClaim("heartbeat", { updateId: 8003 });
    const base = {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      taskId: payload.taskId, workerId: payload.workerId, leaseToken: accepted.leaseToken,
      claimToken: claimed.claimToken, claimEpoch: claimed.claimEpoch, attempt: 1,
    };
    const foreign = await post(stub, "heartbeat", { ...base, claimToken: "foreign" });
    expect(foreign.res.status).toBe(403);

    const deadline = Date.now() + 30000;
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE idempotency_keys SET executionDeadline=? WHERE key=?`, deadline, payload.key);
      state.storage.sql.exec(`UPDATE coordinator_leases SET executionDeadline=? WHERE taskId=?`, deadline, payload.taskId);
    });
    const beat = await post(stub, "heartbeat", base);
    expect(beat.res.status).toBe(200);
    expect(beat.body.data.executionDeadline).toBe(deadline);
    expect(beat.body.data.leaseExpiresAt).toBeLessThanOrEqual(deadline);
    expect(beat.body.data.claimExpiresAt).toBeLessThanOrEqual(deadline);

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE idempotency_keys SET executionDeadline=? WHERE key=?`, Date.now() - 1, payload.key);
    });
    const late = await post(stub, "heartbeat", base);
    expect(late.res.status).toBe(409);
    expect(late.body.error.code).toBe("EXECUTION_DEADLINE_EXCEEDED");
  });

  it("Alarm recovers worker death after Claim before startExecution without payload loss or second task", async () => {
    const { stub, payload } = await acceptAndClaim("alarm-recover", { updateId: 8004 });
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, Date.now() - 1, payload.key);
    });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = vi.fn(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 42 } }), { status: 200, headers: { "Content-Type": "application/json" } }));
    try {
      await runInDurableObject(stub, async (instance) => instance.alarm());
    } finally {
      globalThis.fetch = originalFetch;
    }
    await runInDurableObject(stub, (_instance, state) => {
      const idem = state.storage.sql.exec(`SELECT status, responseData FROM idempotency_keys WHERE key=?`, payload.key).one();
      expect(idem.status).toBe("delivered");
      expect(JSON.parse(idem.responseData).text).toBe("[AI Router] Ответ на: hello");
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM inbound_updates WHERE updateId=8004`).one().n).toBe(1);
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM task_payloads WHERE taskId=?`, payload.taskId).one().n).toBe(1);
      expect(state.storage.sql.exec(`SELECT status FROM inbound_updates WHERE updateId=8004`).one().status).toBe("completed");
    });
  });

  it("started execution expires to unknown and Alarm never auto-returns it to accepted", async () => {
    const { stub, payload, accepted, claimed } = await acceptAndClaim("started-unknown", { updateId: 8005 });
    const started = await post(stub, "startExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      taskId: payload.taskId, workerId: payload.workerId, leaseToken: accepted.leaseToken,
      claimToken: claimed.claimToken, claimEpoch: claimed.claimEpoch, attempt: 1,
    });
    expect(started.res.status).toBe(200);
    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, Date.now() - 1, payload.key);
    });
    await runInDurableObject(stub, async (instance) => instance.alarm());
    await runInDurableObject(stub, async (instance) => instance.alarm());
    await runInDurableObject(stub, (_instance, state) => {
      expect(state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key=?`, payload.key).one().status).toBe("unknown");
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM task_payloads WHERE taskId=?`, payload.taskId).one().n).toBe(1);
    });
  });

  it("scheduleAlarm keeps overdue work due ASAP", async () => {
    const stub = stubFor("overdue-alarm");
    const payload = await acceptPayload({ updateId: 8006 });
    const accepted = await post(stub, "acceptTask", payload);
    expect(accepted.res.status).toBe(200);
    const before = Date.now();
    await runInDurableObject(stub, async (instance, state) => {
      state.storage.sql.exec(`UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, before - 1000, payload.taskId);
      await instance.scheduleAlarm();
      const alarmAt = await state.storage.getAlarm();
      expect(alarmAt).not.toBeNull();
      expect(alarmAt).toBeLessThanOrEqual(Date.now() + 1500);
    });
  });

  it("payload retires only after terminal retention while hash and inbound record remain", async () => {
    const { stub, payload, accepted, claimed } = await acceptAndClaim("payload-retention", { updateId: 8007 });
    await post(stub, "startExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      taskId: payload.taskId, workerId: payload.workerId, leaseToken: accepted.leaseToken,
      claimToken: claimed.claimToken, claimEpoch: claimed.claimEpoch, attempt: 1,
    });
    const committed = await post(stub, "commitResult", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      requestHash: payload.requestHash,
      responseData: { chatId: "123", updateId: 8007, text: "done" },
      taskId: payload.taskId, leaseToken: accepted.leaseToken, attempt: 1,
      claimToken: claimed.claimToken, claimEpoch: claimed.claimEpoch,
      workerId: payload.workerId, botScope: "telegram", updateId: 8007,
    });
    expect(committed.res.status).toBe(200);

    const early = await post(stub, "retirePayload", {
      scope: payload.scope, operation: payload.operation, key: payload.key, taskId: payload.taskId,
    });
    expect(early.res.status).toBe(409);
    expect(early.body.error.code).toBe("PAYLOAD_RETENTION_ACTIVE");

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE task_payloads SET payloadExpiresAt=? WHERE taskId=?`, Date.now() - 1, payload.taskId);
    });
    const retired = await post(stub, "retirePayload", {
      scope: payload.scope, operation: payload.operation, key: payload.key, taskId: payload.taskId,
    });
    expect(retired.res.status).toBe(200);
    expect(retired.body.data.retired).toBe(true);
    await runInDurableObject(stub, (_instance, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM task_payloads WHERE taskId=?`, payload.taskId).one().n).toBe(0);
      const inbound = state.storage.sql.exec(`SELECT requestHash, status FROM inbound_updates WHERE updateId=8007`).one();
      expect(inbound.requestHash).toBe(payload.requestHash);
      expect(inbound.status).toBe("processing");
    });
  });

  it("client validates new endpoint shapes", async () => {
    const envWith = (data) => ({
      INTERNAL_SECRET: "test-secret",
      THREE_DROTS_COORDINATOR: {
        idFromName: vi.fn(() => "main-id"),
        get: vi.fn(() => ({ fetch: async () => ({ ok: true, status: 200, json: async () => ({ ok: true, data }) }) })),
      },
    });
    await expect(heartbeat(envWith({ status: "claimed", leaseExpiresAt: 1, claimExpiresAt: 2 }), {}))
      .rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.executionDeadline" });
    await expect(getRecoveryState(envWith({
      status: "accepted", classification: "accepted_not_started", taskId: "t1",
      attempt: 1, claimEpoch: 0, payloadPresent: true,
    }), { scope: "s", operation: "o", key: "k" })).resolves.toMatchObject({ classification: "accepted_not_started" });
    await expect(retirePayload(envWith({ retired: true, taskId: "t1" }), {}))
      .resolves.toMatchObject({ retired: true });
    await expect(recoverClaim(envWith({
      status: "claimed", claimToken: "ct", claimExpiresAt: 123,
      claimRequestId: "r1", claimEpoch: 2, executionDeadline: 999,
    }), {})).resolves.toMatchObject({ claimEpoch: 2 });
    await expect(startExecution(envWith({
      status: "claimed", alreadyStarted: false, executionStartedAt: 123, claimEpoch: 1, executionDeadline: 999,
    }), {})).resolves.toMatchObject({ executionStartedAt: 123, alreadyStarted: false });
    await expect(startExecution(envWith({
      status: "claimed", executionStartedAt: 123, claimEpoch: 1, executionDeadline: 999,
    }), {})).rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.alreadyStarted" });
    await expect(acceptTask(envWith({
      status: "processing", taskId: "t1", leaseToken: "lt", attempt: 1,
      leaseExpiresAt: 123, executionDeadline: 999, claimEpoch: 0, executionStartedAt: null,
    }), {})).rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.status" });
    await expect(heartbeat(envWith({
      status: "accepted", leaseExpiresAt: 123, claimExpiresAt: 123, executionDeadline: 999,
    }), {})).rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.status" });
    await expect(getStatus(envWith({ status: "accepted", responseData: null }), { scope: "s", operation: "o", key: "k" }))
      .rejects.toMatchObject({ code: "INVALID_COORDINATOR_RESPONSE", details: "data.status" });
  });

  it("claimExecution fallback and supplied claimRequestId use the SHA-256 formula", async () => {
    const stub = stubFor("claim-request-hash");
    const payload = await acceptPayload({ updateId: 8010 });
    const accepted = await post(stub, "acceptTask", payload);
    expect(accepted.res.status).toBe(200);
    const expected = await sha256(`${payload.taskId}:1:claim-v1`);
    const claimed = await post(stub, "claimExecution", {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      workerId: payload.workerId, leaseToken: accepted.body.data.leaseToken,
    });
    expect(claimed.res.status).toBe(200);
    expect(claimed.body.data.claimRequestId).toBe(expected);
    expect(claimed.body.data.claimRequestId).toMatch(/^[0-9a-f]{64}$/);

    const payload2 = await acceptPayload({ updateId: 8011 });
    const accepted2 = await post(stub, "acceptTask", payload2);
    const wrong = await post(stub, "claimExecution", {
      scope: payload2.scope, operation: payload2.operation, key: payload2.key,
      workerId: payload2.workerId, leaseToken: accepted2.body.data.leaseToken,
      claimRequestId: `${payload2.taskId}:1:claim-v1`,
    });
    expect(wrong.res.status).toBe(403);
    expect(wrong.body.error.code).toBe("INVALID_CLAIM_REQUEST");
  });

  it("executor heartbeats during execution, clears timer, and does not finalize after heartbeat failure", async () => {
    let beats = 0;
    const result = await runPreparedExecution({
      payload: { operation: "telegram_message", modelRoute: "placeholder", normalizedText: "slow" },
      prepare: async () => ({ claimEpoch: 1 }),
      execute: async () => {
        await new Promise((resolve) => setTimeout(resolve, 25));
        return "slow reply";
      },
      heartbeat: async () => { beats += 1; },
      heartbeatIntervalMs: 5,
      finalize: async () => ({ ok: true }),
    });
    expect(result.reply).toBe("slow reply");
    expect(beats).toBeGreaterThanOrEqual(2);
    const beatsAtFinish = beats;
    await new Promise((resolve) => setTimeout(resolve, 12));
    expect(beats).toBe(beatsAtFinish);

    let finalized = false;
    await expect(runPreparedExecution({
      payload: { operation: "telegram_message", modelRoute: "placeholder", normalizedText: "slow" },
      prepare: async () => ({ claimEpoch: 1 }),
      execute: async (_payload, _prepared, signal) => {
        await new Promise((resolve) => {
          if (signal.aborted) resolve();
          else signal.addEventListener("abort", resolve, { once: true });
        });
        return "aborted reply";
      },
      heartbeat: async () => { throw Object.assign(new Error("stale"), { code: "INVALID_CLAIM_EPOCH" }); },
      heartbeatIntervalMs: 1,
      finalize: async () => { finalized = true; },
    })).rejects.toMatchObject({ code: "INVALID_CLAIM_EPOCH" });
    expect(finalized).toBe(false);
  });

  it("migrates a populated V7 database to V9 and restart is idempotent", async () => {
    const stub = stubFor("migration-v7-v8");
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      const objects = sql.exec(
        `SELECT type, name FROM sqlite_master
         WHERE name NOT LIKE 'sqlite_%' AND type IN ('trigger','table') ORDER BY type DESC, name`,
      ).toArray();
      for (const object of objects) {
        sql.exec(`DROP ${object.type === "trigger" ? "TRIGGER" : "TABLE"} IF EXISTS "${object.name}"`);
      }

      const now = Date.now();
      runMigrations(sql, MIGRATIONS.slice(0, 7), now);
      sql.exec(
        `INSERT INTO idempotency_keys
           (scope, operation, key, taskId, requestHash, responseData, status, expiresAt, createdAt,
            attempt, claimToken, claimedBy, claimExpiresAt, unknownSince, unknownExpiresAt, terminalContext)
         VALUES
           ('telegram:123','telegram_message','7001','telegram_7001','hash-processing',NULL,'processing',?,?,1,NULL,NULL,NULL,NULL,NULL,NULL),
           ('telegram:123','telegram_message','7002','telegram_7002','hash-claimed',NULL,'claimed',?,?,1,'claim-7002','telegram-worker-v1',?,NULL,NULL,NULL),
           ('telegram:123','telegram_message','7003','telegram_7003','hash-completed','{"text":"done"}','completed',?,?,1,NULL,NULL,NULL,NULL,NULL,'{}')`,
        now + 86400000, now, now + 86400000, now, now + 60000, now + 86400000, now,
      );
      sql.exec(
        `INSERT INTO coordinator_leases (taskId, workerId, leaseToken, attempt, leaseExpiresAt)
         VALUES
           ('telegram_7001','telegram-worker-v1','lease-7001',1,?),
           ('telegram_7002','telegram-worker-v1','lease-7002',1,?)`,
        now + 60000, now + 60000,
      );
      sql.exec(
        `INSERT INTO update_dedup
           (botScope, updateId, chatId, status, outcome, leaseToken, attempt, leaseExpiresAt, updatedAt, retiredAt)
         VALUES
           ('telegram',7001,'123','processing','pending','',1,0,?,NULL),
           ('telegram',7002,'123','processing','pending','',1,0,?,NULL),
           ('telegram',7003,'123','completed','applied','',1,0,?,NULL),
           ('telegram',7004,'123','retired','applied','',1,0,?,?)`,
        now, now, now, now, now,
      );

      runMigrations(sql, MIGRATIONS, now + 1000);
      runMigrations(sql, MIGRATIONS, now + 2000);

      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(12);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM schema_meta`).one().n).toBe(12);
      expect(sql.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='update_dedup'`).toArray()).toHaveLength(0);
      const inbound = sql.exec(
        `SELECT updateId, taskId, requestHash, status FROM inbound_updates ORDER BY updateId`,
      ).toArray();
      expect(inbound).toEqual([
        { updateId: 7001, taskId: "telegram_7001", requestHash: "hash-processing", status: "processing" },
        { updateId: 7002, taskId: "telegram_7002", requestHash: "hash-claimed", status: "processing" },
        { updateId: 7003, taskId: "telegram_7003", requestHash: "hash-completed", status: "completed" },
        { updateId: 7004, taskId: null, requestHash: null, status: "retired" },
      ]);
      const tasks = sql.exec(
        `SELECT taskId, status, claimEpoch, executionStartedAt, executionDeadline
         FROM idempotency_keys ORDER BY taskId`,
      ).toArray();
      expect(tasks.map((row) => row.status)).toEqual(["processing", "claimed", "completed"]);
      expect(tasks[0].claimEpoch).toBe(0);
      expect(tasks[0].executionStartedAt).toBeNull();
      expect(tasks[0].executionDeadline).toBe(now + 300000);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM coordinator_leases`).one().n).toBe(2);
      expect(sql.exec(`SELECT executionDeadline FROM coordinator_leases WHERE taskId='telegram_7001'`).one().executionDeadline)
        .toBe(now + 300000);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM task_payloads`).one().n).toBe(0);
    });
  });

});

describe("Three Drots V8 webhook integration", () => {
  const testEnv = {
    ...env,
    TELEGRAM_WEBHOOK_SECRET: "test_secret",
    TELEGRAM_BOT_TOKEN: "test_token",
    INTERNAL_SECRET: "test_secret",
    RECONCILE_SECRET: "test_reconcile_secret",
    TELEGRAM_ALLOWED_USER_IDS: "123456",
    QWEN_API_KEY: "test-qwen-key",
  };
  const headers = { "X-Telegram-Bot-Api-Secret-Token": "test_secret", "Content-Type": "application/json" };
  let originalFetch;
  let telegramCalls;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    telegramCalls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      const target = typeof url === "string" ? url : url?.url || "";
      if (target.startsWith("https://api.telegram.org/bottest_token/sendMessage")) {
        telegramCalls.push(JSON.parse(init.body));
        return new Response(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      if (target.includes("/chat/completions")) {
        return new Response(JSON.stringify({ choices: [{ message: { content: "[AI Router] Ответ на: lost claim" } }] }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      return originalFetch(url, init);
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  function webhook(update) {
    return worker.fetch(new Request("https://example.com/webhook", {
      method: "POST", headers, body: JSON.stringify(update),
    }), testEnv);
  }

  it("lost Claim response recovers through full repeated webhook", async () => {
    const updateId = 9101;
    const payload = await acceptPayload({
      chatId: "123456", updateId, normalizedText: "lost claim",
      modelRoute: "qwen", participants: ["qwen"], visibility: "open", payloadVersion: 2,
    });
    const task = await acceptTask(testEnv, payload);
    const claimRequestId = await sha256(`${task.taskId}:1:claim-v1`);
    await claimExecution(testEnv, {
      scope: payload.scope, operation: payload.operation, key: payload.key,
      workerId: payload.workerId, leaseToken: task.leaseToken, claimRequestId,
    });
    // Claim response is now treated as lost; Telegram repeats the webhook.
    const res = await webhook({
      update_id: updateId,
      message: { from: { id: 123456 }, text: "lost claim", chat: { id: 123456 } },
    });
    expect(res.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);
    expect(telegramCalls[0].text).toBe("[AI Router] Ответ на: lost claim");
    const recovery = await getRecoveryState(testEnv, {
      scope: payload.scope, operation: payload.operation, key: payload.key,
    });
    expect(recovery.status).toBe("delivered");
    expect(recovery.claimEpoch).toBe(2);
  });

  it("allowlist cuts stranger before Coordinator and edited_message creates no reply", async () => {
    const stranger = await webhook({
      update_id: 9102,
      message: { from: { id: 999 }, text: "stranger", chat: { id: 999 } },
    });
    expect(stranger.status).toBe(200);
    expect(telegramCalls).toHaveLength(0);

    const edited = await webhook({
      update_id: 9103,
      edited_message: { from: { id: 123456 }, text: "edited", chat: { id: 123456 } },
    });
    expect(edited.status).toBe(200);
    expect(telegramCalls).toHaveLength(0);

    const id = testEnv.THREE_DROTS_COORDINATOR.idFromName("main");
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(id);
    await runInDurableObject(stub, (_instance, state) => {
      const rows = state.storage.sql.exec(
        `SELECT COUNT(*) AS n FROM inbound_updates WHERE updateId IN (9102, 9103)`,
      ).one().n;
      expect(rows).toBe(0);
    });
  });

  it("empty /gpt goes through dedup instead of bypassing Coordinator", async () => {
    const update = {
      update_id: 9104,
      message: { from: { id: 123456 }, text: "/gpt", chat: { id: 123456 } },
    };
    const first = await webhook(update);
    expect(first.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);
    expect(telegramCalls[0].text).toContain("Напиши сообщение после команды /gpt");

    const second = await webhook(update);
    expect(second.status).toBe(200);
    // Delivered outbox rows are not re-sent on a repeat webhook.
    expect(telegramCalls).toHaveLength(1);
    const id = testEnv.THREE_DROTS_COORDINATOR.idFromName("main");
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(id);
    await runInDurableObject(stub, (_instance, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM inbound_updates WHERE updateId=9104`).one().n).toBe(1);
      expect(state.storage.sql.exec(`SELECT normalizedText FROM task_payloads WHERE updateId=9104`).one().normalizedText).toBe("");
    });
  });
});
