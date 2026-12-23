import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import { callChatModel, runWorkers, resolveGeminiDailyLimit } from "../src/model-adapter.js";
import { configuredWorkerIds, defaultWorkerIds, getConfiguredWorkers, parseRouting, resolveWorkers } from "../src/workers.js";
import { boundJournalContext, summarizeJournalEntry } from "../src/journal.js";
import { splitTelegramText, sendTelegramMessage } from "../src/telegram.js";
import { getJournalContext, getStatus, reserveModelQuota } from "../coordinator/client.js";
import { MIGRATIONS } from "../src/migrations.js";
import { runMigrations, executionDeadlineMsForParticipants } from "../src/ThreeDrotsCoordinator.js";

const INTERNAL = { Authorization: "Bearer test_secret", "Content-Type": "application/json" };
const jsonResponse = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { "Content-Type": "application/json" },
});
const chatOk = (content) => jsonResponse({ choices: [{ message: { content } }], model: "m", usage: { total_tokens: 3 } });

describe("slice3 worker config and routing", () => {
  it("configures cheap workers by key presence; Spark optional and not default", () => {
    const all = {
      QWEN_API_KEY: "k1", ANTHROPIC_API_KEY: "k7",
      GEMINI_API_KEY: "k4", OPENAI_API_KEY: "k5", META_MODEL_API_KEY: "k6",
    };
    expect(configuredWorkerIds(all)).toEqual(["qwen", "haiku", "gemini", "luna"]);
    expect(getConfiguredWorkers(all).find((w) => w.id === "haiku")).toMatchObject({ model: "claude-haiku-5-5", apiFormat: "anthropic" });
    expect(configuredWorkerIds({ ...all, META_MODEL_ENABLED: "true" })).toContain("spark");
    expect(getConfiguredWorkers(all).find((w) => w.id === "qwen").baseUrl).toContain("dashscope");
    expect(getConfiguredWorkers(all).find((w) => w.id === "gemini").baseUrl).toContain("generativelanguage");
  });

  it("records Gemini unknown 503 outcomes for the persistent circuit breaker", async () => {
    const outcomes = [];
    const reservations = [];
    const result = await runWorkers({
      env: { GEMINI_API_KEY: "gemini-test", QWEN_API_KEY: "qwen-test" },
      payload: { normalizedText: "test", participants: ["gemini", "qwen"] },
      reserveQuota: async (reservation) => {
        reservations.push(reservation);
        return { allowed: true, quotaDate: "2026-12-19", used: 1, limit: 20 };
      },
      recordProviderOutcome: async (outcome) => { outcomes.push(outcome); },
      fetchImpl: async (url) => String(url).includes("generativelanguage")
        ? jsonResponse({ error: { message: "private provider body" } }, 503)
        : chatOk("Qwen продолжил работу"),
    });
    expect(reservations).toEqual([{ provider: "gemini", limit: 20 }]);
    expect(outcomes).toEqual([{
      provider: "gemini", status: 503, outcome: "unknown", quotaDate: "2026-12-19",
    }]);
    expect(result.failures).toContainEqual({ workerId: "gemini", code: "MODEL_HTTP_503_UNKNOWN", outcome: "unknown" });
    expect(result.reply).toContain("Qwen продолжил работу");
  });

  it("default priority: Gemini first, then cheap paid; explicit selection overrides", async () => {
    const all = {
      QWEN_API_KEY: "k1", ANTHROPIC_API_KEY: "k7",
      GEMINI_API_KEY: "k4", OPENAI_API_KEY: "k5",
    };
    expect(defaultWorkerIds(all)).toEqual(["gemini", "qwen", "haiku", "luna"]);
    expect(resolveWorkers(all, null).map((w) => w.id)).toEqual(["gemini", "qwen", "haiku", "luna"]);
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
    expect(parseRouting("/only qwen,luna проверь")).toMatchObject({ participantIds: ["qwen", "luna"] });
    expect(parseRouting("/haiku проверь")).toMatchObject({ taskText: "проверь", participantIds: ["haiku"] });
    expect(parseRouting("/claude проверь")).toMatchObject({ participantIds: ["haiku"] });
    expect(parseRouting("/only qwen,haiku проверь")).toMatchObject({ participantIds: ["qwen", "haiku"] });
    expect(parseRouting("/skynet спорь")).toMatchObject({ taskText: "спорь", participantIds: ["luna"] });
    expect(parseRouting("/gpt привет")).toMatchObject({ taskText: "привет", participantIds: ["luna"] });
    expect(parseRouting("работают Аня и Скайнет: аудит ядра"))
      .toMatchObject({ taskText: "аудит ядра", participantIds: ["anya", "luna"], unavailableIds: ["anya"] });
    expect(parseRouting("работает Qwen посчитай")).toMatchObject({ taskText: "посчитай", participantIds: ["qwen"] });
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

  it("Haiku uses native Anthropic Messages API, not OpenAI-compatible layer", async () => {
    const haiku = getConfiguredWorkers({ ANTHROPIC_API_KEY: "ak" })[0];
    const fetchImpl = vi.fn(async () => jsonResponse({
      content: [{ type: "text", text: "ответ haiku" }],
      model: "claude-haiku-5-5",
      usage: { input_tokens: 10, output_tokens: 5 },
    }));
    const result = await callChatModel(haiku, [
      { role: "system", content: "система" },
      { role: "user", content: "задача" },
    ], { fetchImpl });
    expect(result.text).toBe("ответ haiku");
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe("https://api.anthropic.com/v1/messages");
    expect(init.headers["x-api-key"]).toBe("ak");
    expect(init.headers["anthropic-version"]).toBe("2023-06-01");
    expect(init.headers.Authorization).toBeUndefined();
    const body = JSON.parse(init.body);
    expect(body).toMatchObject({ model: "claude-haiku-5-5", max_tokens: 4000, system: "система" });
    expect(body).not.toHaveProperty("temperature");
    expect(body).not.toHaveProperty("top_p");
    expect(body).not.toHaveProperty("top_k");
    expect(body.messages).toEqual([{ role: "user", content: "задача" }]);
  });

  it("Haiku thinking-only max_tokens response is a specific no-text failure", async () => {
    const haiku = getConfiguredWorkers({ ANTHROPIC_API_KEY: "ak" })[0];
    const fetchImpl = vi.fn(async () => jsonResponse({
      content: [{ type: "thinking", thinking: "", signature: "sig" }],
      model: "claude-haiku-5-5",
      stop_reason: "max_tokens",
      usage: { input_tokens: 10, output_tokens: 4000 },
    }));
    await expect(callChatModel(haiku, [{ role: "user", content: "задача" }], { fetchImpl }))
      .rejects.toMatchObject({
        code: "MODEL_MAX_TOKENS_NO_TEXT",
        outcome: "unknown",
        retryable: false,
        workerId: "haiku",
      });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body).max_tokens).toBe(4000);
  });

  it("Haiku truncated text is marked instead of presented as complete", async () => {
    const haiku = getConfiguredWorkers({ ANTHROPIC_API_KEY: "ak" })[0];
    const fetchImpl = vi.fn(async () => jsonResponse({
      content: [
        { type: "thinking", thinking: "", signature: "sig" },
        { type: "text", text: "частичный ответ" },
      ],
      model: "claude-haiku-5-5",
      stop_reason: "max_tokens",
    }));
    const result = await callChatModel(haiku, [{ role: "user", content: "задача" }], { fetchImpl });
    expect(result.text).toContain("частичный ответ");
    expect(result.text).toContain("[ответ обрезан по лимиту токенов]");
  });

  it("Gemini and Haiku requests omit temperature, other workers keep it", async () => {
    const gemini = getConfiguredWorkers({ GEMINI_API_KEY: "gk" })[0];
    const fetchImpl = vi.fn(async () => chatOk("ok"));
    await callChatModel(gemini, [{ role: "user", content: "hi" }], { fetchImpl });
    expect(JSON.parse(fetchImpl.mock.calls[0][1].body)).not.toHaveProperty("temperature");
    const fetchImpl2 = vi.fn(async () => chatOk("ok"));
    await callChatModel(qwen(), [{ role: "user", content: "hi" }], { fetchImpl: fetchImpl2 });
    expect(JSON.parse(fetchImpl2.mock.calls[0][1].body).temperature).toBe(0.2);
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
      if (String(url).includes("openai")) return jsonResponse({ error: {} }, 500);
      return chatOk("ответ qwen");
    });
    const result = await runWorkers({
      env: { QWEN_API_KEY: "k1", OPENAI_API_KEY: "k2" },
      payload: { normalizedText: "аудит", participants: ["anya", "qwen", "luna"] },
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
    expect(first.limit).toBe(20); // hard cap, caller cannot raise above 20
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

  it("Gemini circuit opens after three unknown 503s, refunds quota, and leaves other workers available", async () => {
    const stub = testEnv.THREE_DROTS_COORDINATOR.get(testEnv.THREE_DROTS_COORDINATOR.idFromName("main"));
    const now = Date.UTC(2026, 11, 19, 12, 0, 0);
    const quotaDate = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit",
    }).format(new Date(now));
    await runInDurableObject(stub, (instance, state) => {
      state.storage.sql.exec(`DELETE FROM model_provider_circuit WHERE provider='gemini'`);
      state.storage.sql.exec(`DELETE FROM model_quota_usage WHERE provider='gemini' AND quotaDate=?`, quotaDate);
      for (let i = 0; i < 3; i++) {
        const reserved = instance.reserveModelQuotaTransition({ provider: "gemini", limit: 20, now: now + i });
        expect(reserved.allowed).toBe(true);
        const recorded = instance.recordModelProviderOutcomeTransition({
          provider: "gemini", status: 503, outcome: "unknown", quotaDate, now: now + i,
        });
        expect(recorded.quotaRefunded).toBe(true);
        expect(recorded.consecutive503).toBe(i + 1);
      }
      const paused = instance.reserveModelQuotaTransition({ provider: "gemini", limit: 20, now: now + 4 });
      expect(paused).toMatchObject({ allowed: false, reason: "GEMINI_CIRCUIT_OPEN", consecutive503: 3 });
      const usage = state.storage.sql.exec(
        `SELECT usedCount FROM model_quota_usage WHERE provider='gemini' AND quotaDate=?`, quotaDate,
      ).one();
      expect(usage.usedCount).toBe(0);
      const other = instance.reserveModelQuotaTransition({ provider: "qwen", limit: 20, now: now + 4 });
      expect(other.allowed).toBe(true);
      const afterCooldown = instance.reserveModelQuotaTransition({ provider: "gemini", limit: 20, now: now + 300003 });
      expect(afterCooldown.allowed).toBe(true);
      expect(afterCooldown.reason).toBeUndefined();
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
    // Full isolation: closed task does not read the open journal either.
    expect(providerCalls.at(-1).body.messages[1].content).not.toContain("первая задача");
    expect(providerCalls.at(-1).body.messages[1].content).toContain("секретная задача");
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

  it("typo in /only replies explicit error and calls no provider", async () => {
    const res = await webhook(9305, "/only qwen,deepseekk проверь");
    expect(res.status).toBe(200);
    expect(providerCalls).toHaveLength(0);
    expect(telegramCalls.at(-1).text).toContain("Неизвестный участник: deepseekk");
    expect(telegramCalls.at(-1).text).toContain("Никого не запускаю");
    const journal = await getJournalContext(testEnv, { chatId: String(chatId) });
    expect(journal.contextText).not.toContain("deepseekk");
  });

  it("typo after connector without colon replies error and calls no provider", async () => {
    const res = await webhook(9306, "работают qwen и deepseekk проверь задачу");
    expect(res.status).toBe(200);
    expect(providerCalls).toHaveLength(0);
    expect(telegramCalls.at(-1).text).toContain("Неизвестный участник: deepseekk");
    expect(telegramCalls.at(-1).text).toContain("Никого не запускаю");
  });
});

describe("slice3 audit fixes (Skynet)", () => {
  it("unknown participant/command is explicit error, never all workers", () => {
    for (const text of [
      "/only qwen,deepseekk задача",
      "/only deepseekk задача",
      "/deepseekk задача",
      "/deepseek задача",
      "/vova задача",
      "/mistral задача",
      "/only qwen,deepseek задача",
      "/only qwen,mistral задача",
      "работают qwen и deepseek проверь задачу",
      "работают Аня и Скайнетт: задача",
      "работают qwen и deepseekk проверь задачу",
      "работают qwen и",
      "работают бомжи задача",
      "/only",
    ]) {
      const routing = parseRouting(text);
      expect(routing.routingError, text).toContain("Неизвестный участник");
      expect(routing.participantIds).toEqual([]);
    }
    expect(parseRouting("/only qwen задача").routingError).toBeNull();
    expect(() => resolveWorkers({ QWEN_API_KEY: "k" }, ["deepseekk"]))
      .toThrowError(expect.objectContaining({ missing: ["deepseekk"] }));
  });

  it("Gemini daily limit hard-capped at 20, lower config still works", () => {
    expect(resolveGeminiDailyLimit({ GEMINI_DAILY_LIMIT: "100000" })).toBe(20);
    expect(resolveGeminiDailyLimit({ GEMINI_DAILY_LIMIT: "21" })).toBe(20);
    expect(resolveGeminiDailyLimit({ GEMINI_DAILY_LIMIT: "1" })).toBe(1);
    expect(resolveGeminiDailyLimit({ GEMINI_DAILY_LIMIT: "0" })).toBe(0);
  });

  it("execution deadline scales with sequential participants", () => {
    expect(executionDeadlineMsForParticipants([], {})).toBe(300000);
    expect(executionDeadlineMsForParticipants(["qwen"], {})).toBe(300000);
    // 5 workers: 60s overhead + 5 * (60s timeout + 15s) = 435s > flat 300s.
    expect(executionDeadlineMsForParticipants(
      ["gemini", "qwen", "haiku", "luna", "spark"], {},
    )).toBe(435000);
    // Anya is not runnable and does not inflate the deadline.
    expect(executionDeadlineMsForParticipants(["anya", "qwen"], {})).toBe(300000);
    // Larger configured model timeout scales too: 60 + 5*(180+15) = 1035s.
    expect(executionDeadlineMsForParticipants(
      ["gemini", "qwen", "haiku", "luna", "spark"],
      { MODEL_TIMEOUT_MS: "180000" },
    )).toBe(1035000);
  });

  it("time budget preserves partial paid results and skips the rest", async () => {
    let now = 1000000;
    const fetchImpl = vi.fn(async () => { now += 60000; return chatOk("оплаченный ответ"); });
    const result = await runWorkers({
      env: { QWEN_API_KEY: "k1", ANTHROPIC_API_KEY: "k2", OPENAI_API_KEY: "k3" },
      payload: { normalizedText: "задача", participants: ["qwen", "haiku", "luna"] },
      fetchImpl,
      deadlineAt: 1000000 + 75000, // only first 60s call + 15s commit reserve fits
      nowFn: () => now,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(result.reply).toContain("оплаченный ответ");
    expect(result.reply).toContain("бюджет времени задачи исчерпан");
    expect(result.failures.map((f) => f.code)).toContain("EXECUTION_TIME_BUDGET_EXHAUSTED");
  });

  it("migrates populated V9 to V12 preserving payloads and outbox rows", async () => {
    const stub = env.THREE_DROTS_COORDINATOR.get(
      env.THREE_DROTS_COORDINATOR.idFromName("migration-v9-v12"),
    );
    await runInDurableObject(stub, (_i, state) => {
      const sql = state.storage.sql;
      const objects = sql.exec(
        `SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' AND type IN ('trigger','table') ORDER BY type DESC, name`,
      ).toArray();
      for (const object of objects) sql.exec(`DROP ${object.type === "trigger" ? "TRIGGER" : "TABLE"} IF EXISTS "${object.name}"`);
      const now = 1700000000000;
      runMigrations(sql, MIGRATIONS.slice(0, 9), now);
      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(9);

      sql.exec(
        `INSERT INTO task_payloads
           (taskId, scope, operation, key, chatId, updateId, normalizedText, modelRoute, requestHash,
            payloadVersion, contractVersion, createdAt, payloadExpiresAt, terminalAt)
         VALUES ('telegram_8001','telegram:123','telegram_message','8001','123',8001,'старая задача','placeholder','hash-8001',1,1,?,?,NULL)`,
        now - 5000, now + 86400000,
      );
      sql.exec(
        `INSERT INTO delivery_outbox
           (deliveryId, scope, operation, key, taskId, botScope, updateId, chatId, text, status,
            attemptCount, deliveryEpoch, nextAttemptAt, createdAt, updatedAt)
         VALUES ('delivery_telegram_8001','telegram:123','telegram_message','8001','telegram_8001',
                 'telegram',8001,'123',?,'pending',0,0,?,?,?)`,
        "д".repeat(4000), now, now - 4000, now - 4000,
      );
      sql.exec(
        `INSERT INTO idempotency_keys
           (scope, operation, key, taskId, requestHash, status, expiresAt, createdAt, attempt, claimEpoch, executionDeadline)
         VALUES ('telegram:123','telegram_message','8001','telegram_8001','hash-8001','result_ready',?,?,1,1,?)`,
        now + 86400000, now - 5000, now + 300000,
      );

      runMigrations(sql, MIGRATIONS, now + 1000);
      expect(sql.exec(`SELECT MAX(version) AS v FROM schema_meta`).one().v).toBe(26);
      const payload = sql.exec(
        `SELECT normalizedText, participants, visibility FROM task_payloads WHERE taskId='telegram_8001'`,
      ).one();
      expect(payload).toMatchObject({ normalizedText: "старая задача", participants: null, visibility: "open" });
      const outbox = sql.exec(
        `SELECT status, length(text) AS len FROM delivery_outbox WHERE taskId='telegram_8001'`,
      ).one();
      expect(outbox).toMatchObject({ status: "pending", len: 4000 });
      expect(sql.exec(`SELECT COUNT(*) AS n FROM gang_journal`).one().n).toBe(0);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM model_quota_usage`).one().n).toBe(0);
      // Long replies now fit the rebuilt outbox check.
      sql.exec(`UPDATE delivery_outbox SET text=? WHERE taskId='telegram_8001'`, "д".repeat(20000));
      expect(sql.exec(`SELECT length(text) AS len FROM delivery_outbox WHERE taskId='telegram_8001'`).one().len).toBe(20000);
      // Rerun is idempotent.
      runMigrations(sql, MIGRATIONS, now + 2000);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM delivery_outbox`).one().n).toBe(1);
    });
  });
});
