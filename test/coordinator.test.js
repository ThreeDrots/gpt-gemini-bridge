import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect } from "vitest";
import { runMigrations } from "../src/ThreeDrotsCoordinator.js";
import { MIGRATIONS } from "../src/migrations.js";

describe("ThreeDrotsCoordinator V21 Lifecycle", () => {
  const secret = "test_secret";
  const reconcileSecret = "test_reconcile_secret";
  const headers = { Authorization: `Bearer ${secret}` };
  const recHeaders = { Authorization: `Bearer ${reconcileSecret}` };

  it("1. Полная миграция V1 -> V3 с невалидными legacy-данными", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("test-migrate-full");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`DROP TABLE IF EXISTS schema_meta; DROP TABLE IF EXISTS project_notes; DROP TABLE IF EXISTS chat_history; DROP TABLE IF EXISTS confirmations; DROP TABLE IF EXISTS update_dedup; DROP TABLE IF EXISTS idempotency_keys; DROP TABLE IF EXISTS coordinator_leases; DROP TABLE IF EXISTS idempotency_tombstones; DROP TABLE IF EXISTS migration_audit; DROP TABLE IF EXISTS dedup_tombstone_intervals; DROP TABLE IF EXISTS inbound_updates; DROP TABLE IF EXISTS task_payloads;`);

      state.storage.sql.exec(`CREATE TABLE schema_meta (version INTEGER PRIMARY KEY, applied_at INTEGER);`);
      state.storage.sql.exec(`INSERT INTO schema_meta (version, applied_at) VALUES (1, ?)`, Date.now());

      state.storage.sql.exec(`CREATE TABLE project_notes (id TEXT PRIMARY KEY, text TEXT, tags TEXT, createdAt INTEGER, updatedAt INTEGER, createdBy TEXT, sourceChatId TEXT);`);
      state.storage.sql.exec(`CREATE TABLE chat_history (id TEXT PRIMARY KEY, chatId TEXT, model TEXT, role TEXT, content TEXT, createdAt INTEGER);`);
      state.storage.sql.exec(`CREATE TABLE confirmations (id TEXT PRIMARY KEY, chatId TEXT, actionType TEXT, status TEXT, payload TEXT, expiresAt INTEGER, createdAt INTEGER);`);

      state.storage.sql.exec(`CREATE TABLE idempotency_keys (scope TEXT, operation TEXT, key TEXT, requestHash TEXT, responseData TEXT, status TEXT, expiresAt INTEGER, createdAt INTEGER, PRIMARY KEY (scope, operation, key));`);
      state.storage.sql.exec(`INSERT INTO idempotency_keys (scope, operation, key, requestHash, status) VALUES (NULL, 'o', 'k1', 'h1', 'invalid_status');`);
      state.storage.sql.exec(`INSERT INTO idempotency_keys (scope, operation, key, requestHash, status) VALUES ('s', 'o', 'k2', 'h2', 'processing');`);

      state.storage.sql.exec(`CREATE TABLE update_dedup (botScope TEXT, updateId INTEGER, chatId TEXT, status TEXT, outcome TEXT, leaseToken TEXT, attempt INTEGER, leaseExpiresAt INTEGER, updatedAt INTEGER, PRIMARY KEY (botScope, updateId));`);
      state.storage.sql.exec(`INSERT INTO update_dedup (botScope, updateId, status, outcome) VALUES ('b1', 1, 'invalid_state', 'invalid_outcome');`);

      state.storage.sql.exec(`CREATE TABLE coordinator_leases (taskId TEXT PRIMARY KEY, workerId TEXT, leaseToken TEXT, attempt INTEGER, leaseExpiresAt INTEGER);`);

      state.storage.transactionSync(() => runMigrations(state.storage.sql, MIGRATIONS));

      const version = state.storage.sql.exec(`SELECT MAX(version) as v FROM schema_meta`).one().v;
      expect(version).toBe(10);

      const idem1 = state.storage.sql.exec(`SELECT status, scope FROM idempotency_keys WHERE requestHash = 'h1'`).one();
      expect(idem1.status).toBe('failed');
      expect(idem1.scope).toContain('legacy_s_');

      const dedup = state.storage.sql.exec(`SELECT status, outcome FROM inbound_updates WHERE botScope = 'b1'`).one();
      expect(dedup.status).toBe('unknown');
      expect(dedup.outcome).toBe('pending');
    });
  });

  it("2. Claim с неправильным leaseToken -> 403", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("test-wrong-lease-token");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);

    const payload = { taskId: "t1", workerId: "w1", scope: "s", operation: "o", key: "k1", requestHash: "h1" };
    await stub.fetch("http://internal/createTask", { method: "POST", headers, body: JSON.stringify(payload) });

    const res = await stub.fetch("http://internal/claimExecution", { method: "POST", headers, body: JSON.stringify({ scope: "s", operation: "o", key: "k1", workerId: "w1", leaseToken: "WRONG_TOKEN" }) });
    expect(res.status).toBe(403);
    const data = await res.json();
    expect(data.error.code).toBe("INVALID_LEASE_TOKEN");
  });

  it("3. Устаревший attempt в commitResult -> откат (оптимистичная блокировка)", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("test-stale-attempt");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);

    const payload = { taskId: "t2", workerId: "w1", scope: "s", operation: "o", key: "k2", requestHash: "h2" };
    const createRes = await stub.fetch("http://internal/createTask", { method: "POST", headers, body: JSON.stringify(payload) });
    const leaseData = (await createRes.json()).data;

    const claimRes = await stub.fetch("http://internal/claimExecution", { method: "POST", headers, body: JSON.stringify({ scope: "s", operation: "o", key: "k2", workerId: "w1", leaseToken: leaseData.leaseToken }) });
    const claimData = (await claimRes.json()).data;
    const realClaimToken = claimData.claimToken;

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`UPDATE idempotency_keys SET attempt = 2 WHERE key = 'k2'`);
    });

    const commitRes = await stub.fetch("http://internal/commitResult", { 
      method: "POST", headers, 
      body: JSON.stringify({ ...payload, responseData: { msg: "ok" }, leaseToken: leaseData.leaseToken, attempt: 1, claimToken: realClaimToken, workerId: "w1" }) 
    });

    expect(commitRes.status).toBe(409);
    const data = await commitRes.json();
    expect(data.error.code).toBe("LEASE_CONFLICT");
  });

  it("4. Reconcile с отдельным секретом -> успех", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("test-reconcile-missing-lease");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);

    const payload = { taskId: "t3", workerId: "w1", scope: "s", operation: "o", key: "k3", requestHash: "h3" };
    await stub.fetch("http://internal/createTask", { method: "POST", headers, body: JSON.stringify(payload) });

    await runInDurableObject(stub, (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId = 't3'`);
      state.storage.sql.exec(`UPDATE idempotency_keys SET status = 'unknown' WHERE key = 'k3'`);
    });

    const res = await stub.fetch("http://internal/reconcile", { 
      method: "POST", headers: recHeaders, 
      body: JSON.stringify({ ...payload, actualOutcome: "applied", resolvedData: { msg: "ok" } }) 
    });

    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.ok).toBe(true);
  });

  it("5. Потерянный HTTP-ответ от Claim -> повтор дает ALREADY_CLAIMED", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("test-lost-claim");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);

    const payload = { taskId: "t5", workerId: "w1", scope: "s", operation: "o", key: "k5", requestHash: "h5" };
    const createRes = await stub.fetch("http://internal/createTask", { method: "POST", headers, body: JSON.stringify(payload) });
    const leaseData = (await createRes.json()).data;

    await stub.fetch("http://internal/claimExecution", { method: "POST", headers, body: JSON.stringify({ scope: "s", operation: "o", key: "k5", workerId: "w1", leaseToken: leaseData.leaseToken }) });

    const res2 = await stub.fetch("http://internal/claimExecution", { method: "POST", headers, body: JSON.stringify({ scope: "s", operation: "o", key: "k5", workerId: "w1", leaseToken: leaseData.leaseToken }) });
    expect(res2.status).toBe(409);
    const data2 = await res2.json();
    expect(data2.error.code).toBe("ALREADY_CLAIMED");
  });
});