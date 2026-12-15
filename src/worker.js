import { createTask, claimExecution, commitResult, getStatus } from "../coordinator/client.js";
import { ThreeDrotsCoordinator } from "./ThreeDrotsCoordinator.js";

export { ThreeDrotsCoordinator };

const WEBHOOK_PATH = "/webhook";
const WORKER_ID = "telegram-worker-v1";
const MAX_MESSAGE_LENGTH = 3800;
const START_MESSAGE = "Three Drots на связи! 🥔\n\nПока я умею принимать сообщения и сохранять ответы.";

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
  const userText = isStart ? "/start" : extractUserText(rawText);
  if (!userText) {
    await sendTelegram(env, chatId, "Напиши сообщение после команды /gpt или просто отправь текст.");
    return;
  }

  const scope = `telegram:${chatId}`;
  const operation = isStart ? "telegram_start" : "telegram_message";
  const key = String(updateId);
  const taskId = `telegram_${updateId}`;
  const requestHash = await sha256(JSON.stringify({ chatId, updateId, operation, text: userText }));

  try {
    const task = await createTask(env, { taskId, workerId: WORKER_ID, scope, operation, key, requestHash });
    const claim = await claimExecution(env, { scope, operation, key, workerId: WORKER_ID, leaseToken: task.leaseToken });

    // Placeholder reply until a real model is connected; /start is a fixed system reply.
    const reply = isStart ? START_MESSAGE : `[AI Router] Ответ на: ${userText}`;

    await commitResult(env, {
      scope, operation, key, requestHash,
      responseData: { chatId, updateId, text: reply },
      taskId: task.taskId, leaseToken: task.leaseToken, attempt: task.attempt, claimToken: claim.claimToken,
      workerId: WORKER_ID,
      historyRecord: { chatId, model: isStart ? "system" : "placeholder", role: "assistant", content: reply },
    });
    
    await sendTelegram(env, chatId, reply);
  } catch (error) {
    if (error?.code === "INVALID_STATE_COMPLETED") {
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

    if (error?.code === "ALREADY_CLAIMED") {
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
      throw error;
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
    
    const message = update.message || update.edited_message;
    if (!message?.chat?.id && message?.chat?.id !== 0) return json({ ok: true, ignored: true });
    if (typeof message.text !== "string") return json({ ok: true, ignored: true });

    try {
      await processMessage(message, update.update_id, env);
      return json({ ok: true });
    } catch (error) {
      console.error("WEBHOOK_FAILED", { updateId: update.update_id, code: error?.code || "UNKNOWN" });
      return json({ ok: false, error: "PROCESSING_FAILED" }, 500);
    }
  },
};
