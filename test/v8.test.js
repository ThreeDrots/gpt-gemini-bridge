import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import {
  acceptTask,
  claimExecution,
  recoverClaim,
  heartbeat,
  startExecution,
  commitResult,
  getRecoveryState,
  retirePayload,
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
    expect(startedAgain.res.status).toBe(200);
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
    await runInDurableObject(stub, async (instance) => instance.alarm());
    await runInDurableObject(stub, (_instance, state) => {
      const idem = state.storage.sql.exec(`SELECT status, responseData FROM idempotency_keys WHERE key=?`, payload.key).one();
      expect(idem.status).toBe("completed");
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
      expect(inbound.status).toBe("completed");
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
      status: "claimed", executionStartedAt: 123, claimEpoch: 1, executionDeadline: 999,
    }), {})).resolves.toMatchObject({ executionStartedAt: 123 });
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
    expect(recovery.status).toBe("completed");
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
    // Delivery is slice 2: repeat webhook re-sends stored reply, but does not
    // create a second task or execution.
    expect(telegramCalls).toHaveLength(2);
    const id = testEnv.THREE_DROTS_COORDINATOR.idFromName("main");
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(id);
    await runInDurableObject(stub, (_instance, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM inbound_updates WHERE updateId=9104`).one().n).toBe(1);
      expect(state.storage.sql.exec(`SELECT normalizedText FROM task_payloads WHERE updateId=9104`).one().normalizedText).toBe("");
    });
  });
});
