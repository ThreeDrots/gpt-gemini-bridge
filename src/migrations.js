export const UNKNOWN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

export const MIGRATIONS = [
  {
    version: 1,
    queries: [
      `CREATE TABLE IF NOT EXISTS project_notes (id TEXT PRIMARY KEY, text TEXT CHECK(length(text) <= 1000), tags TEXT, createdAt INTEGER, updatedAt INTEGER, createdBy TEXT, sourceChatId TEXT);`,
      `CREATE TABLE IF NOT EXISTS chat_history (id TEXT PRIMARY KEY, chatId TEXT, model TEXT, role TEXT, content TEXT CHECK(length(content) <= 4000), createdAt INTEGER);`,
      `CREATE INDEX IF NOT EXISTS idx_chat_model_time ON chat_history(chatId, model, createdAt DESC);`,
      `CREATE TABLE IF NOT EXISTS confirmations (id TEXT PRIMARY KEY, chatId TEXT, actionType TEXT, status TEXT CHECK(status IN ('pending', 'executed', 'expired')), payload TEXT, expiresAt INTEGER, createdAt INTEGER);`,
      `CREATE TABLE IF NOT EXISTS update_dedup (botScope TEXT, updateId INTEGER, chatId TEXT, status TEXT CHECK(status IN ('processing', 'completed', 'failed', 'unknown')), outcome TEXT CHECK(outcome IN ('applied', 'ignored', 'failed', 'pending')), leaseToken TEXT, attempt INTEGER DEFAULT 1, leaseExpiresAt INTEGER, updatedAt INTEGER, PRIMARY KEY (botScope, updateId));`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys (scope TEXT, operation TEXT, key TEXT, requestHash TEXT, responseData TEXT, status TEXT CHECK(status IN ('processing', 'claimed', 'completed', 'failed', 'unknown')), expiresAt INTEGER, createdAt INTEGER, PRIMARY KEY (scope, operation, key));`,
      `CREATE TABLE IF NOT EXISTS coordinator_leases (taskId TEXT PRIMARY KEY, workerId TEXT, leaseToken TEXT, attempt INTEGER, leaseExpiresAt INTEGER);`
    ]
  },
  {
    version: 2,
    queries: [
      `ALTER TABLE idempotency_keys ADD COLUMN taskId TEXT;`,
      `ALTER TABLE idempotency_keys ADD COLUMN attempt INTEGER DEFAULT 1;`,
      `UPDATE idempotency_keys SET status = 'failed' WHERE status = 'processing' AND taskId IS NULL;`,
      `UPDATE idempotency_keys SET taskId = 'legacy_' || lower(hex(randomblob(8))) WHERE taskId IS NULL;`,
      `UPDATE idempotency_keys SET expiresAt = COALESCE(expiresAt, strftime('%s','now') * 1000 + 86400000);`,
      `UPDATE idempotency_keys SET createdAt = COALESCE(createdAt, strftime('%s','now') * 1000);`,
      `UPDATE idempotency_keys SET attempt = COALESCE(attempt, 1);`
    ]
  },
  {
    version: 3,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS migration_audit (migrationVersion INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (migrationVersion, event));`);
      const counts = sql.exec(`SELECT COUNT(*) AS total, COALESCE(SUM(botScope IS NULL), 0) AS nullBotScope, COALESCE(SUM(updateId IS NULL), 0) AS nullUpdateId, COALESCE(SUM(botScope IS NULL AND updateId IS NULL), 0) AS nullBoth FROM update_dedup WHERE botScope IS NULL OR updateId IS NULL`).one();
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (3, 'v3_update_dedup_null_delete', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify(counts), migrationNow);
      sql.exec(`DELETE FROM update_dedup WHERE botScope IS NULL OR updateId IS NULL;`);
      const remaining = sql.exec(`SELECT COUNT(*) AS n FROM update_dedup WHERE botScope IS NULL OR updateId IS NULL`).one().n;
      if (remaining !== 0) throw new Error(`V3_DEDUP_NULL_DELETE_INCOMPLETE: remaining ${remaining}`);
      const leaseCounts = sql.exec(`SELECT COUNT(*) AS total, COALESCE(SUM((taskId IS NULL OR TRIM(taskId, char(9,10,11,12,13,32)) = '' OR workerId IS NULL OR TRIM(workerId, char(9,10,11,12,13,32)) = '' OR leaseToken IS NULL OR TRIM(leaseToken, char(9,10,11,12,13,32)) = '' OR attempt IS NULL OR typeof(attempt) <> 'integer' OR attempt < 1 OR leaseExpiresAt IS NULL OR typeof(leaseExpiresAt) <> 'integer')), 0) AS incomplete, COALESCE(SUM((taskId IS NULL OR TRIM(taskId, char(9,10,11,12,13,32)) = '' OR workerId IS NULL OR TRIM(workerId, char(9,10,11,12,13,32)) = '' OR leaseToken IS NULL OR TRIM(leaseToken, char(9,10,11,12,13,32)) = '' OR attempt IS NULL OR typeof(attempt) <> 'integer' OR attempt < 1 OR leaseExpiresAt IS NULL OR typeof(leaseExpiresAt) <> 'integer') AND leaseExpiresAt IS NOT NULL AND typeof(leaseExpiresAt) = 'integer' AND leaseExpiresAt <= ?), 0) AS incompleteExpired, COALESCE(SUM((taskId IS NULL OR TRIM(taskId, char(9,10,11,12,13,32)) = '' OR workerId IS NULL OR TRIM(workerId, char(9,10,11,12,13,32)) = '' OR leaseToken IS NULL OR TRIM(leaseToken, char(9,10,11,12,13,32)) = '' OR attempt IS NULL OR typeof(attempt) <> 'integer' OR attempt < 1 OR leaseExpiresAt IS NULL OR typeof(leaseExpiresAt) <> 'integer') AND (leaseExpiresAt IS NULL OR typeof(leaseExpiresAt) <> 'integer' OR leaseExpiresAt > ?)), 0) AS incompleteLive FROM coordinator_leases`, migrationNow, migrationNow).one();
      if (leaseCounts.incompleteLive > 0) throw new Error(`V3_LEASE_INCOMPLETE_LIVE: count ${leaseCounts.incompleteLive}`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (3, 'v3_coordinator_leases_incomplete_expired', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify(leaseCounts), migrationNow);
      const queries = [
      `CREATE TABLE IF NOT EXISTS update_dedup_new (botScope TEXT NOT NULL, updateId INTEGER NOT NULL, chatId TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed', 'unknown')), outcome TEXT NOT NULL CHECK(outcome IN ('applied', 'ignored', 'failed', 'pending')), leaseToken TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, leaseExpiresAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY (botScope, updateId));`,
      `INSERT INTO update_dedup_new SELECT botScope, updateId, COALESCE(chatId, ''), CASE WHEN status IN ('processing', 'completed', 'failed', 'unknown') THEN status ELSE 'unknown' END, CASE WHEN outcome IN ('applied', 'ignored', 'failed', 'pending') THEN outcome ELSE 'pending' END, COALESCE(leaseToken, ''), COALESCE(attempt, 1), COALESCE(leaseExpiresAt, 0), COALESCE(updatedAt, 0) FROM update_dedup;`,
      `DROP TABLE update_dedup;`,
      `ALTER TABLE update_dedup_new RENAME TO update_dedup;`,
      `CREATE TABLE IF NOT EXISTS idempotency_keys_new (scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL, taskId TEXT NOT NULL, requestHash TEXT NOT NULL, responseData TEXT, status TEXT NOT NULL CHECK(status IN ('processing', 'claimed', 'completed', 'failed', 'unknown')), expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, claimToken TEXT, claimedBy TEXT, claimExpiresAt INTEGER, PRIMARY KEY (scope, operation, key));`,
      `INSERT INTO idempotency_keys_new SELECT COALESCE(scope, 'legacy_s_' || lower(hex(randomblob(8)))), COALESCE(operation, 'legacy_o_' || lower(hex(randomblob(8)))), COALESCE(key, 'legacy_k_' || lower(hex(randomblob(8)))), COALESCE(taskId, 'legacy_t_' || lower(hex(randomblob(8)))), COALESCE(requestHash, 'legacy_h_' || lower(hex(randomblob(8)))), responseData, CASE WHEN status IN ('processing', 'claimed', 'completed', 'failed', 'unknown') THEN status ELSE 'failed' END, COALESCE(expiresAt, 0), COALESCE(createdAt, 0), COALESCE(attempt, 1), NULL, NULL, NULL FROM idempotency_keys;`,
      `DROP TABLE idempotency_keys;`,
      `ALTER TABLE idempotency_keys_new RENAME TO idempotency_keys;`,
      `CREATE TABLE IF NOT EXISTS coordinator_leases_new (taskId TEXT NOT NULL PRIMARY KEY, workerId TEXT NOT NULL, leaseToken TEXT NOT NULL, attempt INTEGER NOT NULL, leaseExpiresAt INTEGER NOT NULL);`,
      `INSERT INTO coordinator_leases_new SELECT taskId, workerId, leaseToken, attempt, leaseExpiresAt FROM coordinator_leases WHERE taskId IS NOT NULL AND TRIM(taskId, char(9,10,11,12,13,32)) <> '' AND workerId IS NOT NULL AND TRIM(workerId, char(9,10,11,12,13,32)) <> '' AND leaseToken IS NOT NULL AND TRIM(leaseToken, char(9,10,11,12,13,32)) <> '' AND attempt IS NOT NULL AND typeof(attempt) = 'integer' AND attempt >= 1 AND leaseExpiresAt IS NOT NULL AND typeof(leaseExpiresAt) = 'integer';`,
      `DROP TABLE coordinator_leases;`,
      `ALTER TABLE coordinator_leases_new RENAME TO coordinator_leases;`
      ];
      for (const query of queries) sql.exec(query);
    }
  },
  {
    version: 4,
    apply(sql, migrationNow) {
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN unknownSince INTEGER;`);
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN unknownExpiresAt INTEGER;`);
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN terminalContext TEXT;`);
      sql.exec(
        `UPDATE idempotency_keys SET unknownSince=?, unknownExpiresAt=?
         WHERE status='unknown' AND (unknownSince IS NULL OR unknownExpiresAt IS NULL)`,
        migrationNow, migrationNow + UNKNOWN_RETENTION_MS,
      );
      sql.exec(`CREATE TABLE idempotency_tombstones (
        scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL,
        taskId TEXT NOT NULL, requestHash TEXT NOT NULL, reason TEXT NOT NULL,
        sourceStatus TEXT NOT NULL CHECK(sourceStatus IN ('unknown','completed','failed')),
        terminalContext TEXT, createdAt INTEGER NOT NULL, retentionExpiresAt INTEGER,
        PRIMARY KEY(scope, operation, key)
      );`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_status_expiry ON idempotency_keys(status, expiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_expiry ON idempotency_keys(expiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_task ON idempotency_keys(taskId);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_unknown_expiry ON idempotency_keys(status, unknownExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_claim_expiry ON idempotency_keys(claimExpiresAt);`);
      sql.exec(`CREATE INDEX idx_lease_expiry ON coordinator_leases(leaseExpiresAt);`);
      sql.exec(`CREATE INDEX idx_dedup_updated ON update_dedup(updatedAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_tombstone_task ON idempotency_tombstones(taskId);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_tombstone_expiry ON idempotency_tombstones(retentionExpiresAt);`);
    }
  },
  {
    version: 5,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS migration_audit (migrationVersion INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (migrationVersion, event));`);
      const before = sql.exec(`SELECT COUNT(*) AS n FROM update_dedup`).one().n;
      sql.exec(`CREATE TABLE update_dedup_new (botScope TEXT NOT NULL, updateId INTEGER NOT NULL, chatId TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('processing', 'completed', 'failed', 'unknown', 'retired')), outcome TEXT NOT NULL CHECK(outcome IN ('applied', 'ignored', 'failed', 'pending')), leaseToken TEXT NOT NULL, attempt INTEGER NOT NULL DEFAULT 1, leaseExpiresAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, PRIMARY KEY (botScope, updateId));`);
      sql.exec(`INSERT INTO update_dedup_new SELECT botScope, updateId, chatId, status, outcome, leaseToken, attempt, leaseExpiresAt, updatedAt FROM update_dedup;`);
      sql.exec(`DROP TABLE update_dedup;`);
      sql.exec(`ALTER TABLE update_dedup_new RENAME TO update_dedup;`);
      sql.exec(`CREATE INDEX idx_dedup_updated ON update_dedup(updatedAt);`);
      const after = sql.exec(`SELECT COUNT(*) AS n FROM update_dedup`).one().n;
      if (after !== before) throw new Error(`V5_DEDUP_ROW_COUNT_CHANGED: before ${before}, after ${after}`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (5, 'v5_update_dedup_retired_status', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ rowsBefore: before, rowsAfter: after }), migrationNow);
    }
  }
,
  {
    version: 6,
    apply(sql, migrationNow) {
      sql.exec(`ALTER TABLE update_dedup ADD COLUMN retiredAt INTEGER;`);
      sql.exec(`CREATE TABLE dedup_tombstone_intervals (botScope TEXT NOT NULL, sourceScope TEXT NOT NULL, sourceEpoch INTEGER NOT NULL DEFAULT 1 CHECK(sourceEpoch >= 1), rangeStart INTEGER NOT NULL, rangeEnd INTEGER NOT NULL CHECK(rangeEnd >= rangeStart), createdAt INTEGER NOT NULL, PRIMARY KEY (botScope, sourceScope, sourceEpoch, rangeStart));`);
      sql.exec(`CREATE INDEX idx_dedup_tombstone_range ON dedup_tombstone_intervals(botScope, sourceScope, sourceEpoch, rangeStart, rangeEnd);`);
      sql.exec(`CREATE TRIGGER dedup_tombstone_no_overlap_insert BEFORE INSERT ON dedup_tombstone_intervals WHEN EXISTS (SELECT 1 FROM dedup_tombstone_intervals WHERE botScope=NEW.botScope AND sourceScope=NEW.sourceScope AND sourceEpoch=NEW.sourceEpoch AND rangeStart<=NEW.rangeEnd AND rangeEnd>=NEW.rangeStart) BEGIN SELECT RAISE(ABORT, 'DEDUP_TOMBSTONE_OVERLAP'); END;`);
      sql.exec(`CREATE TRIGGER dedup_tombstone_no_overlap_update BEFORE UPDATE ON dedup_tombstone_intervals WHEN EXISTS (SELECT 1 FROM dedup_tombstone_intervals WHERE rowid<>OLD.rowid AND botScope=NEW.botScope AND sourceScope=NEW.sourceScope AND sourceEpoch=NEW.sourceEpoch AND rangeStart<=NEW.rangeEnd AND rangeEnd>=NEW.rangeStart) BEGIN SELECT RAISE(ABORT, 'DEDUP_TOMBSTONE_OVERLAP'); END;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (6, 'v6_retired_at_tombstone_intervals', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ retiredAtColumn: true, intervalTombstones: true }), migrationNow);
    }
  },
  {
    version: 7,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TRIGGER confirmations_transition_guard BEFORE UPDATE OF status ON confirmations WHEN NOT (OLD.status='pending' AND NEW.status IN ('executed','expired')) BEGIN SELECT RAISE(ABORT, 'CONFIRMATION_TRANSITION_INVALID'); END;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (7, 'v7_confirmations_transition_guard', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ allowed: ['pending->executed','pending->expired'] }), migrationNow);
    }
  },
  {
    version: 8,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS migration_audit (migrationVersion INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (migrationVersion, event));`);

      // inbound_updates is the sole Telegram dedup source from V8 onward.
      // Legacy update_dedup rows are copied once, then the old table is dropped.
      sql.exec(`CREATE TABLE IF NOT EXISTS inbound_updates (
        botScope TEXT NOT NULL,
        updateId INTEGER NOT NULL,
        chatId TEXT NOT NULL,
        taskId TEXT,
        requestHash TEXT,
        status TEXT NOT NULL CHECK(status IN ('processing','completed','failed','unknown','retired')),
        outcome TEXT NOT NULL CHECK(outcome IN ('applied','ignored','failed','pending')),
        leaseToken TEXT NOT NULL DEFAULT '',
        attempt INTEGER NOT NULL DEFAULT 1,
        leaseExpiresAt INTEGER NOT NULL DEFAULT 0,
        createdAt INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL DEFAULT 0,
        retiredAt INTEGER,
        PRIMARY KEY (botScope, updateId)
      );`);
      const legacyDedup = sql.exec(`SELECT name FROM sqlite_master WHERE type='table' AND name='update_dedup'`).toArray()[0];
      if (legacyDedup) {
        sql.exec(`INSERT OR IGNORE INTO inbound_updates
          (botScope, updateId, chatId, taskId, requestHash, status, outcome, leaseToken, attempt, leaseExpiresAt, createdAt, updatedAt, retiredAt)
          SELECT d.botScope, d.updateId, d.chatId, i.taskId, i.requestHash, d.status, d.outcome,
                 d.leaseToken, d.attempt, d.leaseExpiresAt, d.updatedAt, d.updatedAt, d.retiredAt
          FROM update_dedup d
          LEFT JOIN idempotency_keys i
            ON i.key = CAST(d.updateId AS TEXT)
           AND i.scope = 'telegram:' || d.chatId
           AND i.operation IN ('telegram_message', 'telegram_start')`);
        sql.exec(`DROP TABLE update_dedup;`);
      }
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_inbound_status_updated ON inbound_updates(status, updatedAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_inbound_task ON inbound_updates(taskId);`);

      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN claimRequestId TEXT;`);
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN claimEpoch INTEGER NOT NULL DEFAULT 0;`);
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN executionStartedAt INTEGER;`);
      sql.exec(`ALTER TABLE idempotency_keys ADD COLUMN executionDeadline INTEGER;`);
      sql.exec(`ALTER TABLE coordinator_leases ADD COLUMN executionDeadline INTEGER;`);
      sql.exec(`UPDATE idempotency_keys SET executionDeadline = createdAt + 300000
        WHERE executionDeadline IS NULL AND status IN ('processing','claimed');`);
      sql.exec(`UPDATE coordinator_leases SET executionDeadline = leaseExpiresAt + 240000
        WHERE executionDeadline IS NULL;`);

      sql.exec(`CREATE TABLE IF NOT EXISTS task_payloads (
        taskId TEXT NOT NULL PRIMARY KEY,
        scope TEXT NOT NULL,
        operation TEXT NOT NULL,
        key TEXT NOT NULL,
        chatId TEXT NOT NULL,
        updateId INTEGER NOT NULL,
        normalizedText TEXT NOT NULL CHECK(length(normalizedText) <= 3800),
        modelRoute TEXT NOT NULL,
        requestHash TEXT NOT NULL,
        payloadVersion INTEGER NOT NULL,
        contractVersion INTEGER NOT NULL,
        createdAt INTEGER NOT NULL,
        payloadExpiresAt INTEGER NOT NULL,
        terminalAt INTEGER,
        UNIQUE(scope, operation, key)
      );`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_task_payload_expiry ON task_payloads(payloadExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_task_payload_terminal_expiry ON task_payloads(terminalAt, payloadExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_deadline ON idempotency_keys(status, executionDeadline);`);

      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt)
        VALUES (8, 'v8_accepted_payload_claim_fencing', ?, ?)
        ON CONFLICT(migrationVersion, event) DO NOTHING`,
        JSON.stringify({ inboundUpdates: true, taskPayloads: true, claimEpoch: true, executionStartedAt: true, executionDeadline: true }),
        migrationNow);
    }
  },
  {
    version: 9,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS migration_audit (migrationVersion INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (migrationVersion, event));`);

      // V9 delivery lifecycle. Rebuild tables whose CHECK constraints gain
      // result_ready / delivery_unknown / delivered / delivery_failed.
      sql.exec(`CREATE TABLE idempotency_keys_v9 (
        scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL,
        taskId TEXT NOT NULL, requestHash TEXT NOT NULL, responseData TEXT,
        status TEXT NOT NULL CHECK(status IN ('processing','claimed','result_ready','delivery_unknown','delivered','delivery_failed','completed','failed','unknown')),
        expiresAt INTEGER NOT NULL, createdAt INTEGER NOT NULL, attempt INTEGER NOT NULL DEFAULT 1,
        claimToken TEXT, claimedBy TEXT, claimExpiresAt INTEGER,
        unknownSince INTEGER, unknownExpiresAt INTEGER, terminalContext TEXT,
        claimRequestId TEXT, claimEpoch INTEGER NOT NULL DEFAULT 0,
        executionStartedAt INTEGER, executionDeadline INTEGER,
        PRIMARY KEY (scope, operation, key)
      );`);
      sql.exec(`INSERT INTO idempotency_keys_v9
        (scope, operation, key, taskId, requestHash, responseData, status, expiresAt, createdAt,
         attempt, claimToken, claimedBy, claimExpiresAt, unknownSince, unknownExpiresAt, terminalContext,
         claimRequestId, claimEpoch, executionStartedAt, executionDeadline)
        SELECT scope, operation, key, taskId, requestHash, responseData, status, expiresAt, createdAt,
               attempt, claimToken, claimedBy, claimExpiresAt, unknownSince, unknownExpiresAt, terminalContext,
               claimRequestId, COALESCE(claimEpoch, 0), executionStartedAt, executionDeadline
        FROM idempotency_keys;`);
      sql.exec(`DROP TABLE idempotency_keys;`);
      sql.exec(`ALTER TABLE idempotency_keys_v9 RENAME TO idempotency_keys;`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_status_expiry ON idempotency_keys(status, expiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_expiry ON idempotency_keys(expiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_task ON idempotency_keys(taskId);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_unknown_expiry ON idempotency_keys(status, unknownExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_claim_expiry ON idempotency_keys(claimExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_idem_deadline ON idempotency_keys(status, executionDeadline);`);

      sql.exec(`CREATE TABLE idempotency_tombstones_v9 (
        scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL,
        taskId TEXT NOT NULL, requestHash TEXT NOT NULL, reason TEXT NOT NULL,
        sourceStatus TEXT NOT NULL CHECK(sourceStatus IN ('unknown','completed','failed','delivered','delivery_failed')),
        terminalContext TEXT, createdAt INTEGER NOT NULL, retentionExpiresAt INTEGER,
        PRIMARY KEY(scope, operation, key)
      );`);
      sql.exec(`INSERT INTO idempotency_tombstones_v9 SELECT * FROM idempotency_tombstones;`);
      sql.exec(`DROP TABLE idempotency_tombstones;`);
      sql.exec(`ALTER TABLE idempotency_tombstones_v9 RENAME TO idempotency_tombstones;`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_tombstone_task ON idempotency_tombstones(taskId);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_tombstone_expiry ON idempotency_tombstones(retentionExpiresAt);`);

      // One outbox row per task. The row is inserted in the same transaction
      // that moves the task to result_ready, before any Telegram send.
      // Legacy V8 'completed' rows are not backfilled: slice 1 recorded no
      // delivery marker, so inventing pending deliveries could duplicate
      // messages that were already sent.
      sql.exec(`CREATE TABLE IF NOT EXISTS delivery_outbox (
        deliveryId TEXT NOT NULL PRIMARY KEY,
        scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL,
        taskId TEXT NOT NULL UNIQUE,
        botScope TEXT NOT NULL, updateId INTEGER NOT NULL,
        chatId TEXT NOT NULL, text TEXT NOT NULL CHECK(length(text) <= 4096),
        status TEXT NOT NULL CHECK(status IN ('pending','sending','delivery_unknown','delivered','delivery_failed')),
        attemptCount INTEGER NOT NULL DEFAULT 0,
        deliveryEpoch INTEGER NOT NULL DEFAULT 0,
        claimToken TEXT, claimedBy TEXT, claimExpiresAt INTEGER,
        nextAttemptAt INTEGER NOT NULL,
        lastAttemptStartedAt INTEGER, lastErrorCode TEXT,
        telegramMessageId INTEGER,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deliveredAt INTEGER,
        UNIQUE(scope, operation, key)
      );`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_due ON delivery_outbox(status, nextAttemptAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_claim_expiry ON delivery_outbox(status, claimExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_task ON delivery_outbox(taskId);`);

      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt)
        VALUES (9, 'v9_result_ready_outbox_delivery', ?, ?)
        ON CONFLICT(migrationVersion, event) DO NOTHING`,
        JSON.stringify({ deliveryOutbox: true, legacyCompletedBackfilled: false }),
        migrationNow);
    }
  },
  {
    version: 10,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS migration_audit (migrationVersion INTEGER NOT NULL, event TEXT NOT NULL, detail TEXT NOT NULL, createdAt INTEGER NOT NULL, PRIMARY KEY (migrationVersion, event));`);

      // Slice 3 payload routing: selected participants + task visibility.
      // Legacy payloads keep participants NULL (placeholder/system routes).
      sql.exec(`ALTER TABLE task_payloads ADD COLUMN participants TEXT;`);
      sql.exec(`ALTER TABLE task_payloads ADD COLUMN visibility TEXT NOT NULL DEFAULT 'open' CHECK(visibility IN ('open','closed'));`);

      // Shared gang journal: one compact summary per open task, inserted in
      // the same transaction as result_ready. Closed tasks never enter it.
      sql.exec(`CREATE TABLE IF NOT EXISTS gang_journal (
        id TEXT NOT NULL PRIMARY KEY,
        chatId TEXT NOT NULL,
        taskId TEXT NOT NULL UNIQUE,
        participants TEXT NOT NULL,
        summary TEXT NOT NULL CHECK(length(summary) <= 1000),
        visibility TEXT NOT NULL DEFAULT 'open' CHECK(visibility IN ('open')),
        createdAt INTEGER NOT NULL
      );`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_gang_journal_chat_time ON gang_journal(chatId, createdAt DESC);`);

      // Persisted provider quota counters (Gemini free tier hard limit).
      // Reservation happens before the provider call and survives restarts
      // because it lives in Coordinator SQLite, not Worker memory.
      sql.exec(`CREATE TABLE IF NOT EXISTS model_quota_usage (
        provider TEXT NOT NULL,
        quotaDate TEXT NOT NULL,
        usedCount INTEGER NOT NULL DEFAULT 0 CHECK(usedCount >= 0),
        updatedAt INTEGER NOT NULL,
        PRIMARY KEY (provider, quotaDate)
      );`);

      // Long model replies: outbox stores the whole committed reply (capped
      // at 32768 chars) and delivery splits it into Telegram chunks.
      sql.exec(`CREATE TABLE delivery_outbox_v10 (
        deliveryId TEXT NOT NULL PRIMARY KEY,
        scope TEXT NOT NULL, operation TEXT NOT NULL, key TEXT NOT NULL,
        taskId TEXT NOT NULL UNIQUE,
        botScope TEXT NOT NULL, updateId INTEGER NOT NULL,
        chatId TEXT NOT NULL, text TEXT NOT NULL CHECK(length(text) <= 32768),
        status TEXT NOT NULL CHECK(status IN ('pending','sending','delivery_unknown','delivered','delivery_failed')),
        attemptCount INTEGER NOT NULL DEFAULT 0,
        deliveryEpoch INTEGER NOT NULL DEFAULT 0,
        claimToken TEXT, claimedBy TEXT, claimExpiresAt INTEGER,
        nextAttemptAt INTEGER NOT NULL,
        lastAttemptStartedAt INTEGER, lastErrorCode TEXT,
        telegramMessageId INTEGER,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, deliveredAt INTEGER,
        UNIQUE(scope, operation, key)
      );`);
      sql.exec(`INSERT INTO delivery_outbox_v10 (deliveryId, scope, operation, key, taskId, botScope, updateId, chatId, text, status, attemptCount, deliveryEpoch, claimToken, claimedBy, claimExpiresAt, nextAttemptAt, lastAttemptStartedAt, lastErrorCode, telegramMessageId, createdAt, updatedAt, deliveredAt) SELECT deliveryId, scope, operation, key, taskId, botScope, updateId, chatId, text, status, attemptCount, deliveryEpoch, claimToken, claimedBy, claimExpiresAt, nextAttemptAt, lastAttemptStartedAt, lastErrorCode, telegramMessageId, createdAt, updatedAt, deliveredAt FROM delivery_outbox;`);
      sql.exec(`DROP TABLE delivery_outbox;`);
      sql.exec(`ALTER TABLE delivery_outbox_v10 RENAME TO delivery_outbox;`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_due ON delivery_outbox(status, nextAttemptAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_claim_expiry ON delivery_outbox(status, claimExpiresAt);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_outbox_task ON delivery_outbox(taskId);`);

      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt)
        VALUES (10, 'v10_workers_journal_long_reply', ?, ?)
        ON CONFLICT(migrationVersion, event) DO NOTHING`,
        JSON.stringify({ gangJournal: true, participants: true, visibility: true, outboxTextMaxChars: 32768 }),
        migrationNow);
    }
  },
  {
    version: 11,
    apply(sql, migrationNow) {
      // Persistent Gemini circuit breaker. Three consecutive unknown/503
      // outcomes open a short cooldown without consuming the daily quota.
      sql.exec(`CREATE TABLE IF NOT EXISTS model_provider_circuit (
        provider TEXT NOT NULL PRIMARY KEY,
        consecutive503 INTEGER NOT NULL DEFAULT 0 CHECK(consecutive503 >= 0),
        openUntil INTEGER NOT NULL DEFAULT 0,
        updatedAt INTEGER NOT NULL
      );`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt)
        VALUES (11, 'v11_gemini_circuit_breaker', ?, ?)
        ON CONFLICT(migrationVersion, event) DO NOTHING`,
        JSON.stringify({ provider: 'gemini', threshold: 3, cooldownMs: 300000, refundUnknown503: true }),
        migrationNow);
    }
  },
  {
    version: 12,
    apply(sql, migrationNow) {
      // Persist per-chunk delivery progress so retries resume at the first
      // chunk not yet checkpointed instead of replaying the whole reply.
      sql.exec(`ALTER TABLE delivery_outbox ADD COLUMN nextChunkIndex INTEGER NOT NULL DEFAULT 0;`);
      sql.exec(`ALTER TABLE delivery_outbox ADD COLUMN chunkCount INTEGER;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt)
        VALUES (12, 'v12_outbox_chunk_progress', ?, ?)
        ON CONFLICT(migrationVersion, event) DO NOTHING`,
        JSON.stringify({ nextChunkIndex: true, chunkCount: true, checkpointAfterEachSuccessfulChunk: true }),
        migrationNow);
    }
  }
,
  {
    version: 13,
    apply(sql, migrationNow) {
      // Public contour «Фото генератор &Dr» (slice 1). Separate pub_* tables;
      // HQ tables and allowlist untouched. Tariffs v19.
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_users (id TEXT NOT NULL PRIMARY KEY, telegram_user_id INTEGER NOT NULL UNIQUE, status TEXT NOT NULL DEFAULT 'active', first_inviter_user_id TEXT, referral_code TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_rolling_events (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, resource_kind TEXT NOT NULL, related_type TEXT NOT NULL, related_id TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('reserved','consumed','released','refunded')), reserved_at INTEGER NOT NULL, consumed_at INTEGER, returns_at INTEGER, released_at INTEGER, idempotency_key TEXT NOT NULL, created_at INTEGER NOT NULL, UNIQUE(owner_user_id, idempotency_key));`);
      sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pub_rolling_active ON pub_rolling_events(related_type, related_id, resource_kind) WHERE status IN ('reserved','consumed');`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_balances (owner_user_id TEXT NOT NULL, resource_kind TEXT NOT NULL, available INTEGER NOT NULL DEFAULT 0 CHECK(available>=0), reserved INTEGER NOT NULL DEFAULT 0 CHECK(reserved>=0), updated_at INTEGER NOT NULL, PRIMARY KEY(owner_user_id, resource_kind));`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_ledger (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, resource_kind TEXT NOT NULL, operation TEXT NOT NULL, amount INTEGER NOT NULL, related_type TEXT NOT NULL, related_id TEXT NOT NULL, idempotency_key TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL);`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_generation_jobs (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, kind TEXT NOT NULL, resource_kind TEXT NOT NULL, status TEXT NOT NULL, prompt_snapshot TEXT, recipe_id TEXT, idempotency_key TEXT NOT NULL, request_hash TEXT NOT NULL, reconciliation_deadline INTEGER, error_code TEXT, created_at INTEGER NOT NULL, finished_at INTEGER, UNIQUE(owner_user_id, idempotency_key));`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_photo_assets (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, generation_job_id TEXT NOT NULL, kind TEXT NOT NULL, status TEXT NOT NULL, object_key TEXT, overlay_plan TEXT, expires_at INTEGER, created_at INTEGER NOT NULL, UNIQUE(generation_job_id, kind));`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_hd_unlocks (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, source_asset_id TEXT NOT NULL, hd_asset_id TEXT, credit_source TEXT NOT NULL, status TEXT NOT NULL, idempotency_key TEXT NOT NULL, created_at INTEGER NOT NULL, unlocked_at INTEGER);`);
      sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pub_hd_active ON pub_hd_unlocks(owner_user_id, source_asset_id) WHERE status IN ('reserved','unknown','unlocked');`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_orders (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, package_code TEXT NOT NULL, stars_amount INTEGER NOT NULL, entitlements_snapshot TEXT NOT NULL, invoice_payload TEXT NOT NULL UNIQUE, status TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL);`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_payments (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, order_id TEXT NOT NULL, telegram_payment_charge_id TEXT NOT NULL UNIQUE, currency TEXT NOT NULL, stars_amount INTEGER NOT NULL, status TEXT NOT NULL, created_at INTEGER NOT NULL);`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_referrals (id TEXT NOT NULL PRIMARY KEY, inviter_user_id TEXT NOT NULL, invited_user_id TEXT, status TEXT NOT NULL, created_at INTEGER NOT NULL, credited_at INTEGER);`);
      sql.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_pub_referral_credited_invited ON pub_referrals(invited_user_id) WHERE status='credited';`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_provider_attempts (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, generation_job_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT, attempt_no INTEGER NOT NULL, outcome TEXT NOT NULL, provider_request_id TEXT, error_code TEXT, created_at INTEGER NOT NULL, UNIQUE(generation_job_id, attempt_no));`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (13, 'v13_public_generator_slice1', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ tariffs: 'v19', freeGenerations: 2, freeAssistant: 10 }), migrationNow);
    }
  }
,
  {
    version: 14,
    apply(sql, migrationNow) {
      // Public contour slice 2: queue claim, rate limit, deletion, storage.
      const addCol = (table, col, def) => {
        const cols = sql.exec(`PRAGMA table_info(${table})`).toArray().map(r => r.name);
        if (!cols.includes(col)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def};`);
      };
      addCol('pub_generation_jobs', 'input_kind', "TEXT NOT NULL DEFAULT 'none'");
      addCol('pub_generation_jobs', 'claim_token', 'TEXT');
      addCol('pub_generation_jobs', 'claimed_at', 'INTEGER');
      addCol('pub_generation_jobs', 'queue_attempts', 'INTEGER NOT NULL DEFAULT 0');
      addCol('pub_photo_assets', 'storage_provider', "TEXT NOT NULL DEFAULT 'provider_url'");
      addCol('pub_photo_assets', 'signed_object_key', 'TEXT');
      addCol('pub_photo_assets', 'signature_status', 'TEXT');
      addCol('pub_users', 'deleted_at', 'INTEGER');
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_rate_events (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, bucket TEXT NOT NULL, created_at INTEGER NOT NULL);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_pub_rate ON pub_rate_events(owner_user_id, bucket, created_at);`);
      sql.exec(`CREATE INDEX IF NOT EXISTS idx_pub_jobs_queue ON pub_generation_jobs(status, created_at);`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (14, 'v14_public_generator_slice2', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ queue: 'polling_claim', assistant: true, rateLimit: true, deletion: true }), migrationNow);
    }
  },
  {
    version: 15,
    apply(sql, migrationNow) {
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_webhook_updates (update_id INTEGER NOT NULL PRIMARY KEY, created_at INTEGER NOT NULL);`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (15, 'v15_public_webhook_dedup', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ webhookDedup: true }), migrationNow);
    }
  },
  {
    version: 16,
    apply(sql, migrationNow) {
      const cols = sql.exec(`PRAGMA table_info(pub_webhook_updates)`).toArray().map(r => r.name);
      if (!cols.includes('status')) sql.exec(`ALTER TABLE pub_webhook_updates ADD COLUMN status TEXT NOT NULL DEFAULT 'completed';`);
      if (!cols.includes('completed_at')) sql.exec(`ALTER TABLE pub_webhook_updates ADD COLUMN completed_at INTEGER;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (16, 'v16_webhook_processing_state', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ webhookState: true }), migrationNow);
    }
  },
  {
    version: 17,
    apply(sql, migrationNow) {
      const cols = sql.exec(`PRAGMA table_info(pub_webhook_updates)`).toArray().map(r => r.name);
      if (!cols.includes('claimed_at')) sql.exec(`ALTER TABLE pub_webhook_updates ADD COLUMN claimed_at INTEGER;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (17, 'v17_webhook_claim_lease', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ webhookLeaseMs: 60000 }), migrationNow);
    }
  },
  {
    version: 18,
    apply(sql, migrationNow) {
      const cols = sql.exec(`PRAGMA table_info(pub_webhook_updates)`).toArray().map(r => r.name);
      if (!cols.includes('claim_token')) sql.exec(`ALTER TABLE pub_webhook_updates ADD COLUMN claim_token TEXT;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (18, 'v18_webhook_fencing', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ webhookFencing: true }), migrationNow);
    }
  },
  {
    version: 19,
    apply(sql, migrationNow) {
      // Global free FLUX neuron pool (UTC day) + per-job reservations.
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_free_pool (day TEXT NOT NULL PRIMARY KEY, neurons_reserved INTEGER NOT NULL DEFAULT 0 CHECK(neurons_reserved>=0));`);
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_free_pool_reservations (job_id TEXT NOT NULL PRIMARY KEY, day TEXT NOT NULL, neurons INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('reserved','consumed','released')), created_at INTEGER NOT NULL);`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (19, 'v19_free_pool_counter', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ freePoolNeuronsPerDay: 10000, neuronsPerGeneration: 31 }), migrationNow);
    }
  },
  {
    version: 20,
    apply(sql, migrationNow) {
      // Generation journal: prove the input photo reached the backend.
      // input_kind/prompt_snapshot/recipe_id already exist; add size+hash.
      const addCol = (col, def) => {
        const cols = sql.exec(`PRAGMA table_info(pub_generation_jobs)`).toArray().map(r => r.name);
        if (!cols.includes(col)) sql.exec(`ALTER TABLE pub_generation_jobs ADD COLUMN ${col} ${def};`);
      };
      addCol('input_bytes', 'INTEGER');
      addCol('input_hash', 'TEXT');
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (20, 'v20_generation_input_journal', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ inputBytes: true, inputHash: true }), migrationNow);
    }
  },
  {
    version: 21,
    apply(sql, migrationNow) {
      const cols = sql.exec(`PRAGMA table_info(pub_generation_jobs)`).toArray().map(r => r.name);
      if (!cols.includes('paid_level')) sql.exec(`ALTER TABLE pub_generation_jobs ADD COLUMN paid_level TEXT;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (21, 'v21_pruna_paid_levels', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ paidLevels: ['quality', 'max'], model: 'prunaai/p-image-2' }), migrationNow);
    }
  },
  {
    version: 22,
    apply(sql, migrationNow) {
      // Star-credit pricing: quality 7, max 13, package 100 = 100 credits.
      // Existing photo_credits were bought as whole clean photos
      // (10 Stars each, or 12 per 100). Convert each at 13 credits so an
      // old credit still buys any paid level, exactly as it bought one
      // clean HD photo before; nobody's balance is devalued. Reserved
      // converts too, and in-flight paid jobs record the converted
      // reserve so refund/consume settle the exact sum.
      const cols = sql.exec(`PRAGMA table_info(pub_generation_jobs)`).toArray().map(r => r.name);
      if (!cols.includes('credit_amount')) sql.exec(`ALTER TABLE pub_generation_jobs ADD COLUMN credit_amount INTEGER;`);
      sql.exec(`UPDATE pub_balances SET available=available*13, reserved=reserved*13, updated_at=? WHERE resource_kind='photo_credits'`, migrationNow);
      sql.exec(`UPDATE pub_generation_jobs SET credit_amount=13 WHERE resource_kind='paid' AND credit_amount IS NULL AND status IN ('queued','running','unknown')`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (22, 'v22_star_credit_pricing', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ qualityCredits: 7, maxCredits: 13, package100Credits: 100, legacyPhotoCreditValue: 13 }), migrationNow);
    }
  },
  {
    version: 23,
    apply(sql, migrationNow) {
      // Two-photo generations (couple look): journal the second input
      // the same way as the first, plus the input count.
      const addCol = (col, def) => {
        const cols = sql.exec(`PRAGMA table_info(pub_generation_jobs)`).toArray().map(r => r.name);
        if (!cols.includes(col)) sql.exec(`ALTER TABLE pub_generation_jobs ADD COLUMN ${col} ${def};`);
      };
      addCol('input_count', 'INTEGER');
      addCol('second_input_bytes', 'INTEGER');
      addCol('second_input_hash', 'TEXT');
      sql.exec(`UPDATE pub_generation_jobs SET input_count=CASE WHEN input_kind='photo' THEN 1 ELSE 0 END WHERE input_count IS NULL`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (23, 'v23_two_photo_inputs', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ inputCount: true, secondInputBytes: true, secondInputHash: true }), migrationNow);
    }
  },
  {
    version: 24,
    apply(sql, migrationNow) {
      // Pair consent journal: two-photo jobs record that the user
      // confirmed both people are adults and both photos may be used.
      const cols = sql.exec(`PRAGMA table_info(pub_generation_jobs)`).toArray().map(r => r.name);
      if (!cols.includes('pair_consent_confirmed')) sql.exec(`ALTER TABLE pub_generation_jobs ADD COLUMN pair_consent_confirmed INTEGER;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (24, 'v24_pair_consent_journal', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ pairConsentConfirmed: true }), migrationNow);
    }
  },
  {
    version: 25,
    apply(sql, migrationNow) {
      // Assistant provider journal: which provider in the Groq ->
      // OpenRouter -> Gemini chain answered, for pool diagnostics.
      sql.exec(`CREATE TABLE IF NOT EXISTS pub_assistant_log (id TEXT NOT NULL PRIMARY KEY, owner_user_id TEXT NOT NULL, source TEXT, event_id TEXT, provider TEXT, model TEXT, outcome TEXT NOT NULL, error_code TEXT, created_at INTEGER NOT NULL);`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (25, 'v25_assistant_provider_journal', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ chain: ['groq', 'openrouter', 'gemini'] }), migrationNow);
    }
  },
  {
    version: 26,
    apply(sql, migrationNow) {
      // 18+ confirmation at first entry (Olegs, 2026-12-23): generation
      // is blocked server-side until the user confirms they are adult.
      const cols = sql.exec(`PRAGMA table_info(pub_users)`).toArray().map(r => r.name);
      if (!cols.includes('age_confirmed_at')) sql.exec(`ALTER TABLE pub_users ADD COLUMN age_confirmed_at INTEGER;`);
      sql.exec(`INSERT INTO migration_audit (migrationVersion, event, detail, createdAt) VALUES (26, 'v26_age_confirmation', ?, ?) ON CONFLICT(migrationVersion, event) DO NOTHING`, JSON.stringify({ ageConfirmedAt: true }), migrationNow);
    }
  }
];
