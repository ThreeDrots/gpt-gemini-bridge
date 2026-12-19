// Shared execution logic for the Worker webhook path and Coordinator Alarm
// recovery. Slice 3 plugs cheap API workers into executeTask without
// changing the fencing protocol around it. Legacy placeholder payloads
// (accepted before slice 3) still finish with the placeholder reply so an
// in-flight old task is not silently rerouted to a paid provider.
import { runWorkers } from "./model-adapter.js";

export const START_MESSAGE = "Three Drots на связи! 🥔\n\nПиши задачу — работают все подключённые дешёвые воркеры. Выбор: /only qwen задача, /qwen задача, «работают Скайнет и Qwen: задача». Закрытая задача: /closed задача. Настоящая Аня на пульте в Muse, в боте её API нет.";
export const EMPTY_GPT_MESSAGE = "Напиши сообщение после команды /gpt или просто отправь текст.";
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 20000;
// Lease/claim TTL is 60s. Cap heartbeat at half the TTL so a bad env value
// (for example 120000) cannot silently let the lease die between beats.
export const MAX_HEARTBEAT_INTERVAL_MS = 30000;

export function resolveHeartbeatIntervalMs(value) {
  const interval = Number(value);
  if (!Number.isFinite(interval) || interval <= 0) return DEFAULT_HEARTBEAT_INTERVAL_MS;
  return Math.min(interval, MAX_HEARTBEAT_INTERVAL_MS);
}

export function placeholderReply(payload) {
  if (payload.operation === "telegram_start" || payload.modelRoute === "system") {
    return START_MESSAGE;
  }
  if (!payload.normalizedText) return EMPTY_GPT_MESSAGE;
  return `[AI Router] Ответ на: ${payload.normalizedText}`;
}

// prepareExecution is supplied by the caller because the Worker reaches the
// Coordinator through the client while Alarm runs inside the Durable Object.
// It must claim/recover and then record startExecution before executeTask.
export async function prepareExecution(prepare) {
  return prepare();
}

export async function executeTask(payload, { env = {}, journalContextText = "", fetchImpl, reserveQuota = null, recordProviderOutcome = null, deadlineAt = null, signal = null } = {}) {
  if (payload.modelRoute === "routing_error") return payload.normalizedText;
  if (payload.operation === "telegram_start" || payload.modelRoute === "system" ||
      payload.modelRoute === "placeholder" || !payload.normalizedText) {
    return placeholderReply(payload);
  }
  const result = await runWorkers({ env, payload, journalContextText, fetchImpl, reserveQuota, recordProviderOutcome, deadlineAt, signal });
  return result.reply;
}

export async function finalizeExecution(finalize, prepared, reply) {
  return finalize(prepared, reply);
}

export async function runPreparedExecution({
  payload,
  prepare,
  finalize,
  heartbeat = null,
  heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
  execute = executeTask,
}) {
  const prepared = await prepareExecution(prepare);
  let heartbeatError = null;
  let heartbeatInFlight = null;
  let timer = null;
  const abortController = new AbortController();

  if (heartbeat) {
    const interval = resolveHeartbeatIntervalMs(heartbeatIntervalMs);
    timer = setInterval(() => {
      if (heartbeatInFlight || heartbeatError) return;
      heartbeatInFlight = Promise.resolve()
        .then(() => heartbeat(prepared))
        .catch((error) => { heartbeatError = error; abortController.abort(error); })
        .finally(() => { heartbeatInFlight = null; });
    }, interval);
    // Node-style timers support unref; Workers timers may not.
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  try {
    const reply = await execute(payload, prepared, abortController.signal);
    if (heartbeatInFlight) await heartbeatInFlight;
    if (heartbeatError) throw heartbeatError;
    const result = await finalizeExecution(finalize, prepared, reply);
    return { prepared, reply, result };
  } finally {
    if (timer) clearInterval(timer);
  }
}
