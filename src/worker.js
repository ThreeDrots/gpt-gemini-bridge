import {
  acceptTask,
  claimExecution,
  recoverClaim,
  heartbeat,
  startExecution,
  commitResult,
  claimDelivery,
  recordDeliveryChunk,
  markDelivered,
  markDeliveryFailed,
  getJournalContext,
  reserveModelQuota,
  recordModelProviderOutcome,
} from "../coordinator/client.js";
import { ThreeDrotsCoordinator } from "./ThreeDrotsCoordinator.js";
import { executeTask, runPreparedExecution, DEFAULT_HEARTBEAT_INTERVAL_MS } from "./executor.js";
import { boundText, summarizeJournalEntry } from "./journal.js";
import { defaultWorkerIds, parseRouting } from "./workers.js";
import { sendTelegramMessage } from "./telegram.js";
import { handlePublicWebhook, handlePublicApi } from "./public/routes.js";
import { appHtml, legalHtml } from "./public/app.js";
import { setupHtml, handlePublicSetup } from "./public/setup.js";

export { ThreeDrotsCoordinator };

const WEBHOOK_PATH = "/webhook";
const WORKER_ID = "telegram-worker-v1";
const MAX_MESSAGE_LENGTH = 3800;
const PAYLOAD_VERSION = 2;
const CONTRACT_VERSION = 1;

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}

function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  if (a.length !== b.length) return false;
  let result = 0;
  for (let i = 0; i < a.length; i++) result |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return result === 0;
}

async function sha256(value) {
  const bytes = new TextEncoder().encode(value);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest)).map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function canonicalJson(value) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(",")}}`;
}

// One outbox delivery attempt. Once result_ready is committed, delivery
// failures do not fail the webhook: the outbox/alarm owns retry with
// backoff, and Telegram webhook retries would only add duplicate pressure.
// A lost claim/mark response leaves a 'sending' lease; expiry retries from
// the last persisted chunk checkpoint. Only the in-flight chunk may duplicate.
async function deliverOnce(env, { scope, operation, key }) {
  let claim;
  try {
    claim = await claimDelivery(env, { scope, operation, key, workerId: WORKER_ID });
  } catch (error) {
    console.error("DELIVERY_CLAIM_FAILED", { code: error?.code || "UNKNOWN" });
    return { status: "pending", claimed: false };
  }
  if (!claim.claimed) return claim;
  const identity = {
    scope, operation, key, deliveryId: claim.deliveryId, workerId: WORKER_ID,
    claimToken: claim.claimToken, deliveryEpoch: claim.deliveryEpoch,
  };
  try {
    const sent = await sendTelegramMessage(env, claim.chatId, claim.text, {
      startChunkIndex: claim.nextChunkIndex ?? 0,
      expectedChunkCount: claim.chunkCount ?? null,
      previousMessageId: claim.telegramMessageId ?? null,
      onChunkSent: ({ nextChunkIndex, chunkCount, messageId }) => recordDeliveryChunk(env, {
        ...identity, nextChunkIndex, chunkCount, telegramMessageId: messageId,
      }),
    });
    try {
      return await markDelivered(env, { ...identity, telegramMessageId: sent.messageId });
    } catch (error) {
      console.error("DELIVERY_MARK_DELIVERED_FAILED", { code: error?.code || "UNKNOWN" });
      return { status: "delivery_unknown", claimed: true };
    }
  } catch (error) {
    try {
      return await markDeliveryFailed(env, {
        ...identity,
        outcome: error?.outcome || "unknown",
        errorCode: /^[A-Z0-9_]{1,80}$/.test(error?.errorCode || "") ? error.errorCode : "TELEGRAM_SEND_UNKNOWN",
        retryAfterMs: error?.retryAfterMs ?? null,
      });
    } catch (markError) {
      console.error("DELIVERY_MARK_FAILED_FAILED", { code: markError?.code || "UNKNOWN" });
      return { status: "delivery_unknown", claimed: true };
    }
  }
}

function parseAllowlist(env) {
  const raw = env.TELEGRAM_ALLOWED_USER_IDS;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const ids = new Set(
    raw.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean),
  );
  return ids.size ? ids : null;
}

async function processMessage(message, updateId, env) {
  const chatId = String(message.chat.id);
  const rawText = message.text.trim();
  if (!rawText) return;

  const isStart = /^\/start(?:@\w+)?(?:\s|$)/i.test(rawText);
  const routing = isStart
    ? { taskText: "/start", participantIds: [], visibility: "open", explicit: true, routingError: null }
    : parseRouting(rawText);
  // Routing error (unknown participant/command): committed as an explicit
  // error reply with no provider calls; modelRoute marks it so alarm
  // recovery reproduces the same error instead of running workers.
  const normalizedText = (routing.routingError || routing.taskText).slice(0, MAX_MESSAGE_LENGTH);
  const operation = isStart ? "telegram_start" : "telegram_message";
  // Default selection = all configured cheap workers at accept time. The
  // resolved list is stored in the payload, so alarm recovery runs exactly
  // the same participants instead of re-deciding after a config change.
  const participants = isStart || routing.routingError ? [] : (routing.participantIds === null
    ? defaultWorkerIds(env)
    : routing.participantIds);
  const visibility = routing.visibility;
  const modelRoute = isStart ? "system"
    : routing.routingError ? "routing_error"
    : (participants.length ? participants.join(",") : "none");
  const scope = `telegram:${chatId}`;
  const key = String(updateId);
  const taskId = `telegram_${updateId}`;
  const payload = {
    chatId,
    updateId,
    operation,
    normalizedText,
    modelRoute,
    participants,
    visibility,
    payloadVersion: PAYLOAD_VERSION,
    contractVersion: CONTRACT_VERSION,
  };
  const requestHash = await sha256(canonicalJson(payload));

  try {
    const task = await acceptTask(env, {
      botScope: "telegram",
      taskId,
      workerId: WORKER_ID,
      scope,
      operation,
      key,
      requestHash,
      ...payload,
    });
    if (["result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(task.status)) {
      await deliverOnce(env, { scope, operation, key });
      return;
    }
    const claimRequestId = await sha256(`${task.taskId}:${task.attempt}:claim-v1`);

    const { reply } = await runPreparedExecution({
      payload,
      prepare: async () => {
        let claim;
        if (task.status === "claimed") {
          if (task.executionStartedAt) {
            const error = new Error("Execution already started");
            error.code = "EXECUTION_ALREADY_STARTED";
            throw error;
          }
          claim = await recoverClaim(env, {
            scope,
            operation,
            key,
            taskId: task.taskId,
            workerId: WORKER_ID,
            leaseToken: task.leaseToken,
            attempt: task.attempt,
            claimRequestId,
            expectedClaimEpoch: task.claimEpoch,
          });
        } else {
          try {
            claim = await claimExecution(env, {
              scope,
              operation,
              key,
              workerId: WORKER_ID,
              leaseToken: task.leaseToken,
              claimRequestId,
            });
          } catch (error) {
            if (error?.code !== "ALREADY_CLAIMED") throw error;
            claim = await recoverClaim(env, {
              scope,
              operation,
              key,
              taskId: task.taskId,
              workerId: WORKER_ID,
              leaseToken: task.leaseToken,
              attempt: task.attempt,
              claimRequestId,
              expectedClaimEpoch: 1,
            });
          }
        }
        const started = await startExecution(env, {
          scope,
          operation,
          key,
          taskId: task.taskId,
          workerId: WORKER_ID,
          leaseToken: task.leaseToken,
          claimToken: claim.claimToken,
          claimEpoch: claim.claimEpoch,
          attempt: task.attempt,
        });
        if (started.alreadyStarted) {
          const error = new Error("Execution already started");
          error.code = "EXECUTION_ALREADY_STARTED";
          throw error;
        }
        return claim;
      },
      execute: async (taskPayload, prepared, signal) => {
        let journalContextText = "";
        // Closed tasks are fully isolated: no journal read, no journal write.
        if (taskPayload.operation !== "telegram_start" && taskPayload.normalizedText &&
            taskPayload.visibility !== "closed" && taskPayload.modelRoute !== "routing_error") {
          try {
            const journal = await getJournalContext(env, { chatId });
            journalContextText = journal.contextText || "";
          } catch (error) {
            // Journal is context, not the task itself: degrade to no journal
            // rather than strand a started execution.
            console.error("JOURNAL_CONTEXT_FAILED", { code: error?.code || "UNKNOWN" });
          }
        }
        return executeTask(taskPayload, {
          env, journalContextText,
          deadlineAt: prepared?.executionDeadline ?? task.executionDeadline ?? null,
          reserveQuota: ({ provider, limit }) => reserveModelQuota(env, { provider, limit }),
          recordProviderOutcome: (outcome) => recordModelProviderOutcome(env, outcome),
          signal,
        });
      },
      heartbeat: async (claim) => heartbeat(env, {
        scope,
        operation,
        key,
        taskId: task.taskId,
        workerId: WORKER_ID,
        leaseToken: task.leaseToken,
        claimToken: claim.claimToken,
        claimEpoch: claim.claimEpoch,
        attempt: task.attempt,
      }),
      heartbeatIntervalMs: Number(env.EXECUTION_HEARTBEAT_INTERVAL_MS) || DEFAULT_HEARTBEAT_INTERVAL_MS,
      finalize: async (claim, replyText) => commitResult(env, {
        scope,
        operation,
        key,
        requestHash,
        responseData: { chatId, updateId, text: replyText },
        taskId: task.taskId,
        leaseToken: task.leaseToken,
        attempt: task.attempt,
        claimToken: claim.claimToken,
        claimEpoch: claim.claimEpoch,
        workerId: WORKER_ID,
        historyRecord: visibility === "closed" ? null : { chatId, model: modelRoute, role: "assistant", content: boundText(replyText, 4000) },
        journalRecord: isStart || !normalizedText || visibility === "closed" || modelRoute === "routing_error" ? null : {
          chatId,
          participants,
          summary: summarizeJournalEntry({ taskText: normalizedText, reply: replyText, participants }),
          visibility: "open",
        },
        botScope: "telegram",
        updateId,
      }),
    });

    await deliverOnce(env, { scope, operation, key });
  } catch (error) {
    if (error?.code === "INVALID_STATE_COMPLETED") {
      // Legacy slice-1 completed rows have no outbox/delivery marker.
      // Blindly re-sending could duplicate a delivered reply, so a repeat
      // webhook is acknowledged without another Telegram send.
      return;
    }
    console.error("MESSAGE_PROCESSING_FAILED", { updateId, code: error?.code || "UNKNOWN_ERROR" });
    throw error;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === "/setup-webhook") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      if (!env.TELEGRAM_WEBHOOK_SECRET || !constantTimeEqual(request.headers.get("X-Setup-Secret"), env.TELEGRAM_WEBHOOK_SECRET)) {
        return json({ ok: false, error: "UNAUTHORIZED" }, 403);
      }
      if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: "BOT_TOKEN_MISSING" }, 500);
      const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/setWebhook`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          url: `${url.origin}${WEBHOOK_PATH}`,
          secret_token: env.TELEGRAM_WEBHOOK_SECRET,
          allowed_updates: ["message"],
        }),
      });
      const data = await response.json().catch(() => null);
      return json({ ok: Boolean(data?.ok), telegram: data }, response.ok ? 200 : 502);
    }
    if (url.pathname === "/public/setup") {
      if (request.method === "GET") return new Response(setupHtml(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      const result = await handlePublicSetup(request, env, url);
      return json(result.body, result.status);
    }
    if (url.pathname === "/public/webhook") {
      if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });
      return handlePublicWebhook(request, env);
    }
    if (url.pathname === "/public/app" || url.pathname === "/public/app/") {
      return new Response(appHtml(), { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
    }
    if (url.pathname === "/public/terms" || url.pathname === "/public/privacy") {
      return new Response(legalHtml(url.pathname.endsWith("terms") ? "terms" : "privacy"), { headers: { "Content-Type": "text/html; charset=utf-8" } });
    }
    if (url.pathname.startsWith("/public/api/")) return handlePublicApi(request, env, url, ctx);
    if (url.pathname !== WEBHOOK_PATH) return new Response("Not Found", { status: 404 });
    if (request.method !== "POST") return new Response("Method Not Allowed", { status: 405 });

    if (!env.TELEGRAM_WEBHOOK_SECRET) return json({ ok: false, error: "WEBHOOK_SECRET_MISSING" }, 500);
    const receivedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
    if (!constantTimeEqual(receivedSecret, env.TELEGRAM_WEBHOOK_SECRET)) return json({ ok: false, error: "UNAUTHORIZED" }, 403);
    if (!env.TELEGRAM_BOT_TOKEN) return json({ ok: false, error: "BOT_TOKEN_MISSING" }, 500);

    let update;
    try { update = await request.json(); } catch { return json({ ok: false, error: "INVALID_JSON" }, 400); }

    if (!Number.isInteger(update?.update_id) || update.update_id <= 0) return json({ ok: true, ignored: true });
    if (update.edited_message) return json({ ok: true, ignored: true });

    const message = update.message;
    if (!message?.chat?.id && message?.chat?.id !== 0) return json({ ok: true, ignored: true });
    if (typeof message.text !== "string") return json({ ok: true, ignored: true });

    const allowlist = parseAllowlist(env);
    if (!allowlist) return json({ ok: false, error: "ALLOWLIST_MISSING" }, 500);
    const fromId = message.from?.id;
    if (!Number.isInteger(fromId) || !allowlist.has(String(fromId))) {
      return json({ ok: true, ignored: true });
    }

    try {
      await processMessage(message, update.update_id, env);
      return json({ ok: true });
    } catch (error) {
      console.error("WEBHOOK_FAILED", { updateId: update.update_id, code: error?.code || "UNKNOWN" });
      return json({ ok: false, error: "PROCESSING_FAILED" }, 500);
    }
  },
};
