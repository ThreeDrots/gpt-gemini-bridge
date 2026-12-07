import { describe, it, expect, vi, beforeEach } from "vitest";
import worker from "../src/worker.js";

describe("Telegram Worker Skeleton", () => {
  const env = {
    TELEGRAM_WEBHOOK_SECRET: "test_secret",
    TELEGRAM_BOT_TOKEN: "test_token",
  };

  const validHeaders = {
    "X-Telegram-Bot-Api-Secret-Token": "test_secret",
    "Content-Type": "application/json",
  };

  beforeEach(() => {
    vi.restoreAllMocks();
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true }),
    });
  });

  it("1. GET-запрос возвращает 405", async () => {
    const req = new Request("https://example.com", { method: "GET" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(405);
  });

  it("2. Запрос без секрета возвращает 401", async () => {
    const req = new Request("https://example.com", { method: "POST", body: "{}" });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(401);
  });

  it("3. Запрос с неправильным секретом возвращает 401", async () => {
    const req = new Request("https://example.com", {
      method: "POST",
      headers: { "X-Telegram-Bot-Api-Secret-Token": "wrong" },
      body: "{}"
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(401);
  });

  it("4. Некорректный JSON возвращает 400", async () => {
    const req = new Request("https://example.com", {
      method: "POST",
      headers: validHeaders,
      body: "{invalid"
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(400);
  });

  it("5. Команда /start отправляет сообщение", async () => {
    const req = new Request("https://example.com", {
      method: "POST",
      headers: validHeaders,
      body: JSON.stringify({ message: { text: "/start", chat: { id: 123 } } })
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(global.fetch).toHaveBeenCalledWith(
      "https://api.telegram.org/bottest_token/sendMessage",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("6. Команда /help игнорируется (200, но без отправки)", async () => {
    const req = new Request("https://example.com", {
      method: "POST",
      headers: validHeaders,
      body: JSON.stringify({ message: { text: "/help", chat: { id: 123 } } })
    });
    const res = await worker.fetch(req, env);
    expect(res.status).toBe(200);
    expect(global.fetch).not.toHaveBeenCalled();
  });
});
