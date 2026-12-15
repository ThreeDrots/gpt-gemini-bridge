// Shared execution logic for the Worker webhook path and Coordinator Alarm
// recovery. Slice 1 still uses a placeholder model; real providers plug into
// executeTask without changing the fencing protocol around it.

export const START_MESSAGE = "Three Drots на связи! 🥔\n\nПока я умею принимать сообщения и сохранять ответы.";
export const EMPTY_GPT_MESSAGE = "Напиши сообщение после команды /gpt или просто отправь текст.";
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 20000;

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

export async function executeTask(payload) {
  return placeholderReply(payload);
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

  if (heartbeat) {
    const interval = Number.isFinite(heartbeatIntervalMs) && heartbeatIntervalMs > 0
      ? heartbeatIntervalMs
      : DEFAULT_HEARTBEAT_INTERVAL_MS;
    timer = setInterval(() => {
      if (heartbeatInFlight || heartbeatError) return;
      heartbeatInFlight = Promise.resolve()
        .then(() => heartbeat(prepared))
        .catch((error) => { heartbeatError = error; })
        .finally(() => { heartbeatInFlight = null; });
    }, interval);
    // Node-style timers support unref; Workers timers may not.
    if (timer && typeof timer.unref === "function") timer.unref();
  }

  try {
    const reply = await execute(payload);
    if (heartbeatInFlight) await heartbeatInFlight;
    if (heartbeatError) throw heartbeatError;
    const result = await finalizeExecution(finalize, prepared, reply);
    return { prepared, reply, result };
  } finally {
    if (timer) clearInterval(timer);
  }
}
