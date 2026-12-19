export class CoordinatorError extends Error {
  constructor(message, { status = 0, code = "COORDINATOR_ERROR", details = null } = {}) {
    super(message);
    this.name = "CoordinatorError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const DEFAULT_TIMEOUT_MS = 5000;
const MAX_TIMEOUT_MS = 30000;
const GET_STATUS_STATUSES = new Set(["processing", "claimed", "result_ready", "delivery_unknown", "delivered", "delivery_failed", "completed", "failed", "unknown"]);
const RECOVERY_STATUSES = new Set(["accepted", "claimed", "result_ready", "delivery_unknown", "delivered", "delivery_failed", "completed", "failed", "unknown"]);
const DELIVERY_STATUSES = new Set(["pending", "sending", "delivery_unknown", "delivered", "delivery_failed"]);

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === "string" && value.length > 0;
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value > 0;
}

function invalidResponse(status, field) {
  return new CoordinatorError(`Coordinator returned invalid ${field}`, {
    status,
    code: "INVALID_COORDINATOR_RESPONSE",
    details: field,
  });
}

function validateData(endpoint, data, status) {
  if (!isRecord(data)) throw invalidResponse(status, "data");

  if (endpoint === "createTask" || endpoint === "acceptTask") {
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    const deliveryState = endpoint === "acceptTask" &&
      ["result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(data.status);
    if (!deliveryState && !isNonEmptyString(data.leaseToken)) throw invalidResponse(status, "data.leaseToken");
    if (deliveryState && data.leaseToken !== null) throw invalidResponse(status, "data.leaseToken");
    if (!isPositiveInteger(data.attempt)) throw invalidResponse(status, "data.attempt");
    if (!deliveryState && !isPositiveInteger(data.leaseExpiresAt)) throw invalidResponse(status, "data.leaseExpiresAt");
    if (deliveryState && data.leaseExpiresAt !== null) throw invalidResponse(status, "data.leaseExpiresAt");
    if (endpoint === "acceptTask") {
      if (!["accepted", "claimed", "result_ready", "delivery_unknown", "delivered", "delivery_failed"].includes(data.status)) throw invalidResponse(status, "data.status");
      if (!deliveryState && !isPositiveInteger(data.executionDeadline)) throw invalidResponse(status, "data.executionDeadline");
      if (deliveryState && !(data.executionDeadline === null || isPositiveInteger(data.executionDeadline))) throw invalidResponse(status, "data.executionDeadline");
      if (!Number.isInteger(data.claimEpoch) || data.claimEpoch < 0) throw invalidResponse(status, "data.claimEpoch");
      if (!(data.executionStartedAt === null || isPositiveInteger(data.executionStartedAt))) {
        throw invalidResponse(status, "data.executionStartedAt");
      }
    }
  } else if (endpoint === "claimExecution" || endpoint === "recoverClaim") {
    if (data.status !== "claimed") throw invalidResponse(status, "data.status");
    if (!isNonEmptyString(data.claimToken)) throw invalidResponse(status, "data.claimToken");
    if (!isPositiveInteger(data.claimExpiresAt)) throw invalidResponse(status, "data.claimExpiresAt");
    if (!isNonEmptyString(data.claimRequestId)) throw invalidResponse(status, "data.claimRequestId");
    if (!isPositiveInteger(data.claimEpoch)) throw invalidResponse(status, "data.claimEpoch");
    if (!isPositiveInteger(data.executionDeadline)) throw invalidResponse(status, "data.executionDeadline");
  } else if (endpoint === "heartbeat") {
    if (data.status !== "claimed") throw invalidResponse(status, "data.status");
    if (!isPositiveInteger(data.leaseExpiresAt)) throw invalidResponse(status, "data.leaseExpiresAt");
    if (!isPositiveInteger(data.claimExpiresAt)) throw invalidResponse(status, "data.claimExpiresAt");
    if (!isPositiveInteger(data.executionDeadline)) throw invalidResponse(status, "data.executionDeadline");
  } else if (endpoint === "startExecution") {
    if (data.status !== "claimed") throw invalidResponse(status, "data.status");
    if (!isPositiveInteger(data.executionStartedAt)) throw invalidResponse(status, "data.executionStartedAt");
    if (!isPositiveInteger(data.claimEpoch)) throw invalidResponse(status, "data.claimEpoch");
    if (!isPositiveInteger(data.executionDeadline)) throw invalidResponse(status, "data.executionDeadline");
    if (typeof data.alreadyStarted !== "boolean") throw invalidResponse(status, "data.alreadyStarted");
  } else if (endpoint === "getRecoveryState") {
    if (!RECOVERY_STATUSES.has(data.status)) throw invalidResponse(status, "data.status");
    if (!isNonEmptyString(data.classification)) throw invalidResponse(status, "data.classification");
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    if (!isPositiveInteger(data.attempt)) throw invalidResponse(status, "data.attempt");
    if (!Number.isInteger(data.claimEpoch) || data.claimEpoch < 0) throw invalidResponse(status, "data.claimEpoch");
    if (typeof data.payloadPresent !== "boolean") throw invalidResponse(status, "data.payloadPresent");
  } else if (endpoint === "retirePayload") {
    if (typeof data.retired !== "boolean") throw invalidResponse(status, "data.retired");
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
  } else if (endpoint === "claimDelivery") {
    if (!DELIVERY_STATUSES.has(data.status)) throw invalidResponse(status, "data.status");
    if (typeof data.claimed !== "boolean") throw invalidResponse(status, "data.claimed");
    if (!isNonEmptyString(data.deliveryId)) throw invalidResponse(status, "data.deliveryId");
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    if (!isNonEmptyString(data.chatId)) throw invalidResponse(status, "data.chatId");
    if (!Number.isInteger(data.attemptCount) || data.attemptCount < 0) throw invalidResponse(status, "data.attemptCount");
    if (!Number.isInteger(data.deliveryEpoch) || data.deliveryEpoch < 0) throw invalidResponse(status, "data.deliveryEpoch");
    if (!Number.isInteger(data.nextChunkIndex) || data.nextChunkIndex < 0) throw invalidResponse(status, "data.nextChunkIndex");
    if (!(data.chunkCount === null || isPositiveInteger(data.chunkCount))) throw invalidResponse(status, "data.chunkCount");
    if ((data.chunkCount === null && data.nextChunkIndex !== 0) ||
        (data.chunkCount !== null && data.nextChunkIndex > data.chunkCount)) throw invalidResponse(status, "data.chunkProgress");
    if (data.claimed) {
      if (data.status !== "sending") throw invalidResponse(status, "data.status");
      if (!isNonEmptyString(data.text)) throw invalidResponse(status, "data.text");
      if (!isNonEmptyString(data.claimToken)) throw invalidResponse(status, "data.claimToken");
      if (!isPositiveInteger(data.claimExpiresAt)) throw invalidResponse(status, "data.claimExpiresAt");
      if (typeof data.previousOutcomeUnknown !== "boolean") throw invalidResponse(status, "data.previousOutcomeUnknown");
    }
  } else if (endpoint === "recordDeliveryChunk") {
    if (!isNonEmptyString(data.deliveryId)) throw invalidResponse(status, "data.deliveryId");
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    if (!isPositiveInteger(data.nextChunkIndex)) throw invalidResponse(status, "data.nextChunkIndex");
    if (!isPositiveInteger(data.chunkCount) || data.nextChunkIndex > data.chunkCount) throw invalidResponse(status, "data.chunkCount");
    if (!(data.telegramMessageId === null || isPositiveInteger(data.telegramMessageId))) throw invalidResponse(status, "data.telegramMessageId");
  } else if (endpoint === "markDelivered") {
    if (data.status !== "delivered") throw invalidResponse(status, "data.status");
    if (!isNonEmptyString(data.deliveryId)) throw invalidResponse(status, "data.deliveryId");
    if (!isPositiveInteger(data.deliveryEpoch)) throw invalidResponse(status, "data.deliveryEpoch");
    if (!isPositiveInteger(data.deliveredAt)) throw invalidResponse(status, "data.deliveredAt");
  } else if (endpoint === "markDeliveryFailed") {
    if (!["pending", "delivery_unknown", "delivery_failed"].includes(data.status)) throw invalidResponse(status, "data.status");
    if (!isNonEmptyString(data.deliveryId)) throw invalidResponse(status, "data.deliveryId");
    if (!isPositiveInteger(data.deliveryEpoch)) throw invalidResponse(status, "data.deliveryEpoch");
    if (!(data.nextAttemptAt === null || isPositiveInteger(data.nextAttemptAt))) throw invalidResponse(status, "data.nextAttemptAt");
  } else if (endpoint === "getDeliveryState") {
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    if (!GET_STATUS_STATUSES.has(data.taskStatus)) throw invalidResponse(status, "data.taskStatus");
    if (!(data.delivery === null || isRecord(data.delivery))) throw invalidResponse(status, "data.delivery");
    if (isRecord(data.delivery) && !DELIVERY_STATUSES.has(data.delivery.status)) throw invalidResponse(status, "data.delivery.status");
  } else if (endpoint === "getJournalContext") {
    if (!isNonEmptyString(data.chatId)) throw invalidResponse(status, "data.chatId");
    if (!Array.isArray(data.entries) || data.entries.some((entry) => typeof entry !== "string")) throw invalidResponse(status, "data.entries");
    if (typeof data.contextText !== "string") throw invalidResponse(status, "data.contextText");
    if (typeof data.truncated !== "boolean") throw invalidResponse(status, "data.truncated");
  } else if (endpoint === "reserveModelQuota") {
    if (typeof data.allowed !== "boolean") throw invalidResponse(status, "data.allowed");
    if (!isNonEmptyString(data.provider)) throw invalidResponse(status, "data.provider");
    if (!isNonEmptyString(data.quotaDate)) throw invalidResponse(status, "data.quotaDate");
    if (!Number.isInteger(data.used) || data.used < 0) throw invalidResponse(status, "data.used");
    if (!Number.isInteger(data.limit) || data.limit < 0) throw invalidResponse(status, "data.limit");
    if (!Number.isInteger(data.remaining) || data.remaining < 0) throw invalidResponse(status, "data.remaining");
  } else if (endpoint === "getStatus") {
    if (!GET_STATUS_STATUSES.has(data.status)) throw invalidResponse(status, "data.status");
    if (!("responseData" in data) || (data.responseData !== null && !isRecord(data.responseData))) {
      throw invalidResponse(status, "data.responseData");
    }
  }
  // commitResult returns the stored responseData object; isRecord above is its contract.

  return data;
}

async function handleResponse(endpoint, response) {
  let result;
  try {
    result = await response.json();
  } catch {
    throw invalidResponse(response.status, "JSON");
  }

  if (!isRecord(result) || typeof result.ok !== "boolean") {
    throw invalidResponse(response.status, "envelope");
  }

  if (!response.ok || result.ok !== true) {
    const error = isRecord(result.error) ? result.error : {};
    const code = isNonEmptyString(error.code) ? error.code : "COORDINATOR_ERROR";
    const message = isNonEmptyString(error.message) ? error.message : code;
    throw new CoordinatorError(message, {
      status: response.status,
      code,
      details: isNonEmptyString(error.message) ? error.message : null,
    });
  }

  return endpoint.startsWith("public/") ? result.data : validateData(endpoint, result.data, response.status);
}

function resolveTimeoutMs(env, options) {
  const configured = options?.timeoutMs ?? env?.COORDINATOR_TIMEOUT_MS;
  if (configured === undefined || configured === null || configured === "") return DEFAULT_TIMEOUT_MS;
  const timeoutMs = Number(configured);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new CoordinatorError("Coordinator timeout is invalid", { code: "CONFIG_INVALID" });
  }
  return Math.min(timeoutMs, MAX_TIMEOUT_MS);
}

function getStub(env) {
  if (!env?.THREE_DROTS_COORDINATOR) {
    throw new CoordinatorError("Coordinator binding is missing", { code: "CONFIG_MISSING" });
  }
  if (!env.INTERNAL_SECRET) {
    throw new CoordinatorError("Internal secret is missing", { code: "CONFIG_MISSING" });
  }

  try {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("main");
    return env.THREE_DROTS_COORDINATOR.get(id);
  } catch {
    throw new CoordinatorError("Failed to access Coordinator", { code: "COORDINATOR_BINDING_ERROR" });
  }
}

async function coordinatorRequest(env, endpoint, { method = "POST", payload, query, options } = {}) {
  const stub = getStub(env);
  const timeoutMs = resolveTimeoutMs(env, options);
  const controller = new AbortController();
  let timedOut = false;
  let timer;

  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new CoordinatorError("Coordinator request timed out", { code: "COORDINATOR_TIMEOUT" }));
    }, timeoutMs);
  });

  const request = (async () => {
    const suffix = query ? `?${query.toString()}` : "";
    const response = await stub.fetch(`https://coordinator/${endpoint}${suffix}`, {
      method,
      headers: {
        "Authorization": `Bearer ${env.INTERNAL_SECRET}`,
        ...(method === "POST" ? { "Content-Type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: JSON.stringify(payload) } : {}),
      signal: controller.signal,
    });
    return handleResponse(endpoint, response);
  })();

  try {
    return await Promise.race([request, timeout]);
  } catch (error) {
    if (error instanceof CoordinatorError) throw error;
    if (timedOut || error?.name === "AbortError") {
      throw new CoordinatorError("Coordinator request timed out", { code: "COORDINATOR_TIMEOUT" });
    }
    throw new CoordinatorError("Coordinator network request failed", { code: "COORDINATOR_UNAVAILABLE" });
  } finally {
    clearTimeout(timer);
  }
}

export async function createTask(env, payload, options) {
  return coordinatorRequest(env, "createTask", { payload, options });
}

export async function acceptTask(env, payload, options) {
  return coordinatorRequest(env, "acceptTask", { payload, options });
}

export async function claimExecution(env, payload, options) {
  return coordinatorRequest(env, "claimExecution", { payload, options });
}

export async function recoverClaim(env, payload, options) {
  return coordinatorRequest(env, "recoverClaim", { payload, options });
}

export async function heartbeat(env, payload, options) {
  return coordinatorRequest(env, "heartbeat", { payload, options });
}

export async function startExecution(env, payload, options) {
  return coordinatorRequest(env, "startExecution", { payload, options });
}

export async function commitResult(env, payload, options) {
  return coordinatorRequest(env, "commitResult", { payload, options });
}

export async function getStatus(env, { scope, operation, key }, options) {
  const query = new URLSearchParams({ scope, operation, key });
  return coordinatorRequest(env, "getStatus", { method: "GET", query, options });
}


export async function getRecoveryState(env, { scope, operation, key }, options) {
  const query = new URLSearchParams({ scope, operation, key });
  return coordinatorRequest(env, "getRecoveryState", { method: "GET", query, options });
}

export async function retirePayload(env, payload, options) {
  return coordinatorRequest(env, "retirePayload", { payload, options });
}

export async function claimDelivery(env, payload, options) {
  return coordinatorRequest(env, "claimDelivery", { payload, options });
}

export async function markDelivered(env, payload, options) {
  return coordinatorRequest(env, "markDelivered", { payload, options });
}

export async function markDeliveryFailed(env, payload, options) {
  return coordinatorRequest(env, "markDeliveryFailed", { payload, options });
}

export async function getDeliveryState(env, { scope, operation, key }, options) {
  const query = new URLSearchParams({ scope, operation, key });
  return coordinatorRequest(env, "getDeliveryState", { method: "GET", query, options });
}

export async function getJournalContext(env, { chatId }, options) {
  const query = new URLSearchParams({ chatId });
  return coordinatorRequest(env, "getJournalContext", { method: "GET", query, options });
}

export async function reserveModelQuota(env, payload, options) {
  return coordinatorRequest(env, "reserveModelQuota", { payload, options });
}

export async function recordModelProviderOutcome(env, payload, options) {
  return coordinatorRequest(env, "recordModelProviderOutcome", { payload, options });
}

export async function recordDeliveryChunk(env, payload, options) {
  return coordinatorRequest(env, "recordDeliveryChunk", { payload, options });
}

export async function publicCall(env, action, payload, options) {
  return coordinatorRequest(env, `public/${action}`, { payload, options });
}
