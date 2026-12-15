import { describe, it, expect, vi } from "vitest";
import { createTask, claimExecution, commitResult, getStatus, CoordinatorError } from "../coordinator/client.js";

function envWith(fetchImpl) {
  return {
    INTERNAL_SECRET: "test-secret",
    THREE_DROTS_COORDINATOR: {
      idFromName: vi.fn(() => "main-id"),
      get: vi.fn(() => ({ fetch: fetchImpl })),
    },
  };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe("Coordinator client contract", () => {
  it("returns validated createTask data and sends the internal secret only in the header", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({
      ok: true,
      data: { taskId: "t1", leaseToken: "lease", attempt: 1, leaseExpiresAt: 123456 },
    }));

    await expect(createTask(envWith(fetchImpl), { taskId: "t1" })).resolves.toEqual({
      taskId: "t1", leaseToken: "lease", attempt: 1, leaseExpiresAt: 123456,
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "https://coordinator/createTask",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({ Authorization: "Bearer test-secret" }),
        signal: expect.any(AbortSignal),
      }),
    );
  });

  it("rejects createTask success without leaseToken", async () => {
    const env = envWith(async () => jsonResponse({
      ok: true,
      data: { taskId: "t1", attempt: 1, leaseExpiresAt: 123456 },
    }));

    await expect(createTask(env, {})).rejects.toMatchObject({
      name: "CoordinatorError",
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "data.leaseToken",
    });
  });

  it("rejects claimExecution success with the wrong status or missing claimToken", async () => {
    const wrongStatus = envWith(async () => jsonResponse({
      ok: true,
      data: { status: "processing", claimToken: "claim", claimExpiresAt: 123456, claimRequestId: "r1", claimEpoch: 1, executionDeadline: 999999 },
    }));
    await expect(claimExecution(wrongStatus, {})).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "data.status",
    });

    const missingToken = envWith(async () => jsonResponse({
      ok: true,
      data: { status: "claimed", claimExpiresAt: 123456, claimRequestId: "r1", claimEpoch: 1, executionDeadline: 999999 },
    }));
    await expect(claimExecution(missingToken, {})).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "data.claimToken",
    });
  });

  it("rejects commitResult success that is not a responseData object", async () => {
    const env = envWith(async () => jsonResponse({ ok: true, data: "done" }));
    await expect(commitResult(env, {})).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "data",
    });
  });

  it("validates getStatus status and responseData", async () => {
    const valid = envWith(async () => jsonResponse({
      ok: true,
      data: { status: "completed", responseData: { text: "ok" } },
    }));
    await expect(getStatus(valid, { scope: "s", operation: "o", key: "k" })).resolves.toEqual({
      status: "completed",
      responseData: { text: "ok" },
    });

    const invalid = envWith(async () => jsonResponse({
      ok: true,
      data: { status: "delivered", responseData: null },
    }));
    await expect(getStatus(invalid, { scope: "s", operation: "o", key: "k" })).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "data.status",
    });
  });

  it("preserves Coordinator error code and status without leaking the secret", async () => {
    const env = envWith(async () => jsonResponse({
      ok: false,
      error: { code: "LEASE_EXPIRED", message: "lease expired" },
    }, 409));

    const error = await createTask(env, {}).catch((caught) => caught);
    expect(error).toBeInstanceOf(CoordinatorError);
    expect(error).toMatchObject({ code: "LEASE_EXPIRED", status: 409, message: "lease expired" });
    expect(String(error.message)).not.toContain("test-secret");
  });

  it("rejects invalid JSON and malformed envelopes", async () => {
    const invalidJson = envWith(async () => ({
      ok: true,
      status: 200,
      json: async () => { throw new Error("bad json"); },
    }));
    await expect(createTask(invalidJson, {})).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "JSON",
    });

    const malformed = envWith(async () => jsonResponse({ data: {} }));
    await expect(createTask(malformed, {})).rejects.toMatchObject({
      code: "INVALID_COORDINATOR_RESPONSE",
      details: "envelope",
    });
  });

  it("fails before fetch when binding or secret is missing", async () => {
    await expect(createTask({}, {})).rejects.toMatchObject({ code: "CONFIG_MISSING" });
    await expect(createTask({ THREE_DROTS_COORDINATOR: {} }, {})).rejects.toMatchObject({ code: "CONFIG_MISSING" });
  });

  it("times out a hung Coordinator request", async () => {
    const env = envWith(() => new Promise(() => {}));
    await expect(createTask(env, {}, { timeoutMs: 10 })).rejects.toMatchObject({
      code: "COORDINATOR_TIMEOUT",
    });
  });

  it("rejects an invalid timeout setting", async () => {
    const env = envWith(async () => jsonResponse({ ok: true, data: {} }));
    await expect(createTask(env, {}, { timeoutMs: 0 })).rejects.toMatchObject({ code: "CONFIG_INVALID" });
  });
});
