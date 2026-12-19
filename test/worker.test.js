import { describe, it, expect, vi, beforeEach } from "vitest";
import worker from "../src/worker.js";

vi.mock("../coordinator/client.js", () => ({
  acceptTask: vi.fn(),
  claimExecution: vi.fn(),
  recoverClaim: vi.fn(),
  heartbeat: vi.fn(),
  startExecution: vi.fn(),
  commitResult: vi.fn(),
  claimDelivery: vi.fn(),
  recordDeliveryChunk: vi.fn(),
  markDelivered: vi.fn(),
  markDeliveryFailed: vi.fn(),
  getStatus: vi.fn(),
  getJournalContext: vi.fn(),
  reserveModelQuota: vi.fn(),
}));

import { acceptTask, claimExecution, recoverClaim, heartbeat, startExecution, commitResult, claimDelivery, recordDeliveryChunk, markDelivered, markDeliveryFailed, getStatus, getJournalContext } from "../coordinator/client.js";

describe("Telegram Worker V2 (with Coordinator)", () => {
  const env = { TELEGRAM_WEBHOOK_SECRET: "test_secret", TELEGRAM_BOT_TOKEN: "test_token", TELEGRAM_ALLOWED_USER_IDS: "123", QWEN_API_KEY: "test-qwen-key" };
  const validHeaders = { "X-Telegram-Bot-Api-Secret-Token": "test_secret", "Content-Type": "application/json" };

  beforeEach(() => {
    vi.resetAllMocks();
    global.fetch = vi.fn(async (url) => String(url).includes("api.telegram.org")
      ? { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 1 } }) }
      : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ответ воркера" } }] }) });
    getJournalContext.mockResolvedValue({ chatId: "123", entries: [], contextText: "", truncated: false });
    claimDelivery.mockResolvedValue({ status: "sending", claimed: true, deliveryId: "delivery_1", taskId: "t1", chatId: "123", text: "Three Drots на связи!", attemptCount: 1, deliveryEpoch: 1, claimToken: "dct", claimExpiresAt: Date.now() + 30000, previousOutcomeUnknown: false });
    markDelivered.mockResolvedValue({ status: "delivered", deliveryId: "delivery_1", deliveryEpoch: 1, deliveredAt: Date.now() });
    markDeliveryFailed.mockResolvedValue({ status: "delivery_unknown", deliveryId: "delivery_1", deliveryEpoch: 1, nextAttemptAt: Date.now() + 5000 });
    startExecution.mockResolvedValue({ status: "claimed", alreadyStarted: false, executionStartedAt: Date.now(), claimEpoch: 1, executionDeadline: Date.now() + 300000 });
    heartbeat.mockResolvedValue({ status: "claimed", leaseExpiresAt: Date.now() + 60000, claimExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000 });
    recoverClaim.mockResolvedValue({ status: "claimed", claimToken: "ct2", claimExpiresAt: Date.now() + 60000, claimRequestId: "r1", claimEpoch: 2, executionDeadline: Date.now() + 300000 });
  });

  it("1. Неверный секрет возвращает 403", async () => {
    const req = new Request("https://example.com/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" }, body: "{}" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(403);
  });

  it("2. Команда /start идёт через координатор и отправляет приветствие", async () => {
    acceptTask.mockResolvedValue({ status: "accepted", taskId: "telegram_1", leaseToken: "lt", attempt: 1, leaseExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000, claimEpoch: 0, executionStartedAt: null });
    claimExecution.mockResolvedValue({ status: "claimed", claimToken: "ct", claimExpiresAt: Date.now() + 60000, claimRequestId: "r1", claimEpoch: 1, executionDeadline: Date.now() + 300000 });
    commitResult.mockResolvedValue({ chatId: "123", updateId: 1, text: "Three Drots на связи!" });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 1, message: { from: { id: 123 }, text: "/start", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(acceptTask).toHaveBeenCalledWith(env, expect.objectContaining({ operation: "telegram_start", key: "1" }));
    expect(claimExecution).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalledWith(env, expect.objectContaining({
      operation: "telegram_start",
      responseData: expect.objectContaining({ text: expect.stringContaining("Three Drots на связи") }),
      historyRecord: expect.objectContaining({ model: "system" }),
    }));
    expect(global.fetch).toHaveBeenCalledWith("https://api.telegram.org/bottest_token/sendMessage", expect.objectContaining({ method: "POST" }));
  });

  it("2a. Повторный /start при legacy completed не пересылает приветствие вслепую", async () => {
    acceptTask.mockRejectedValue({ code: "INVALID_STATE_COMPLETED" });
    getStatus.mockResolvedValue({
      status: "completed",
      responseData: { text: "Three Drots на связи!" },
    });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 1, message: { from: { id: 123 }, text: "/start", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(getStatus).not.toHaveBeenCalled();
    expect(claimExecution).not.toHaveBeenCalled();
    expect(commitResult).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("3. Обычный текст вызывает координатор и отправляет ответ", async () => {
    acceptTask.mockResolvedValue({ status: "accepted", taskId: "t1", leaseToken: "lt", attempt: 1, leaseExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000, claimEpoch: 0, executionStartedAt: null });
    claimExecution.mockResolvedValue({ status: "claimed", claimToken: "ct", claimExpiresAt: Date.now() + 60000, claimRequestId: "r1", claimEpoch: 1, executionDeadline: Date.now() + 300000 });
    commitResult.mockResolvedValue({ ok: true });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 2, message: { from: { id: 123 }, text: "Привет", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);

    expect(acceptTask).toHaveBeenCalled();
    expect(claimExecution).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalled();
  });

  it("4. Legacy INVALID_STATE_COMPLETED не пересылает ответ вслепую", async () => {
    acceptTask.mockRejectedValue({ code: "INVALID_STATE_COMPLETED" });
    getStatus.mockResolvedValue({ status: "completed", responseData: { text: "Сохраненный ответ" } });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 3, message: { from: { id: 123 }, text: "Привет еще раз", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);

    expect(getStatus).not.toHaveBeenCalled();
    expect(claimExecution).not.toHaveBeenCalled();
    expect(commitResult).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it("5. Ошибка отправки Telegram уходит в outbox retry, webhook 200", async () => {
    acceptTask.mockResolvedValue({ status: "accepted", taskId: "t1", leaseToken: "lt", attempt: 1, leaseExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000, claimEpoch: 0, executionStartedAt: null });
    claimExecution.mockResolvedValue({ status: "claimed", claimToken: "ct", claimExpiresAt: Date.now() + 60000, claimRequestId: "r1", claimEpoch: 1, executionDeadline: Date.now() + 300000 });
    commitResult.mockResolvedValue({ ok: true });
    global.fetch = vi.fn().mockResolvedValue({ ok: false, status: 500, json: async () => ({ ok: false, error_code: 500 }) });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 4, message: { from: { id: 123 }, text: "Упади", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(markDeliveryFailed).toHaveBeenCalledWith(env, expect.objectContaining({ outcome: "unknown" }));
  });

  it("6. ALREADY_CLAIMED восстанавливает потерянный Claim и завершает задачу", async () => {
    acceptTask.mockResolvedValue({ status: "accepted", taskId: "t1", leaseToken: "lt", attempt: 1, leaseExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000, claimEpoch: 0, executionStartedAt: null });
    claimExecution.mockRejectedValue({ code: "ALREADY_CLAIMED" });
    getStatus.mockResolvedValue({ status: "processing" }); 

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 5, message: { from: { id: 123 }, text: "Дубль", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    
    expect(res.status).toBe(200);
    expect(recoverClaim).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalled();
  });

  it("7. ALREADY_CLAIMED + completed восстанавливает сохраненный ответ", async () => {
    acceptTask.mockResolvedValue({ status: "accepted", taskId: "t1", leaseToken: "lt", attempt: 1, leaseExpiresAt: Date.now() + 60000, executionDeadline: Date.now() + 300000, claimEpoch: 0, executionStartedAt: null });
    claimExecution.mockRejectedValue({ code: "ALREADY_CLAIMED" });
    getStatus.mockResolvedValue({ status: "completed", responseData: { text: "Уже сохраненный ответ" } });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 7, message: { from: { id: 123 }, text: "Проверка восстановления", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    
    expect(res.status).toBe(200);
    expect(recoverClaim).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/bottest_token/sendMessage",
      expect.objectContaining({ method: "POST" })
    );
  });
});
