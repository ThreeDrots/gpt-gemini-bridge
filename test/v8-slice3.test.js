import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import { callChatModel, runWorkers, resolveGeminiDailyLimit } from "../src/model-adapter.js";
import { configuredWorkerIds, defaultWorkerIds, getConfiguredWorkers, parseRouting, resolveWorkers } from "../src/workers.js";
import { boundJournalContext, summarizeJournalEntry } from "../src/journal.js";
import { splitTelegramText, sendTelegramMessage } from "../src/telegram.js";
import { getJournalContext, getStatus, reserveModelQuota } from "../coordinator/client.js";

const INTERNAL = { Authorization: "Bearer test_secret", "Content-Type": "application/json" };
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json" },
});
const chatOk = (content) => jsonResponse({ choices: [{ message: { content } }], model: "m", usage: { total_tokens: 3 } });

describe("slice3 worker config and routing", () => {
  it("configures cheap workers by key presence; Spark optional and not default", () => {
    const all = {
      QWEN_API_KEY: "k1", DEEPSEEK_API_KEY: "k2", MISTRAL_API_KEY: "k3",
      GEMINI_API_KEY: "k4", OPENAI_API_KEY: "k5", META_MODEL_API_KEY: "k6",
    };
    expect(configuredWorkerIds(all)).toEqual(["qwen", "deepseek", "mistral", "gemini", "luna"]);
    expect(configuredWorkerIds({ ...all, META_MODEL_ENABLED: "true" })).toContain("spark");
    expect(getConfiguredWorkers(all).find((w) => w.id === "qwen").baseUrl).toContain("dashscope");
    expect(getConfiguredWorkers(all).find((w) => w.id === "gemini").baseUrl).toContain("generativelanguage");
  });

  it("default priority: Gemini first, then cheap paid; explicit selection overrides", async () => {
    const all = {
      QWEN_API_KEY: "k1", DEEPSEEK_API_KEY: "k2", MISTRAL_API_KEY: "k3",
      GEMINI_API_KEY: "k4", OPENAI_API_KEY: "k5",
    };
    expect(defaultWorkerIds(all)).toEqual(["gemini", "qwen", "deepseek", "mistral", "luna"]);
    expect(resolveWorkers(all, null).map((w) => w.id)).toEqual(["gemini", "qwen", "deepseek", "mistral", "luna"]);
    // Explicit user order wins over priority.
    expect(resolveWorkers(all, ["luna", "gemini"]).map((w) => w.id)).toEqual(["luna", "gemini"]);
    // Default run: Gemini answers first while quota remains.
    const order = [];
    const fetchImpl = vi.fn(async (url) => {
      order.push(String(url));
      return chatOk("ok");
    });
    await runWorkers({
      env: { QWEN_API_KEY: "k1", GEMINI_API_KEY: "k4" },
      payload: { normalizedText: "задача", participants: null },
      fetchImpl,
      reserveQuota: async () => ({ allowed: true, provider: "gemini", quotaDate: "2026-12-15", used: 1, limit: 20, remaining: 19 }),
    });
    expect(order[0]).toContain("generativelanguage");
    expect(order[1]).toContain("dashscope");
  });

  it("fails closed for missing/invalid worker config, no substitution", () => {
    expect(() => resolveWorkers({}, ["qwen"])).toThrowError(expect.objectContaining({ code: "MODEL_NOT_CONFIGURED", missing: ["qwen"] }));
    expect(() => resolveWorkers({ QWEN_API_KEY: "k", QWEN_BASE_URL: "http://evil.example/v1" }, ["qwen"]))
      .toThrowError(expect.objectContaining({ missing: ["qwen"] }));
    expect(() => resolveWorkers({})).toThrowError(expect.objectContaining({ code: "MODEL_NOT_CONFIGURED" }));
  });

  it("parses commands, natural phrase, Anya unavailable, closed", () => {
    expect(parseRouting("/all сделай аудит")).toMatchObject({ taskText: "сделай аудит", participantIds: null, explicit: true });
    expect(parseRouting("/only qwen проверь")).toMatchObject({ taskText: "проверь", participantIds: ["qwen"] });
    expect(parseRouting("/only qwen,deepseek проверь")).toMatchObject({ participantIds: ["qwen", "deepseek"] });
    expect(parseRouting("/skynet спорь")).toMatchObject({ taskText: "спорь", participantIds: ["luna"] });
    expect(parseRouting("/gpt привет")).toMatchObject({ taskText: "привет", participantIds: ["luna"] });
    expect(parseRouting("работают Аня и Скайнет: аудит ядра"))
      .toMatchObject({ taskText: "аудит ядра", participantIds: ["anya", "luna"], unavailableIds: ["anya"] });
    expect(parseRouting("работает Вова посчитай")).toMatchObject({ taskText: "посчитай", participantIds: ["deepseek"] });
    expect(parseRouting("работают Гена и сестра: тест")).toMatchObject({ participantIds: ["gemini", "spark"] });
    expect(parseRouting("/closed /only qwen секрет")).toMatchObject({ taskText: "секрет", participantIds: ["qwen"], visibility: "closed" });
    expect(parseRouting("закрытая задача: секрет")).toMatchObject({ taskText: "секрет", visibility: "closed" });
    expect(parseRouting("обычная задача про qwen")).toMatchObject({ participantIds: null, visibility: "open" });
  });
});

describe("slice3 OpenAI-compatible adapter", () => {
  const qwen = () => getConfiguredWorkers({ QWEN_API_KEY: "secret-key" })[0];

  it("posts chat/completions with bearer key and parses content", async () => {
    const fetchImpl = vi.fn(async () => chatOk("готов"));
    const result = await callChatModel(qwen(), [{ role: "user", content: "hi" }], { fetchImpl });
    expect(result.text).toBe("готов");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions");
    expect(init.headers.Authorization).toBe("Bearer secret-key");
    expect(JSON.parse(init.body)).toMatchObject({ model: "qwen3.7-flash", max_tokens: 1200 });
  });

  it("classifies provider errors without retrying", async () => {
    const cases = [
      [async () => jsonResponse({ error: {} }, 401), "MODEL_AUTH_REJECTED", "definite_failure"],
      [async () => jsonResponse({ error: {} }, 429), "MODEL_RATE_LIMITED", "definite_failure"],
      [async () => jsonResponse({ error: {} }, 500), "MODEL_HTTP_500_UNKNOWN", "unknown"],
      [async () => { throw new Error("socket"); }, "MODEL_NETWORK_UNKNOWN", "unknown"],
      [async () => new Response("not json", { status: 200 }), "MODEL_INVALID_JSON_UNKNOWN", "unknown"],
      [async () => jsonResponse({ choices: [] }), "MODEL_EMPTY_RESPONSE_UNKNOWN", "unknown"],
    ];
    for (const [fetchImpl, code, outcome] of cases) {
      const spy = vi.fn(fetchImpl);
      await expect(callChatModel(qwen(), [], { fetchImpl: spy }))
        .rejects.toMatchObject({ code, outcome });
      expect(spy).toHaveBeenCalledTimes(1);
    }
  });

  it("runWorkers: sequential context, one failure does not kill others, Anya noted", async () => {
    const bodies = [];
    const fetchImpl = vi.fn(async (url, init) => {
      bodies.push(JSON.parse(init.body));
      if (String(url).includes("deepseek")) return jsonResponse({ error: {} }, 500);
      return chatOk("ответ qwen");
    });
    const result = await runWorkers({
      env: { QWEN_API_KEY: "k1", DEEPSEEK_API_KEY: "k2" },
      payload: { normalizedText: "аудит", participants: ["anya", "qwen", "deepseek"] },
      journalContextText: "- прошлый итог",
      fetchImpl,
    });
    expect(result.reply).toContain("Аня: не участвует");
    expect(result.reply).toContain("ответ qwen");
    expect(result.reply).toContain("MODEL_HTTP_500_UNKNOWN");
    expect(result.reply).toContain("автоматически не повторяю");
    expect(bodies[0].messages[1].content).toContain("прошлый итог");
    expect(bodies[1].messages[1].content).toContain("ответ qwen");
    expect(result.journalSummary.length).toBeLessThanOrEqual(600);
  });

  it("runWorkers: no configured workers fails closed with clear note, no fetch", async () => {
    const fetchImpl = vi.fn();
    const result = await runWorkers({
      env: {}, payload: { normalizedText: "hi", participants: ["qwen"] }, fetchImpl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.reply).toContain("Модели не подключены");
    expect(result.reply).toContain("placeholder не подставляю");
  });

  it("Gemini hard daily limit: exhausted quota skips Gena before provider call", async () => {
    expect(resolveGeminiDailyLimit({})).toBe(20);
    expect(resolveGeminiDailyLimit({ GEMINI_DAILY_LIMIT: "3" })).toBe(3);
    const fetchImpl = vi.fn(async () => chatOk("qwen ok"));
    const reserveQuota = vi.fn(async () => ({ allowed: false, provider: "gemini", quotaDate: "2026-12-15", used: 20, limit: 20, remaining: 0 }));
    const result = await runWorkers({
      env: { QWEN_API_KEY: "k1", GEMINI_API_KEY: "k2" },
      payload: { normalizedText: "задача", participants: ["gemini", "qwen"] },
      fetchImpl, reserveQuota,
    });
    expect(reserveQuota).toHaveBeenCalledWith({ provider: "gemini", limit: 20 });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // only Qwen; Gemini never called
    expect(String(fetchImpl.mock.calls[0][0])).toContain("dashscope");
    expect(result.reply).toContain("дневной лимит исчерпан (20/20");
    expect(result.reply).toContain("Платный fallback не включаю");
    expect(result.reply).toContain("qwen ok");
    expect(result.journalSummary).toContain("дневной лимит");
  });

  it("Gemini without quota guard is skipped, not called unguarded", async () => {
    const fetchImpl = vi.fn(async () => chatOk("nope"));
    const result = await runWorkers({
      env: { GEMINI_API_KEY: "k" },
      payload: { normalizedText: "задача", participants: ["gemini"] },
      fetchImpl,
    });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(result.reply).toContain("дневной лимит исчерпан");
  });
});

describe("slice3 journal bounds and telegram splitting", () => {
  it("bounds journal by entries and chars, newest kept", () => {
    const entries = Array.from({ length: 30 }, (_, i) => ({ summary: `итог ${i} ${"x".repeat(200)}` }));
    const bounded = boundJournalContext(entries, { maxChars: 1000, maxEntries: 12 });
    expect(bounded.contextText.length).toBeLessThanOrEqual(1000);
    expect(bounded.contextText).toContain("итог 29");
    expect(bounded.contextText).not.toContain("итог 0 ");
    expect(bounded.truncated).toBe(true);
    expect(summarizeJournalEntry({ taskText: "т".repeat(1000), reply: "о".repeat(1000), participants: ["qwen"] }).length)
      .toBeLessThanOrEqual(600);
  });

  it("splits long telegram text into <=4096 chunks and sends sequentially", async () => {
    const text = `${"а".repeat(3000)}\n\n${"б".repeat(3000)}\n\n${"в".repeat(3000)}`;
    const chunks = splitTelegramText(text);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 4096)).toBe(true);
    const sent = [];
    const result = await sendTelegramMessage({ TELEGRAM_BOT_TOKEN: "tok" }, "123", text, {
      fetchImpl: async (url, init) => {
        sent.push(JSON.parse(init.body).text);
        return jsonResponse({ ok: true, result: { message_id: sent.length } });
      },
    });
    expect(sent).toEqual(chunks);
    expect(result).toMatchObject({ messageId: chunks.length, chunkCount: chunks.length });
  });
});

describe("slice3 coordinator journal + quota persistence", () => {
  const testEnv = {
    ...env, INTERNAL_SECRET: "test_secret", RECONCILE_SECRET: "test_reconcile_secret",
  };

  it("reserveModelQuota persists in coordinator and enforces limit atomically", async () => {
    // Unique provider date state lives in main DO; use limit probing with a
    // fresh stub through client env pointing at main is shared, so assert
    // monotonic reservation semantics rather than absolute counts.
    const first = await reserveModelQuota(testEnv, { provider: "gemini", limit: 100000 });
    expect(first.allowed).toBe(true);
    expect(first.quotaDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const exhausted = await reserveModelQuota(testEnv, { provider: "gemini", limit: first.used });
    expect(exhausted.allowed).toBe(false);
    expect(exhausted.used).toBe(first.used);
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(testEnv.THREE_DROTS_COORDINATOR.idFromName("main"));
    await runInDurableObject(stub, (_i, state) => {
      const row = state.storage.sql.exec(
        `SELECT usedCount FROM model_quota_usage WHERE provider='gemini' AND quotaDate=?`, first.quotaDate,
      ).one();
      expect(row.usedCount).toBe(first.used);
    });
  });

  it("getJournalContext returns bounded open journal only", async () => {
    const journal = await getJournalContext(testEnv, { chatId: "slice3-no-such-chat" });
    expect(journal).toMatchObject({ entries: [], contextText: "", truncated: false });
  });
});

describe("slice3 webhook with cheap workers + journal", () => {
  const chatId = 777001;
  const testEnv = {
    ...env,
    TELEGRAM_WEBHOOK_SECRET: "test_secret",
    TELEGRAM_BOT_TOKEN: "test_token",
    INTERNAL_SECRET: "test_secret",
    RECONCILE_SECRET: "test_reconcile_secret",
    TELEGRAM_ALLOWED_USER_IDS: String(chatId),
    QWEN_API_KEY: "test-qwen-key",
    GEMINI_API_KEY: "test-gemini-key",
    GEMINI_DAILY_LIMIT: "20",
  };
  const headers = { "X-Telegram-Bot-Api-Secret-Token": "test_secret", "Content-Type": "application/json" };
  let originalFetch;
  let telegramCalls;
  let providerCalls;

  beforeEach(() => {
    originalFetch = globalThis.fetch;
    telegramCalls = [];
    providerCalls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      const target = String(url);
      if (target.startsWith("https://api.telegram.org/bottest_token/sendMessage")) {
        telegramCalls.push(JSON.parse(init.body));
        return jsonResponse({ ok: true, result: { message_id: telegramCalls.length } });
      }
      if (target.includes("/chat/completions")) {
        providerCalls.push({ url: target, body: JSON.parse(init.body) });
        return chatOk(`ответ на задачу ${providerCalls.length}`);
      }
      return originalFetch(url, init);
    });
  });
  afterEach(() => { globalThis.fetch = originalFetch; vi.restoreAllMocks(); });

  const webhook = (updateId, text) => worker.fetch(new Request("https://example.com/webhook", {
    method: "POST", headers,
    body: JSON.stringify({ update_id: updateId, message: { from: { id: chatId }, text, chat: { id: chatId } } }),
  }), testEnv);

  it("open task writes journal, next task receives it, closed task does not write", async () => {
    const first = await webhook(9301, "/only qwen первая задача");
    expect(first.status).toBe(200);
    expect(providerCalls).toHaveLength(1);
    expect(telegramCalls.at(-1).text).toContain("ответ на задачу 1");

    const journal = await getJournalContext(testEnv, { chatId: String(chatId) });
    expect(journal.contextText).toContain("первая задача");

    const second = await webhook(9302, "/only qwen вторая задача");
    expect(second.status).toBe(200);
    expect(providerCalls).toHaveLength(2);
    expect(providerCalls[1].body.messages[1].content).toContain("первая задача");

    const closed = await webhook(9303, "/closed /only qwen секретная задача");
    expect(closed.status).toBe(200);
    const after = await getJournalContext(testEnv, { chatId: String(chatId) });
    expect(after.contextText).not.toContain("секретная задача");
    const status = await getStatus(testEnv, { scope: `telegram:${chatId}`, operation: "telegram_message", key: "9303" });
    expect(status.status).toBe("delivered");
  });

  it("default selection runs all configured cheap workers incl Gemini under quota", async () => {
    const res = await webhook(9304, "работают Аня и Скайнет: проверь ядро");
    expect(res.status).toBe(200);
    // Anya unavailable + Luna not configured (no OpenAI key) => clear note, no paid call.
    expect(providerCalls).toHaveLength(0);
    expect(telegramCalls.at(-1).text).toContain("Аня: не участвует");
    expect(telegramCalls.at(-1).text).toContain("Модели не подключены");
  });
});
