import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker, { ThreeDrotsCoordinator } from "../src/worker.js";
import { getStatus } from "../coordinator/client.js";

describe("Integration V21: Worker + Client + ThreeDrotsCoordinator", () => {
  const botToken = "test_token";
  const testEnv = {
    ...env,
    TELEGRAM_WEBHOOK_SECRET: "test_secret",
    TELEGRAM_BOT_TOKEN: botToken,
    INTERNAL_SECRET: "test_secret",
    RECONCILE_SECRET: "test_reconcile_secret",
    TELEGRAM_ALLOWED_USER_IDS: "123456",
    QWEN_API_KEY: "test-qwen-key",
  };

  const validHeaders = {
    "X-Telegram-Bot-Api-Secret-Token": "test_secret",
    "Content-Type": "application/json",
  };

  let originalFetch;
  let telegramCalls;
  const expectedReplyText = "[AI Router] Ответ на: Привет из интеграционного теста";

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    telegramCalls = [];

    // Мокаем только запросы к Telegram, координатор работает по-настоящему
    globalThis.fetch = vi.fn(async (url, init) => {
      const targetUrl = typeof url === "string" ? url : url?.url || "";
      if (targetUrl.startsWith(`https://api.telegram.org/bot${botToken}/sendMessage`)) {
        telegramCalls.push({ url: targetUrl, init });
        return new Response(JSON.stringify({ ok: true, result: { message_id: telegramCalls.length } }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (targetUrl.includes("/chat/completions")) {
        return new Response(JSON.stringify({ choices: [{ message: { content: expectedReplyText } }] }), {
          status: 200, headers: { "Content-Type": "application/json" },
        });
      }
      if (typeof originalFetch === "function") {
        return originalFetch(url, init);
      }
      throw new Error(`Unexpected fetch call: ${targetUrl}`);
    });
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("создаёт задачу, сохраняет результат в DO и восстанавливает его при повторном update_id", async () => {
    const chatId = 123456;
    const updateId = 9001;
    const userText = "Привет из интеграционного теста";
    const expectedReply = `[AI Router] Ответ на: ${userText}`;

    const makeWebhookRequest = () =>
      new Request("https://example.com/webhook", {
        method: "POST",
        headers: validHeaders,
        body: JSON.stringify({
          update_id: updateId,
          message: {
            message_id: 1,
            from: { id: chatId },
            text: userText,
            chat: { id: chatId, type: "private" },
          },
        }),
      });

    // 1. Первый вызов: создание, захват, коммит результата и отправка в Telegram
    const firstRes = await worker.fetch(makeWebhookRequest(), testEnv);
    expect(firstRes.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);

    const firstBody = JSON.parse(telegramCalls[0].init.body);
    expect(String(firstBody.chat_id)).toBe(String(chatId));
    expect(firstBody.text).toBe(expectedReply);

    // 2. Проверка состояния в реальном Durable Object через runInDurableObject
    const id = testEnv.THREE_DROTS_COORDINATOR.idFromName("main");
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(id);

    await runInDurableObject(stub, async (instance, state) => {
      expect(instance).toBeInstanceOf(ThreeDrotsCoordinator);
      if (state?.storage?.sql) {
        const tables = [...state.storage.sql.exec("SELECT name FROM sqlite_master WHERE type='table'")];
        expect(tables.length).toBeGreaterThan(0);
      }
    });

    // 3. Проверяем статус через client.js
    const statusAfterFirst = await getStatus(testEnv, {
      scope: `telegram:${chatId}`,
      operation: "telegram_message",
      key: String(updateId),
    });
    expect(statusAfterFirst?.status).toBe("delivered");
    expect(statusAfterFirst?.responseData?.text).toBe(expectedReply);

    // 4. Повторная доставка того же update_id: delivered не пересылается
    const secondRes = await worker.fetch(makeWebhookRequest(), testEnv);
    expect(secondRes.status).toBe(200);
    expect(telegramCalls).toHaveLength(1);
  });
});
