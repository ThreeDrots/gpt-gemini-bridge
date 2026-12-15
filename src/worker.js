import {
  acceptTask,
  claimExecution,
  recoverClaim,
  heartbeat,
  startExecution,
  commitResult,
  getStatus,
} from "../coordinator/client.js";
import { ThreeDrotsCoordinator } from "./ThreeDrotsCoordinator.js";
import { runPreparedExecution, DEFAULT_HEARTBEAT_INTERVAL_MS } from "./executor.js";

export { ThreeDrotsCoordinator };

const WEBHOOK_PATH = "/webhook";
const WORKER_ID = "telegram-worker-v1";
const MAX_MESSAGE_LENGTH = 3800;
const PAYLOAD_VERSION = 1;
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

async function sendTelegram(env, chatId, messageText) {
  if (!env.TELEGRAM_BOT_TOKEN) throw new Error("TELEGRAM_BOT_TOKEN is missing");
  const response = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text: messageText, disable_web_page_preview: true }),
  });
  let result;
  try {
    result = await response.json();
  } catch {
    throw new Error("Telegram returned invalid JSON");
  }
  if (!response.ok || result?.ok !== true) throw new Error("Telegram sendMessage failed");
}

function parseAllowlist(env) {
  const raw = env.TELEGRAM_ALLOWED_USER_IDS;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const ids = new Set(
    raw.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean),
  );
  return ids.size ? ids : null;
}

function extractUserText(rawText) {
  let text = rawText.trim();
  text = text.replace(/^\/gpt(?:@\w+)?(?:\s+|$)/i, "");
  return text.trim().slice(0, MAX_MESSAGE_LENGTH);
}

async function processMessage(message, updateId, env) {
  const chatId = String(message.chat.id);
  const rawText = message.text.trim();
  if (!rawText) return;

  const isStart = /^\/start(?:@\w+)?(?:\s|$)/i.test(rawText);
  const normalizedText = isStart ? "/start" : extractUserText(rawText);
  const operation = isStart ? "telegram_start" : "telegram_message";
  const modelRoute = isStart ? "system" : "placeholder";
  const scope = `telegram:${chatId}`;
  const key = String(updateId);
  const taskId = `telegram_${updateId}`;
  const payload = {
    chatId,
    updateId,
    operation,
    normalizedText,
    modelRoute,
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
        historyRecord: { chatId, model: modelRoute, role: "assistant", content: replyText },
        botScope: "telegram",
        updateId,
      }),
    });

    await sendTelegram(env, chatId, reply);
  } catch (error) {
    if (error?.code === "INVALID_STATE_COMPLETED" || error?.code === "ALREADY_CLAIMED") {
      try {
        const status = await getStatus(env, { scope, operation, key });
        if (status?.status === "completed" && status?.responseData?.text) {
          await sendTelegram(env, chatId, status.responseData.text);
          return;
        }
      } catch (statusErr) {
        console.error("STATUS_RECOVERY_FAILED", { updateId, code: statusErr?.code });
        throw statusErr;
      }
    }
    console.error("MESSAGE_PROCESSING_FAILED", { updateId, code: error?.code || "UNKNOWN_ERROR" });
    throw error;
  }
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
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
