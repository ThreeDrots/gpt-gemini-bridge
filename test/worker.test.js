import { describe, it, expect, vi, beforeEach } from "vitest";
import worker from "../src/worker.js";

vi.mock("../coordinator/client.js", () => ({
  createTask: vi.fn(),
  claimExecution: vi.fn(),
  commitResult: vi.fn(),
  getStatus: vi.fn(),
}));

import { createTask, claimExecution, commitResult, getStatus } from "../coordinator/client.js";

describe("Telegram Worker V2 (with Coordinator)", () => {
  const env = { TELEGRAM_WEBHOOK_SECRET: "test_secret", TELEGRAM_BOT_TOKEN: "test_token" };
  const validHeaders = { "X-Telegram-Bot-Api-Secret-Token": "test_secret", "Content-Type": "application/json" };

  beforeEach(() => {
    vi.resetAllMocks();
    global.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ ok: true }) });
  });

  it("1. Неверный секрет возвращает 403", async () => {
    const req = new Request("https://example.com/webhook", { method: "POST", headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" }, body: "{}" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(403);
  });

  it("2. Команда /start идёт через координатор и отправляет приветствие", async () => {
    createTask.mockResolvedValue({ taskId: "telegram_1", leaseToken: "lt", attempt: 1 });
    claimExecution.mockResolvedValue({ claimToken: "ct" });
    commitResult.mockResolvedValue({ chatId: "123", updateId: 1, text: "Three Drots на связи! 🥔\n\nПока я умею принимать сообщения и сохранять ответы." });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 1, message: { text: "/start", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(createTask).toHaveBeenCalledWith(env, expect.objectContaining({ operation: "telegram_start", key: "1" }));
    expect(claimExecution).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalledWith(env, expect.objectContaining({
      operation: "telegram_start",
      responseData: expect.objectContaining({ text: expect.stringContaining("Three Drots на связи") }),
      historyRecord: expect.objectContaining({ model: "system" }),
    }));
    expect(global.fetch).toHaveBeenCalledWith("https://api.telegram.org/bottest_token/sendMessage", expect.objectContaining({ method: "POST" }));
  });

  it("2a. Повторный /start восстанавливает сохранённое приветствие через дедупликацию", async () => {
    createTask.mockRejectedValue({ code: "INVALID_STATE_COMPLETED" });
    getStatus.mockResolvedValue({
      status: "completed",
      responseData: { text: "Three Drots на связи! 🥔\n\nПока я умею принимать сообщения и сохранять ответы." },
    });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 1, message: { text: "/start", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(getStatus).toHaveBeenCalledWith(env, { scope: "telegram:123", operation: "telegram_start", key: "1" });
    expect(claimExecution).not.toHaveBeenCalled();
    expect(commitResult).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/bottest_token/sendMessage",
      expect.objectContaining({ body: expect.stringContaining("Three Drots на связи") }),
    );
  });

  it("3. Обычный текст вызывает координатор и отправляет ответ", async () => {
    createTask.mockResolvedValue({ taskId: "t1", leaseToken: "lt", attempt: 1 });
    claimExecution.mockResolvedValue({ claimToken: "ct" });
    commitResult.mockResolvedValue({ ok: true });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 2, message: { text: "Привет", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);

    expect(createTask).toHaveBeenCalled();
    expect(claimExecution).toHaveBeenCalled();
    expect(commitResult).toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalled();
  });

  it("4. Восстановление ответа после INVALID_STATE_COMPLETED", async () => {
    createTask.mockRejectedValue({ code: "INVALID_STATE_COMPLETED" });
    getStatus.mockResolvedValue({ status: "completed", responseData: { text: "Сохраненный ответ" } });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 3, message: { text: "Привет еще раз", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);

    expect(getStatus).toHaveBeenCalled();
    expect(claimExecution).not.toHaveBeenCalled();
    expect(commitResult).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/bottest_token/sendMessage",
      expect.objectContaining({ body: expect.stringContaining("Сохраненный ответ") })
    );
  });

  it("5. Ошибка отправки Telegram возвращает 500 (чтобы Телеграм повторил)", async () => {
    createTask.mockResolvedValue({ taskId: "t1", leaseToken: "lt", attempt: 1 });
    claimExecution.mockResolvedValue({ claimToken: "ct" });
    commitResult.mockResolvedValue({ ok: true });
    global.fetch = vi.fn().mockResolvedValue({ ok: false, json: async () => ({ ok: false }) });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 4, message: { text: "Упади", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(500);
  });

  it("6. ALREADY_CLAIMED + processing возвращает 500, чтобы Телеграм подождал", async () => {
    createTask.mockResolvedValue({ taskId: "t1", leaseToken: "lt", attempt: 1 });
    claimExecution.mockRejectedValue({ code: "ALREADY_CLAIMED" });
    getStatus.mockResolvedValue({ status: "processing" }); 

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 5, message: { text: "Дубль", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    
    expect(res.status).toBe(500);
    expect(commitResult).not.toHaveBeenCalled();
  });

  it("7. ALREADY_CLAIMED + completed восстанавливает сохраненный ответ", async () => {
    createTask.mockResolvedValue({ taskId: "t1", leaseToken: "lt", attempt: 1 });
    claimExecution.mockRejectedValue({ code: "ALREADY_CLAIMED" });
    getStatus.mockResolvedValue({ status: "completed", responseData: { text: "Уже сохраненный ответ" } });

    const req = new Request("https://example.com/webhook", { method: "POST", headers: validHeaders, body: JSON.stringify({ update_id: 7, message: { text: "Проверка восстановления", chat: { id: 123 } } }) });
    const res = await worker.fetch(req, env);
    
    expect(res.status).toBe(200);
    expect(getStatus).toHaveBeenCalled();
    expect(commitResult).not.toHaveBeenCalled();
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/bottest_token/sendMessage",
      expect.objectContaining({ body: expect.stringContaining("Уже сохраненный ответ") })
    );
  });
});
