// Shared Telegram sendMessage classification for Worker and Alarm delivery.
//
// Outcome semantics matter for at-least-once delivery:
// - A Telegram API error response proves this attempt was not accepted:
//   outcome "definite_failure" (or "permanent_failure" for 400/401/403/404).
// - Network failure, timeout, invalid JSON, or a 5xx without a parseable
//   Telegram error proves nothing: Telegram may have accepted the message.
//   Outcome is "unknown" and a later retry may duplicate the message.
// Telegram offers no client idempotency key for sendMessage, so exactly-once
// delivery is impossible across the send/mark-delivered crash window.

export class TelegramSendError extends Error {
  constructor(message, { outcome = "unknown", errorCode = "TELEGRAM_SEND_UNKNOWN", retryAfterMs = null, status = 0 } = {}) {
    super(message);
    this.name = "TelegramSendError";
    this.outcome = outcome;
    this.errorCode = errorCode;
    this.retryAfterMs = retryAfterMs;
    this.status = status;
  }
}

const PERMANENT_STATUSES = new Set([400, 401, 403, 404]);
export const TELEGRAM_MESSAGE_MAX_CHARS = 4096;

// Split a long committed reply into Telegram-sized chunks, preferring
// paragraph/line/word boundaries. Outbox progress checkpoints the next
// unsent chunk after each successful Telegram response.
export function splitTelegramText(text, limit = TELEGRAM_MESSAGE_MAX_CHARS) {
  const value = typeof text === "string" ? text : "";
  const cap = Number.isInteger(limit) && limit > 0 ? limit : TELEGRAM_MESSAGE_MAX_CHARS;
  if (!value) return [];
  if (value.length <= cap) return [value];
  const chunks = [];
  let rest = value;
  while (rest.length > cap) {
    const window = rest.slice(0, cap + 1);
    let cut = window.lastIndexOf("\n\n");
    if (cut < cap * 0.5) cut = window.lastIndexOf("\n");
    if (cut < cap * 0.5) cut = window.lastIndexOf(" ");
    if (cut <= 0) cut = cap;
    const chunk = rest.slice(0, cut).trimEnd();
    if (chunk) chunks.push(chunk);
    rest = rest.slice(cut).trimStart();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

async function sendTelegramChunk(env, chatId, messageText, { fetchImpl = globalThis.fetch, timeoutMs = 15000 } = {}) {
  if (!env?.TELEGRAM_BOT_TOKEN) {
    throw new TelegramSendError("TELEGRAM_BOT_TOKEN is missing", {
      outcome: "definite_failure",
      errorCode: "TELEGRAM_BOT_TOKEN_MISSING",
    });
  }
  let response;
  try {
    response = await fetchImpl(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: messageText, disable_web_page_preview: true }),
      signal: typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(timeoutMs)
        : undefined,
    });
  } catch {
    throw new TelegramSendError("Telegram send outcome unknown", {
      outcome: "unknown",
      errorCode: "TELEGRAM_NETWORK_UNKNOWN",
    });
  }

  let result;
  try {
    result = await response.json();
  } catch {
    throw new TelegramSendError("Telegram returned invalid JSON", {
      outcome: "unknown",
      errorCode: "TELEGRAM_INVALID_JSON_UNKNOWN",
      status: response.status || 0,
    });
  }

  if (response.ok && result?.ok === true) {
    const messageId = result?.result?.message_id;
    return { messageId: Number.isInteger(messageId) ? messageId : null };
  }

  const status = Number.isInteger(result?.error_code) ? result.error_code : (response.status || 0);
  const retryAfterSeconds = result?.parameters?.retry_after;
  const retryAfterMs = Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
    ? Math.ceil(retryAfterSeconds * 1000)
    : null;

  if (result?.ok === false && status >= 400 && status < 500) {
    throw new TelegramSendError("Telegram rejected sendMessage", {
      outcome: PERMANENT_STATUSES.has(status) ? "permanent_failure" : "definite_failure",
      errorCode: `TELEGRAM_HTTP_${status}`,
      retryAfterMs,
      status,
    });
  }

  // 5xx or malformed envelope: acceptance cannot be ruled out.
  throw new TelegramSendError("Telegram send outcome unknown", {
    outcome: "unknown",
    errorCode: status ? `TELEGRAM_HTTP_${status}_UNKNOWN` : "TELEGRAM_SEND_UNKNOWN",
    retryAfterMs,
    status,
  });
}

export async function sendTelegramMessage(env, chatId, messageText, options = {}) {
  const chunks = splitTelegramText(messageText);
  if (!chunks.length) {
    throw new TelegramSendError("Telegram message text is empty", {
      outcome: "definite_failure", errorCode: "TELEGRAM_TEXT_EMPTY",
    });
  }
  const startChunkIndex = options.startChunkIndex ?? 0;
  const expectedChunkCount = options.expectedChunkCount ?? null;
  const previousMessageId = options.previousMessageId ?? null;
  if (!Number.isInteger(startChunkIndex) || startChunkIndex < 0 || startChunkIndex > chunks.length ||
      (expectedChunkCount !== null && expectedChunkCount !== chunks.length)) {
    throw new TelegramSendError("Telegram delivery chunk plan is inconsistent", {
      outcome: "permanent_failure", errorCode: "TELEGRAM_CHUNK_PLAN_CHANGED",
    });
  }
  const messageIds = [];
  for (let index = startChunkIndex; index < chunks.length; index++) {
    const sent = await sendTelegramChunk(env, chatId, chunks[index], options);
    messageIds.push(sent.messageId);
    if (typeof options.onChunkSent === "function") {
      await options.onChunkSent({
        nextChunkIndex: index + 1,
        chunkCount: chunks.length,
        messageId: sent.messageId,
      });
    }
  }
  const messageId = messageIds.length ? messageIds[messageIds.length - 1] : previousMessageId;
  if (messageId === null && startChunkIndex === chunks.length) {
    throw new TelegramSendError("Telegram delivery progress has no final message id", {
      outcome: "permanent_failure", errorCode: "TELEGRAM_CHUNK_PROGRESS_INVALID",
    });
  }
  return {
    messageId,
    messageIds,
    chunkCount: chunks.length,
    nextChunkIndex: chunks.length,
  };
}
