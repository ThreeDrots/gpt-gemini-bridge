// Chat adapter for cheap workers.
//
// Most workers use the OpenAI-compatible format: Qwen (Alibaba Model Studio
// compatible mode), GPT-6 Luna (OpenAI), Gemini (Google
// OpenAI-compatible endpoint) and optionally Muse Spark (Meta Model API).
// Haiku uses Anthropic's native Messages API instead: Anthropic's
// OpenAI-compatible layer is documented as primarily for testing/comparison,
// not a long-term production solution. The format branch is explicit per
// worker definition (apiFormat), everything else stays configuration.
//
// Paid-call safety: this adapter never retries. A network error, timeout,
// invalid JSON or 5xx is outcome "unknown" — the provider may have processed
// and billed the call — so an automatic retry could duplicate a paid call.
// The task result records the failure and a human decides whether to rerun.
// Definite 4xx rejections (auth, bad model, rate limit) are classified too.

import { boundText, summarizeJournalEntry } from "./journal.js";
import {
  UNAVAILABLE_PARTICIPANTS,
  WORKER_IDS,
  WorkerConfigError,
  participantDisplayName,
  resolveWorkers,
} from "./workers.js";

export const MODEL_TIMEOUT_DEFAULT_MS = 60000;
export const MODEL_TIMEOUT_MAX_MS = 180000;
export const MODEL_MAX_TOKENS_DEFAULT = 1200;
export const MODEL_MAX_TOKENS_CAP = 4000;
// Haiku 5.5 adaptive thinking is on by default and thinking tokens count
// toward max_tokens. Keep a 4000-token Anthropic budget: roughly the normal
// 1200-token visible answer plus headroom for thinking, instead of letting
// a small global limit stop after thinking and before any text.
export const ANTHROPIC_MAX_TOKENS_MIN = 4000;
export const REPLY_MAX_CHARS_DEFAULT = 24000;
export const REPLY_MAX_CHARS_CAP = 32768;
const PREVIOUS_OUTPUT_MAX_CHARS = 3000;

export class ModelProviderError extends Error {
  constructor(message, {
    code = "MODEL_PROVIDER_UNKNOWN",
    category = "provider",
    outcome = "unknown",
    retryable = false,
    status = 0,
    retryAfterMs = null,
    workerId = null,
  } = {}) {
    super(message);
    this.name = "ModelProviderError";
    this.code = code;
    this.category = category;
    this.outcome = outcome;
    this.retryable = retryable;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.workerId = workerId;
  }
}

export function resolveModelTimeoutMs(env = {}) {
  const raw = Number(env.MODEL_TIMEOUT_MS);
  if (!Number.isFinite(raw) || raw <= 0) return MODEL_TIMEOUT_DEFAULT_MS;
  return Math.min(Math.floor(raw), MODEL_TIMEOUT_MAX_MS);
}

export function resolveModelMaxTokens(env = {}) {
  const raw = Number(env.MODEL_MAX_TOKENS);
  if (!Number.isFinite(raw) || raw <= 0) return MODEL_MAX_TOKENS_DEFAULT;
  return Math.min(Math.floor(raw), MODEL_MAX_TOKENS_CAP);
}

export const GEMINI_DAILY_LIMIT_DEFAULT = 20;
// Hard maximum set by Кэп: config may lower the limit (e.g. 1 for a live
// exhaustion test) but never raise it above 20.
export const GEMINI_DAILY_LIMIT_MAX = 20;
export function resolveGeminiDailyLimit(env = {}) {
  if (env.GEMINI_DAILY_LIMIT === undefined || env.GEMINI_DAILY_LIMIT === "") return GEMINI_DAILY_LIMIT_DEFAULT;
  const raw = Number(env.GEMINI_DAILY_LIMIT);
  if (!Number.isFinite(raw) || raw < 0) return GEMINI_DAILY_LIMIT_DEFAULT;
  return Math.min(Math.floor(raw), GEMINI_DAILY_LIMIT_MAX);
}

// Time budget inside the immutable execution deadline: reserve this much
// for commitResult so already-paid answers are saved, not lost to expiry.
export const EXECUTION_COMMIT_RESERVE_MS = 15000;

export function resolveReplyMaxChars(env = {}) {
  const raw = Number(env.MODEL_MAX_REPLY_CHARS);
  if (!Number.isFinite(raw) || raw <= 0) return REPLY_MAX_CHARS_DEFAULT;
  return Math.min(Math.floor(raw), REPLY_MAX_CHARS_CAP);
}

function extractContent(data, worker) {
  if (worker?.apiFormat === "anthropic") {
    // Native Messages API: content is an array of typed blocks.
    if (!Array.isArray(data?.content)) return null;
    const parts = data.content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text)
      .filter(Boolean);
    return parts.length ? parts.join("\n") : null;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = content
      .map((part) => (typeof part?.text === "string" ? part.text : ""))
      .filter(Boolean);
    if (parts.length) return parts.join("\n");
  }
  return null;
}

function retryAfterMsFrom(response, data) {
  const header = response?.headers?.get?.("retry-after");
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds > 0) return Math.ceil(seconds * 1000);
  const bodySeconds = Number(data?.error?.retry_after ?? data?.retry_after);
  if (Number.isFinite(bodySeconds) && bodySeconds > 0) return Math.ceil(bodySeconds * 1000);
  return null;
}

function safeProviderErrorField(value) {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const normalized = String(value).replace(/[^a-zA-Z0-9_.:-]/g, "").slice(0, 80);
  return normalized || null;
}
function logProviderHttpError(worker, status, data, retryAfterMs) {
  console.warn("model_provider_http_error", {
    workerId: worker.id, status,
    providerErrorCode: safeProviderErrorField(data?.error?.code),
    providerErrorType: safeProviderErrorField(data?.error?.type),
    retryAfterMs,
  });
}
export async function callChatModel(worker, messages, {
  env = {},
  fetchImpl = globalThis.fetch,
  timeoutMs = resolveModelTimeoutMs(env),
  maxTokens = resolveModelMaxTokens(env),
  signal = null,
} = {}) {
  if (!worker?.apiKey || !worker?.baseUrl || !worker?.model || worker.configError) {
    throw new ModelProviderError("Worker is not configured", {
      code: "MODEL_NOT_CONFIGURED", category: "config", outcome: "definite_failure",
      workerId: worker?.id || null,
    });
  }
  const anthropic = worker.apiFormat === "anthropic";
  const workerMaxTokens = anthropic
    ? Math.max(maxTokens, ANTHROPIC_MAX_TOKENS_MIN)
    : maxTokens;
  // Gemini 3.8 Flash ignores sampling parameters today and Google says
  // future generations will reject them with HTTP 400. Claude Haiku 5.5
  // rejects non-default temperature/top_p/top_k with HTTP 400 now. Omit
  // temperature for both; other workers keep the low-variance setting.
  const sampling = worker.id === "gemini" || anthropic ? {} : { temperature: 0.2 };
  const request = anthropic
    ? {
        url: `${worker.baseUrl}/messages`,
        headers: {
          "Content-Type": "application/json",
          "x-api-key": worker.apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: {
          model: worker.model,
          max_tokens: workerMaxTokens,
          system: messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n"),
          messages: messages.filter((m) => m.role !== "system"),
        },
      }
    : {
        url: `${worker.baseUrl}/chat/completions`,
        headers: {
          "Content-Type": "application/json",
          "Authorization": `Bearer ${worker.apiKey}`,
        },
        body: {
          model: worker.model,
          messages,
          ...sampling,
          max_tokens: maxTokens,
        },
      };
  let response;
  try {
    response = await fetchImpl(request.url, {
      method: "POST",
      headers: request.headers,
      body: JSON.stringify(request.body),
      signal: (() => {
        const timeoutSignal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(timeoutMs)
          : null;
        if (signal && timeoutSignal && typeof AbortSignal.any === "function") {
          return AbortSignal.any([signal, timeoutSignal]);
        }
        return signal || timeoutSignal || undefined;
      })(),
    });
  } catch (error) {
    if (signal?.aborted) {
      throw new ModelProviderError("Execution aborted after heartbeat failure", {
        code: "EXECUTION_ABORTED", category: "execution", outcome: "definite_failure",
        retryable: false, workerId: worker.id,
      });
    }
    const timedOut = error?.name === "TimeoutError" || error?.name === "AbortError";
    throw new ModelProviderError(timedOut ? "Model call timed out" : "Model call network outcome unknown", {
      code: timedOut ? "MODEL_TIMEOUT_UNKNOWN" : "MODEL_NETWORK_UNKNOWN",
      category: "provider", outcome: "unknown", retryable: true, workerId: worker.id,
    });
  }

  let data;
  try {
    data = await response.json();
  } catch {
    throw new ModelProviderError("Model provider returned invalid JSON", {
      code: "MODEL_INVALID_JSON_UNKNOWN", category: "provider", outcome: "unknown",
      retryable: true, status: response.status || 0, workerId: worker.id,
    });
  }

  if (!response.ok) {
    const status = response.status || 0;
    const retryAfterMs = retryAfterMsFrom(response, data);
    logProviderHttpError(worker, status, data, retryAfterMs);
    if (status === 429) {
      throw new ModelProviderError("Model provider rate limited the call", {
        code: "MODEL_RATE_LIMITED", category: "rate_limit", outcome: "definite_failure",
        retryable: true, status, retryAfterMs, workerId: worker.id,
      });
    }
    if (status >= 400 && status < 500) {
      throw new ModelProviderError("Model provider rejected the call", {
        code: status === 401 || status === 403 ? "MODEL_AUTH_REJECTED" : `MODEL_HTTP_${status}`,
        category: status === 401 || status === 403 ? "config" : "provider",
        outcome: "definite_failure", retryable: false, status, retryAfterMs, workerId: worker.id,
      });
    }
    throw new ModelProviderError("Model provider outcome unknown", {
      code: `MODEL_HTTP_${status || 0}_UNKNOWN`, category: "provider", outcome: "unknown",
      retryable: true, status, retryAfterMs, workerId: worker.id,
    });
  }

  const content = extractContent(data, worker);
  if (typeof content !== "string" || content.trim() === "") {
    const exhaustedThinkingBudget = anthropic && data?.stop_reason === "max_tokens";
    throw new ModelProviderError(
      exhaustedThinkingBudget
        ? "Anthropic exhausted max_tokens before returning text"
        : "Model provider returned no content",
      {
        code: exhaustedThinkingBudget
          ? "MODEL_MAX_TOKENS_NO_TEXT"
          : "MODEL_EMPTY_RESPONSE_UNKNOWN",
        category: "provider", outcome: "unknown",
        // The paid call completed; do not auto-retry it. A human can rerun
        // after changing the task or budget.
        retryable: !exhaustedThinkingBudget,
        status: response.status || 0, workerId: worker.id,
      },
    );
  }
  const truncated = anthropic && data?.stop_reason === "max_tokens";
  return {
    text: truncated
      ? `${content.trim()}\n\n[ответ обрезан по лимиту токенов]`
      : content.trim(),
    model: typeof data?.model === "string" ? data.model : worker.model,
    usage: data?.usage && typeof data.usage === "object" ? data.usage : null,
  };
}

function systemPrompt(worker, participantsLabel) {
  return [
    `Ты ${worker.displayName} в Telegram-штабе Three Drots. Роль: ${worker.role}.`,
    "Ты API-воркер, а не настоящий член банды и не Аня. Не притворяйся человеком из банды.",
    `Состав задачи: ${participantsLabel}.`,
    "Отвечай по-русски, по делу, с фактами и цифрами где они есть. Не выдумывай цены, состояние и чужие решения.",
    "Журнал ниже — краткие итоги прошлых открытых задач, а не полная переписка. Учитывай его, но не цитируй без нужды.",
  ].join("\n");
}

function unavailableNote(ids) {
  return ids.map((id) => {
    const participant = UNAVAILABLE_PARTICIPANTS.find((p) => p.id === id);
    return participant
      ? `${participant.displayName}: не участвует — ${participant.reason}.`
      : `${participantDisplayName(id)}: не участвует.`;
  });
}

// Run selected workers sequentially. Each next worker sees the bounded
// journal plus bounded previous answers, so the gang discusses instead of
// answering in isolation, without dragging unbounded context into paid calls.
//
// Returns { reply, participants, journalSummary, failures }.
// Provider/config failures become a committed user-visible result instead of
// a stuck claimed task: execution already started, and ambiguous paid calls
// must not be auto-retried by webhook/alarm machinery.
export async function runWorkers({ env = {}, payload, journalContextText = "", fetchImpl = globalThis.fetch, reserveQuota = null, recordProviderOutcome = null, deadlineAt = null, nowFn = Date.now, signal = null } = {}) {
  const taskText = typeof payload?.normalizedText === "string" ? payload.normalizedText.trim() : "";
  const requestedIds = Array.isArray(payload?.participants) ? payload.participants : null;
  const unavailableIds = (requestedIds || []).filter((id) => !WORKER_IDS.includes(id));
  const notes = unavailableNote(unavailableIds);

  let workers;
  try {
    workers = resolveWorkers(env, requestedIds === null ? null : requestedIds.filter((id) => WORKER_IDS.includes(id)));
  } catch (error) {
    if (error instanceof WorkerConfigError) {
      const missing = error.missing?.length ? error.missing.map(participantDisplayName).join(", ") : "все";
      const reply = [
        ...notes,
        `Модели не подключены (${missing}): нет API-ключа или воркер выключен в конфигурации. Задачу не выдумываю и placeholder не подставляю.`,
      ].join("\n");
      return {
        reply: boundText(reply, resolveReplyMaxChars(env)),
        participants: requestedIds || [],
        journalSummary: summarizeJournalEntry({ taskText, reply, participants: requestedIds || [] }),
        failures: [{ code: error.code, missing: error.missing || [] }],
      };
    }
    throw error;
  }

  const participants = [...unavailableIds, ...workers.map((worker) => worker.id)];
  const participantsLabel = participants.map(participantDisplayName).join(", ");
  const sections = [...notes];
  const previous = [];
  const failures = [];

  for (const worker of workers) {
    if (signal?.aborted) {
      failures.push({ workerId: worker.id, code: "EXECUTION_ABORTED", outcome: "definite_failure" });
      sections.push(`${worker.displayName}: пропущен, аренда исполнения потеряна; платный вызов не запускаю.`);
      continue;
    }
    // Deadline budget: never start a call that cannot finish and commit
    // before the immutable execution deadline. Remaining workers are
    // skipped with a visible note; partial results already paid for are
    // preserved in the committed reply instead of being lost.
    let callTimeoutMs = resolveModelTimeoutMs(env);
    if (Number.isFinite(deadlineAt)) {
      const remainingMs = deadlineAt - nowFn() - EXECUTION_COMMIT_RESERVE_MS;
      if (remainingMs < 1000) {
        failures.push({ workerId: worker.id, code: "EXECUTION_TIME_BUDGET_EXHAUSTED", outcome: "definite_failure" });
        sections.push(`${worker.displayName}: пропущен, бюджет времени задачи исчерпан; уже полученные ответы сохранены.`);
        continue;
      }
      callTimeoutMs = Math.min(callTimeoutMs, remainingMs);
    }
    const userParts = [];
    if (journalContextText) userParts.push(`Журнал банды (кратко):\n${journalContextText}`);
    if (previous.length) {
      userParts.push(`Ответы предыдущих участников:\n${previous.map((item) => `${item.label}:\n${boundText(item.text, PREVIOUS_OUTPUT_MAX_CHARS)}`).join("\n\n")}`);
    }
    userParts.push(`Задача:\n${taskText}`);
    let geminiQuotaReservation = null;
    if (worker.id === "gemini") {
      const limit = resolveGeminiDailyLimit(env);
      let quota = null;
      try {
        quota = reserveQuota ? await reserveQuota({ provider: "gemini", limit }) : null;
      } catch {
        quota = null;
      }
      if (!quota?.allowed) {
        const circuitOpen = quota?.reason === "GEMINI_CIRCUIT_OPEN";
        failures.push({ workerId: worker.id, code: circuitOpen ? "GEMINI_CIRCUIT_OPEN" : "GEMINI_DAILY_LIMIT_EXHAUSTED", outcome: "definite_failure" });
        sections.push(circuitOpen
          ? `${worker.displayName}: временно на паузе после трёх подряд неизвестных исходов HTTP 503; остальные участники продолжают.`
          : `${worker.displayName}: пропущен, дневной лимит исчерпан (${quota?.used ?? limit}/${limit} на ${quota?.quotaDate || "сегодня"}). Платный fallback не включаю; остальные участники продолжают.`);
        continue;
      }
      geminiQuotaReservation = quota;
    }
    try {
      const result = await callChatModel(worker, [
        { role: "system", content: systemPrompt(worker, participantsLabel) },
        { role: "user", content: userParts.join("\n\n") },
      ], { env, fetchImpl, timeoutMs: callTimeoutMs, signal });
      if (worker.id === "gemini" && recordProviderOutcome) {
        try { await recordProviderOutcome({ provider: "gemini", status: 200, outcome: "success", quotaDate: geminiQuotaReservation?.quotaDate || null }); } catch { /* breaker telemetry must not fail the task */ }
      }
      previous.push({ label: worker.displayName, text: result.text });
      sections.push(workers.length > 1 || notes.length ? `${worker.displayName}:\n${result.text}` : result.text);
    } catch (error) {
      if (worker.id === "gemini" && recordProviderOutcome) {
        try {
          await recordProviderOutcome({
            provider: "gemini", status: Number.isInteger(error?.status) ? error.status : 0,
            outcome: error?.outcome === "unknown" ? "unknown" : "definite_failure",
            quotaDate: geminiQuotaReservation?.quotaDate || null,
          });
        } catch { /* breaker telemetry must not fail the task */ }
      }
      const code = error?.code || "MODEL_PROVIDER_UNKNOWN";
      failures.push({ workerId: worker.id, code, outcome: error?.outcome || "unknown" });
      const unknownNote = code === "MODEL_MAX_TOKENS_NO_TEXT"
        ? " Бюджет токенов исчерпан до текста (thinking), автоматически не повторяю платный запрос."
        : error?.outcome === "unknown"
          ? " Исход вызова неясен, автоматически не повторяю, чтобы не продублировать платный запрос."
          : "";
      sections.push(`${worker.displayName}: не ответил (${code}).${unknownNote}`);
    }
  }

  const reply = boundText(sections.join("\n\n"), resolveReplyMaxChars(env));
  return {
    reply,
    participants,
    journalSummary: summarizeJournalEntry({ taskText, reply, participants }),
    failures,
  };
}
