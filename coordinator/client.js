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
const KNOWN_STATUSES = new Set(["processing", "claimed", "completed", "failed", "unknown"]);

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

  if (endpoint === "createTask") {
    if (!isNonEmptyString(data.taskId)) throw invalidResponse(status, "data.taskId");
    if (!isNonEmptyString(data.leaseToken)) throw invalidResponse(status, "data.leaseToken");
    if (!isPositiveInteger(data.attempt)) throw invalidResponse(status, "data.attempt");
    if (!isPositiveInteger(data.leaseExpiresAt)) throw invalidResponse(status, "data.leaseExpiresAt");
  } else if (endpoint === "claimExecution") {
    if (data.status !== "claimed") throw invalidResponse(status, "data.status");
    if (!isNonEmptyString(data.claimToken)) throw invalidResponse(status, "data.claimToken");
    if (!isPositiveInteger(data.claimExpiresAt)) throw invalidResponse(status, "data.claimExpiresAt");
  } else if (endpoint === "getStatus") {
    if (!KNOWN_STATUSES.has(data.status)) throw invalidResponse(status, "data.status");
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

  return validateData(endpoint, result.data, response.status);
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

export async function claimExecution(env, payload, options) {
  return coordinatorRequest(env, "claimExecution", { payload, options });
}

export async function commitResult(env, payload, options) {
  return coordinatorRequest(env, "commitResult", { payload, options });
}

export async function getStatus(env, { scope, operation, key }, options) {
  const query = new URLSearchParams({ scope, operation, key });
  return coordinatorRequest(env, "getStatus", { method: "GET", query, options });
}
