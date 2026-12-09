export class CoordinatorError extends Error {
  constructor(message, { status = 0, code = "COORDINATOR_ERROR", details = null } = {}) {
    super(message);
    this.name = "CoordinatorError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function handleResponse(response) {
  let result;
  try {
    result = await response.json();
  } catch {
    throw new CoordinatorError("Coordinator returned invalid JSON", { status: response.status, code: "INVALID_COORDINATOR_RESPONSE" });
  }

  if (!response.ok || result?.ok !== true) {
    const error = result?.error ?? {};
    throw new CoordinatorError(error.message || error.code || "Coordinator request rejected", {
      status: response.status,
      code: error.code || "COORDINATOR_ERROR",
      details: error.message || null,
    });
  }
  return result.data;
}

async function coordinatorRequest(env, endpoint, payload) {
  if (!env?.THREE_DROTS_COORDINATOR) throw new CoordinatorError("Coordinator binding is missing", { code: "CONFIG_MISSING" });
  if (!env.INTERNAL_SECRET) throw new CoordinatorError("Internal secret is missing", { code: "CONFIG_MISSING" });

  let stub;
  try {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("main");
    stub = env.THREE_DROTS_COORDINATOR.get(id);
  } catch {
    throw new CoordinatorError("Failed to access Coordinator", { code: "COORDINATOR_BINDING_ERROR" });
  }

  let response;
  try {
    response = await stub.fetch(`https://coordinator/${endpoint}`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${env.INTERNAL_SECRET}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (err) {
    throw new CoordinatorError("Coordinator network request failed", { code: "COORDINATOR_UNAVAILABLE" });
  }

  return handleResponse(response);
}

export async function createTask(env, payload) {
  return coordinatorRequest(env, "createTask", payload);
}

export async function claimExecution(env, payload) {
  return coordinatorRequest(env, "claimExecution", payload);
}

export async function commitResult(env, payload) {
  return coordinatorRequest(env, "commitResult", payload);
}

export async function getStatus(env, { scope, operation, key }) {
  if (!env?.THREE_DROTS_COORDINATOR) throw new CoordinatorError("Coordinator binding is missing", { code: "CONFIG_MISSING" });
  if (!env.INTERNAL_SECRET) throw new CoordinatorError("Internal secret is missing", { code: "CONFIG_MISSING" });

  let stub;
  try {
    const id = env.THREE_DROTS_COORDINATOR.idFromName("main");
    stub = env.THREE_DROTS_COORDINATOR.get(id);
  } catch {
    throw new CoordinatorError("Failed to access Coordinator", { code: "COORDINATOR_BINDING_ERROR" });
  }

  let response;
  try {
    const params = new URLSearchParams({ scope, operation, key });
    response = await stub.fetch(`https://coordinator/getStatus?${params.toString()}`, {
      method: "GET",
      headers: { "Authorization": `Bearer ${env.INTERNAL_SECRET}` },
    });
  } catch (err) {
    throw new CoordinatorError("Coordinator network request failed", { code: "COORDINATOR_UNAVAILABLE" });
  }

  return handleResponse(response);
}
