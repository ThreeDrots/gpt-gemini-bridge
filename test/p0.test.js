import { env, runInDurableObject } from "cloudflare:test";
import { describe, it, expect, vi } from "vitest";
import { MIGRATIONS, UNKNOWN_RETENTION_MS } from "../src/migrations.js";
import { runMigrations } from "../src/ThreeDrotsCoordinator.js";

const INTERNAL = { Authorization: "Bearer test_secret" };
const ADMIN = { Authorization: "Bearer test_reconcile_secret" };
const json = (value) => JSON.stringify(value);

async function fixture(name, workerId = "worker-1") {
  const id = env.THREE_DROTS_COORDINATOR.idFromName(`p0-${name}`);
  const stub = env.THREE_DROTS_COORDINATOR.get(id);
  const base = { taskId: `task-${name}`, workerId, scope: "scope", operation: "telegram_message", key: `key-${name}`, requestHash: `hash-${name}` };
  const created = await stub.fetch("https://do/createTask", { method: "POST", headers: INTERNAL, body: json(base) });
  expect(created.status).toBe(200);
  const createData = (await created.json()).data;
  const claimed = await stub.fetch("https://do/claimExecution", {
    method: "POST", headers: INTERNAL,
    body: json({ scope: base.scope, operation: base.operation, key: base.key, workerId, leaseToken: createData.leaseToken }),
  });
  expect(claimed.status).toBe(200);
  const claimData = (await claimed.json()).data;
  return { stub, base, createData, claimData, commit: (overrides = {}) => ({
    ...base, responseData: { result: "ok" }, leaseToken: createData.leaseToken, attempt: createData.attempt,
    claimToken: claimData.claimToken, claimEpoch: claimData.claimEpoch, workerId, ...overrides,
  }) };
}

async function readRow(stub, key) {
  return runInDurableObject(stub, (_instance, state) => state.storage.sql.exec(
    `SELECT * FROM idempotency_keys WHERE key=?`, key,
  ).toArray()[0]);
}

describe("Three Drots V21 P0", () => {
  it("uses the approved seven-day unknown retention", () => {
    expect(UNKNOWN_RETENTION_MS).toBe(604800000);
  });

  it("enforces claim expiry boundary: now is expired, now+1 is active", async () => {
    const fixedNow = 1800000000000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const a = await fixture("claim-boundary-expired");
      await runInDurableObject(a.stub, (_instance, state) => state.storage.sql.exec(
        `UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, fixedNow, a.base.key,
      ));
      const expired = await a.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(a.commit()) });
      expect(expired.status).toBe(409);
      expect((await expired.json()).error.code).toBe("CLAIM_EXPIRED");

      const b = await fixture("claim-boundary-active");
      await runInDurableObject(b.stub, (_instance, state) => state.storage.sql.exec(
        `UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, fixedNow + 1, b.base.key,
      ));
      const active = await b.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(b.commit()) });
      expect(active.status).toBe(200);
    } finally { clock.mockRestore(); }
  });

  it("enforces lease expiry boundary", async () => {
    const fixedNow = 1800000001000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const a = await fixture("lease-boundary-expired");
      await runInDurableObject(a.stub, (_instance, state) => state.storage.sql.exec(
        `UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, fixedNow, a.base.taskId,
      ));
      const expired = await a.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(a.commit()) });
      expect(expired.status).toBe(409);
      expect((await expired.json()).error.code).toBe("LEASE_EXPIRED");

      const b = await fixture("lease-boundary-active");
      await runInDurableObject(b.stub, (_instance, state) => state.storage.sql.exec(
        `UPDATE coordinator_leases SET leaseExpiresAt=? WHERE taskId=?`, fixedNow + 1, b.base.taskId,
      ));
      const active = await b.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(b.commit()) });
      expect(active.status).toBe(200);
    } finally { clock.mockRestore(); }
  });

  it("returns cached success only for an exact terminal commit repeat", async () => {
    const f = await fixture("terminal-repeat");
    await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(
      `INSERT INTO inbound_updates (botScope,updateId,chatId,status,outcome,leaseToken,attempt,leaseExpiresAt,updatedAt) VALUES ('bot',7,'1','processing','pending','dedup-token',1,?,?)`,
      Date.now() + 60000, Date.now(),
    ));
    const first = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ historyRecord: { chatId: "1", model: "gpt", role: "assistant", content: "ok" }, botScope: "bot", updateId: 7 })) });
    expect(first.status).toBe(200);
    const second = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ historyRecord: { chatId: "1", model: "gpt", role: "assistant", content: "ok" }, botScope: "bot", updateId: 7 })) });
    expect(second.status).toBe(200);
    expect((await second.json()).cached).toBe(true);
    const conflict = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ responseData: { result: "changed" }, historyRecord: { chatId: "1", model: "gpt", role: "assistant", content: "ok" }, botScope: "bot", updateId: 7 })) });
    expect(conflict.status).toBe(409);
    expect((await conflict.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("distinguishes omitted terminal context fields from explicit null", async () => {
    const f = await fixture("terminal-presence");
    const first = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit()) });
    expect(first.status).toBe(200);
    const changed = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ historyRecord: null })) });
    expect(changed.status).toBe(409);
    const nullDedup = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ botScope: null, updateId: null })) });
    expect(nullDedup.status).toBe(409);
  });

  it("serializes concurrent identical commits into one write and one cached result", async () => {
    const f = await fixture("concurrent-commits");
    const body = json(f.commit());
    const [a, b] = await Promise.all([
      f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body }),
      f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 200]);
    const payloads = await Promise.all([a.json(), b.json()]);
    expect(payloads.filter((x) => x.cached === true)).toHaveLength(1);
  });

  it("rejects stale claim tokens and a different claim owner", async () => {
    const f = await fixture("bad-claim-token");
    const stale = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ claimToken: "stale" })) });
    expect(stale.status).toBe(403);
    expect((await stale.json()).error.code).toBe("INVALID_CLAIM_TOKEN");
    const wrongOwner = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit({ workerId: "worker-2" })) });
    expect(wrongOwner.status).toBe(403);
    expect((await wrongOwner.json()).error.code).toBe("CLAIM_OWNED_BY_ANOTHER_WORKER");
  });

  it("does not reissue an expired claim", async () => {
    const f = await fixture("claim-no-reissue");
    await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(
      `UPDATE idempotency_keys SET claimExpiresAt=? WHERE key=?`, Date.now() - 1, f.base.key,
    ));
    const again = await f.stub.fetch("https://do/claimExecution", { method: "POST", headers: INTERNAL, body: json({ scope: f.base.scope, operation: f.base.operation, key: f.base.key, workerId: f.base.workerId, leaseToken: f.createData.leaseToken }) });
    expect(again.status).toBe(409);
    expect((await again.json()).error.code).toBe("CLAIM_EXPIRED");
  });

  it("reconciles only when there is no active lease or claim and saves terminal side effects atomically", async () => {
    const f = await fixture("reconcile-active-block");
    await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown' WHERE key=?`, f.base.key));
    const blocked = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json({ ...f.base, actualOutcome: "applied", resolvedData: { result: "ok" } }) });
    expect(blocked.status).toBe(409);
    expect((await blocked.json()).error.code).toBe("ACTIVE_EXECUTOR_PRESENT");

    await runInDurableObject(f.stub, (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL WHERE key=?`, f.base.key);
    });
    const recovered = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json({
      ...f.base, actualOutcome: "applied", resolvedData: { result: "recovered" },
      historyRecord: { chatId: "1", model: "gemini", role: "assistant", content: "recovered" },
    }) });
    expect(recovered.status).toBe(200);
    const row = await readRow(f.stub, f.base.key);
    expect(row.status).toBe("completed");
    expect(row.terminalContext).toBeTruthy();
    await runInDurableObject(f.stub, (_instance, state) => {
      const history = state.storage.sql.exec(`SELECT COUNT(*) AS n FROM chat_history`).one().n;
      expect(history).toBe(1);
    });
  });

  it("rejects invalid recovery identity without writes", async () => {
    const f = await fixture("bad-reconcile-identity");
    await runInDurableObject(f.stub, (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown', taskId='' WHERE key=?`, f.base.key);
    });
    const res = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json({ ...f.base, actualOutcome: "applied", resolvedData: { ok: true } }) });
    expect(res.status).toBe(409);
    expect((await res.json()).error.code).toBe("INVALID_RECOVERY_IDENTITY");
    const row = await readRow(f.stub, f.base.key);
    expect(row.status).toBe("unknown");
  });

  it("moves expired unknown to a tombstone atomically and blocks key reuse after tombstone retention", async () => {
    const fixedNow = 1800000002000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const f = await fixture("unknown-tombstone");
      await runInDurableObject(f.stub, (_instance, state) => {
        state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
        state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown', unknownSince=?, unknownExpiresAt=?, claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL WHERE key=?`, fixedNow - UNKNOWN_RETENTION_MS, fixedNow, f.base.key);
      });
      await runInDurableObject(f.stub, async (instance) => instance.alarm());
      const row = await readRow(f.stub, f.base.key);
      expect(row).toBeUndefined();
      const tombstone = await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`SELECT * FROM idempotency_tombstones WHERE key=?`, f.base.key).toArray()[0]);
      expect(tombstone.taskId).toBe(f.base.taskId);
      await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`UPDATE idempotency_tombstones SET retentionExpiresAt=? WHERE key=?`, fixedNow - 1, f.base.key));
      const retry = await f.stub.fetch("https://do/createTask", { method: "POST", headers: INTERNAL, body: json({ ...f.base, taskId: "new-task" }) });
      expect(retry.status).toBe(409);
      expect((await retry.json()).error.code).toBe("IDEMPOTENCY_TOMBSTONED");
    } finally { clock.mockRestore(); }
  });

  it("does not delete source row on tombstone identity conflict and continues other rows", async () => {
    const fixedNow = 1800000003000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const f = await fixture("tombstone-conflict");
      const otherKey = "independent-unknown";
      await runInDurableObject(f.stub, (_instance, state) => {
        state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
        state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown', unknownSince=?, unknownExpiresAt=?, claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL WHERE key=?`, fixedNow - UNKNOWN_RETENTION_MS, fixedNow, f.base.key);
        state.storage.sql.exec(`INSERT INTO idempotency_keys (scope,operation,key,taskId,requestHash,status,expiresAt,createdAt,attempt,unknownSince,unknownExpiresAt) VALUES ('scope','telegram_message',?,'other-task','other-hash','unknown',?,?,1,?,?)`, otherKey, fixedNow, fixedNow - 1000, fixedNow - UNKNOWN_RETENTION_MS, fixedNow);
        state.storage.sql.exec(`INSERT INTO idempotency_tombstones (scope,operation,key,taskId,requestHash,reason,sourceStatus,createdAt) VALUES (?,?,?,?,?,'existing','unknown',?)`, f.base.scope, f.base.operation, f.base.key, "different-task", f.base.requestHash, fixedNow);
      });
      await runInDurableObject(f.stub, async (instance) => instance.alarm());
      expect((await readRow(f.stub, f.base.key)).status).toBe("unknown");
      expect(await readRow(f.stub, otherKey)).toBeUndefined();
    } finally { clock.mockRestore(); }
  });

  it("backfills legacy unknown rows from migration application time and preserves all five statuses", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("p0-v3-to-v4-migration");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);
    const migrationNow = 1800000004000;
    await runInDurableObject(stub, (_instance, state) => {
      const sql = state.storage.sql;
      sql.exec(`DROP TABLE IF EXISTS idempotency_tombstones; DROP TABLE IF EXISTS migration_audit; DROP TABLE IF EXISTS dedup_tombstone_intervals; DROP TABLE IF EXISTS schema_meta; DROP TABLE IF EXISTS project_notes; DROP TABLE IF EXISTS chat_history; DROP TABLE IF EXISTS confirmations; DROP TABLE IF EXISTS update_dedup; DROP TABLE IF EXISTS idempotency_keys; DROP TABLE IF EXISTS coordinator_leases; DROP TABLE IF EXISTS inbound_updates; DROP TABLE IF EXISTS task_payloads;`);
      runMigrations(sql, MIGRATIONS.slice(0, 3), migrationNow - 10000);
      for (const [i, status] of ["processing", "claimed", "completed", "failed", "unknown"].entries()) {
        sql.exec(`INSERT INTO idempotency_keys (scope,operation,key,taskId,requestHash,status,expiresAt,createdAt,attempt) VALUES ('s','o',?,?,? ,?, ?, ?, 1)`, `k${i}`, `t${i}`, `h${i}`, status, migrationNow + 100000, migrationNow - 999999);
      }
      sql.exec(`INSERT INTO coordinator_leases (taskId,workerId,leaseToken,attempt,leaseExpiresAt) VALUES ('t4','w','l',1,?)`, migrationNow + 50000);
      runMigrations(sql, MIGRATIONS, migrationNow);
      const version = sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v;
      expect(version).toBe(10);
      const statuses = sql.exec(`SELECT status FROM idempotency_keys ORDER BY key`).toArray().map((x) => x.status);
      expect(statuses).toEqual(["processing", "claimed", "completed", "failed", "unknown"]);
      const unknown = sql.exec(`SELECT unknownSince, unknownExpiresAt FROM idempotency_keys WHERE key='k4'`).one();
      expect(unknown.unknownSince).toBe(migrationNow);
      expect(unknown.unknownExpiresAt).toBe(migrationNow + UNKNOWN_RETENTION_MS);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM idempotency_tombstones`).one().n).toBe(0);
      runMigrations(sql, MIGRATIONS, migrationNow + 1);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM idempotency_keys`).one().n).toBe(5);
    });
  });

  it("rolls back all transaction writes when an internal error escapes transactionSync", async () => {
    const f = await fixture("rollback");
    await runInDurableObject(f.stub, (_instance, state) => {
      expect(() => state.storage.transactionSync(() => {
        state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown' WHERE key=?`, f.base.key);
        state.storage.sql.exec(`INSERT INTO idempotency_tombstones (scope,operation,key,taskId,requestHash,reason,sourceStatus,createdAt) VALUES (?,?,?,?,?,'test','unknown',?)`, f.base.scope, f.base.operation, f.base.key, f.base.taskId, f.base.requestHash, Date.now());
        throw new Error("forced rollback");
      })).toThrow("forced rollback");
      const row = state.storage.sql.exec(`SELECT status FROM idempotency_keys WHERE key=?`, f.base.key).one();
      const tombstones = state.storage.sql.exec(`SELECT COUNT(*) AS n FROM idempotency_tombstones WHERE key=?`, f.base.key).one().n;
      expect(row.status).toBe("claimed");
      expect(tombstones).toBe(0);
    });
  });
  it("returns LEASE_MISSING for processing rows without a lease and does not recreate one", async () => {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("p0-create-missing-lease");
    const stub = env.THREE_DROTS_COORDINATOR.get(id);
    const payload = { taskId: "task-create-missing", workerId: "worker-1", scope: "scope", operation: "telegram_message", key: "missing-lease", requestHash: "hash" };
    const created = await stub.fetch("https://do/createTask", { method: "POST", headers: INTERNAL, body: json(payload) });
    expect(created.status).toBe(200);
    await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, payload.taskId));
    const retry = await stub.fetch("https://do/createTask", { method: "POST", headers: INTERNAL, body: json(payload) });
    expect(retry.status).toBe(409);
    expect((await retry.json()).error.code).toBe("LEASE_MISSING");
    const leases = await runInDurableObject(stub, (_instance, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM coordinator_leases WHERE taskId=?`, payload.taskId).one().n);
    expect(leases).toBe(0);
  });

  it("compares failed reconciliation repeats exactly", async () => {
    const f = await fixture("failed-reconcile-repeat");
    await runInDurableObject(f.stub, (_instance, state) => {
      state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
      state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown', claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL WHERE key=?`, f.base.key);
    });
    const body = { ...f.base, actualOutcome: "failed", failureData: { code: "PROVIDER_TIMEOUT", category: "provider", retryable: false } };
    const first = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json(body) });
    expect(first.status).toBe(200);
    const repeat = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json(body) });
    expect(repeat.status).toBe(200);
    expect((await repeat.json()).cached).toBe(true);
    const changed = await f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json({ ...body, failureData: { code: "PROVIDER_TIMEOUT", category: "provider", retryable: true } }) });
    expect(changed.status).toBe(409);
    expect((await changed.json()).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("serializes a commit/reconcile race without two terminal outcomes", async () => {
    const f = await fixture("commit-reconcile-race");
    const [commit, reconcile] = await Promise.all([
      f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit()) }),
      f.stub.fetch("https://do/reconcile", { method: "POST", headers: ADMIN, body: json({ ...f.base, actualOutcome: "applied", resolvedData: { result: "recovered" } }) }),
    ]);
    const row = await readRow(f.stub, f.base.key);
    expect(["completed", "failed"]).toContain(row.status);
    expect([commit.status, reconcile.status].filter((x) => x === 200).length).toBe(1);
    expect([commit.status, reconcile.status].every((x) => x === 200 || x === 409)).toBe(true);
  });

  it("creates a terminal tombstone for protected operations after terminal retention expires", async () => {
    const fixedNow = 1800000005000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const f = await fixture("terminal-tombstone");
      const committed = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit()) });
      expect(committed.status).toBe(200);
      await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`UPDATE idempotency_keys SET expiresAt=? WHERE key=?`, fixedNow, f.base.key));
      await runInDurableObject(f.stub, async (instance) => instance.alarm());
      expect(await readRow(f.stub, f.base.key)).toBeUndefined();
      const tombstone = await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`SELECT sourceStatus FROM idempotency_tombstones WHERE key=?`, f.base.key).toArray()[0]);
      expect(tombstone.sourceStatus).toBe("completed");
    } finally { clock.mockRestore(); }
  });

  it("maps a real transaction failure to 500 and rolls back terminal status, history and dedup", async () => {
    const f = await fixture("commit-side-effect-rollback");
    await runInDurableObject(f.stub, (_instance, state) => {
      state.storage.sql.exec(
        `INSERT INTO inbound_updates (botScope,updateId,chatId,status,outcome,leaseToken,attempt,leaseExpiresAt,updatedAt) VALUES ('rollback-bot',88,'1','processing','pending','dedup-token',1,?,?)`,
        Date.now() + 60000, Date.now(),
      );
      state.storage.sql.exec(`CREATE TRIGGER force_dedup_failure BEFORE UPDATE ON inbound_updates BEGIN SELECT RAISE(ABORT, 'forced dedup failure'); END`);
    });
    const res = await f.stub.fetch("https://do/commitResult", {
      method: "POST", headers: INTERNAL,
      body: json(f.commit({ botScope: "rollback-bot", updateId: 88, historyRecord: { chatId: "1", model: "gpt", role: "assistant", content: "must rollback" } })),
    });
    expect(res.status).toBe(500);
    expect((await res.json()).error.code).toBe("INTERNAL_ERROR");
    const row = await readRow(f.stub, f.base.key);
    expect(row.status).toBe("claimed");
    await runInDurableObject(f.stub, (_instance, state) => {
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM chat_history`).one().n).toBe(0);
      expect(state.storage.sql.exec(`SELECT status FROM inbound_updates WHERE botScope='rollback-bot' AND updateId=88`).one().status).toBe("processing");
      expect(state.storage.sql.exec(`SELECT COUNT(*) AS n FROM coordinator_leases WHERE taskId=?`, f.base.taskId).one().n).toBe(1);
    });
  });

  it("does not extend unknown retention when alarm processes the same row again", async () => {
    const fixedNow = 1800000006000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const f = await fixture("unknown-no-extension");
      const originalSince = fixedNow - 1000;
      const originalExpiry = originalSince + UNKNOWN_RETENTION_MS;
      await runInDurableObject(f.stub, (_instance, state) => {
        state.storage.sql.exec(`DELETE FROM coordinator_leases WHERE taskId=?`, f.base.taskId);
        state.storage.sql.exec(`UPDATE idempotency_keys SET status='unknown', unknownSince=?, unknownExpiresAt=?, claimToken=NULL, claimedBy=NULL, claimExpiresAt=NULL WHERE key=?`, originalSince, originalExpiry, f.base.key);
      });
      await runInDurableObject(f.stub, async (instance) => instance.alarm());
      const row = await readRow(f.stub, f.base.key);
      expect(row.unknownSince).toBe(originalSince);
      expect(row.unknownExpiresAt).toBe(originalExpiry);
    } finally { clock.mockRestore(); }
  });

  it("keeps an expired unknown row while a lease or claim is still active", async () => {
    const fixedNow = 1800000007000;
    const clock = vi.spyOn(Date, "now").mockReturnValue(fixedNow);
    try {
      const f = await fixture("unknown-active-fence");
      await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(
        `UPDATE idempotency_keys SET status='unknown', unknownSince=?, unknownExpiresAt=?, claimExpiresAt=? WHERE key=?`,
        fixedNow - UNKNOWN_RETENTION_MS, fixedNow, fixedNow + 1000, f.base.key,
      ));
      await runInDurableObject(f.stub, async (instance) => instance.alarm());
      expect((await readRow(f.stub, f.base.key)).status).toBe("unknown");
      const count = await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`SELECT COUNT(*) AS n FROM idempotency_tombstones WHERE key=?`, f.base.key).one().n);
      expect(count).toBe(0);
    } finally { clock.mockRestore(); }
  });

  it("canonicalizes object key order but preserves array order", async () => {
    const f = await fixture("canonical-json");
    const first = await f.stub.fetch("https://do/commitResult", {
      method: "POST", headers: INTERNAL,
      body: json(f.commit({ responseData: { nested: { b: 2, a: 1 }, items: [1, 2] } })),
    });
    expect(first.status).toBe(200);
    const sameKeysDifferentOrder = await f.stub.fetch("https://do/commitResult", {
      method: "POST", headers: INTERNAL,
      body: json(f.commit({ responseData: { items: [1, 2], nested: { a: 1, b: 2 } } })),
    });
    expect(sameKeysDifferentOrder.status).toBe(200);
    expect((await sameKeysDifferentOrder.json()).cached).toBe(true);
    const reorderedArray = await f.stub.fetch("https://do/commitResult", {
      method: "POST", headers: INTERNAL,
      body: json(f.commit({ responseData: { items: [2, 1], nested: { a: 1, b: 2 } } })),
    });
    expect(reorderedArray.status).toBe(409);
  });

  it("rejects unverifiable legacy terminal rows without terminalContext", async () => {
    const f = await fixture("legacy-terminal-context");
    const first = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit()) });
    expect(first.status).toBe(200);
    await runInDurableObject(f.stub, (_instance, state) => state.storage.sql.exec(`UPDATE idempotency_keys SET terminalContext=NULL WHERE key=?`, f.base.key));
    const retry = await f.stub.fetch("https://do/commitResult", { method: "POST", headers: INTERNAL, body: json(f.commit()) });
    expect(retry.status).toBe(409);
    expect((await retry.json()).error.code).toBe("TERMINAL_CONTEXT_UNVERIFIABLE");
  });

});
