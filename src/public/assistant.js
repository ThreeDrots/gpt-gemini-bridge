// Playful assistant &Dr. Provider chain: Groq first, OpenRouter second,
// Gemini third. A provider whose key is not in env is skipped silently;
// a limit/error/timeout moves to the next provider, so the user only
// sees a failure when every configured provider is down. Keys live in
// Cloudflare secrets: GROQ_API_KEY, OPENROUTER_API_KEY, GEMINI_API_KEY.
export function assistantAvailable(env = {}) {
  return Boolean(env.GROQ_API_KEY || env.OPENROUTER_API_KEY || env.GEMINI_API_KEY);
}

const SYSTEM = `Ты помощник «Фото генератор &Dr». Игpивый, тёплый, слегка подкалываешь, без пошлости и навязчивости. Не угадывай пол. Помогаешь придумать образ для фото: одежда, свет, фон, настроение. Если просят составить запрос — дай один красивый промпт на английском и короткое объяснение по-русски. Отвечай по-русски, коротко: не длиннее четырёх предложений.`;

function providerAttempts(env = {}) {
  const attempts = [];
  if (env.GROQ_API_KEY) {
    const base = (env.GROQ_BASE_URL || "https://api.groq.com/openai/v1").replace(/\/$/, "");
    const models = [env.GROQ_MODEL || "openai/gpt-oss-20b", env.GROQ_FALLBACK_MODEL || "qwen/qwen3.8-27b"];
    for (const model of [...new Set(models)]) {
      attempts.push({ provider: "groq", model, url: `${base}/chat/completions`, key: env.GROQ_API_KEY, headers: {} });
    }
  }
  if (env.OPENROUTER_API_KEY) {
    const base = (env.OPENROUTER_BASE_URL || "https://openrouter.ai/api/v1").replace(/\/$/, "");
    const models = [env.OPENROUTER_MODEL || "google/gemma-4-31b-it:free", env.OPENROUTER_FALLBACK_MODEL || "z-ai/glm-5.3:free"];
    for (const model of [...new Set(models)]) {
      attempts.push({
        provider: "openrouter", model, url: `${base}/chat/completions`, key: env.OPENROUTER_API_KEY,
        headers: { "HTTP-Referer": env.OPENROUTER_HTTP_REFERER || "https://t.me/PhotoDrotsBot", "X-Title": "Photo generator &Dr" },
      });
    }
  }
  if (env.GEMINI_API_KEY) {
    const base = (env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai").replace(/\/$/, "");
    attempts.push({
      provider: "gemini",
      model: env.PUBLIC_ASSISTANT_MODEL || env.GEMINI_MODEL || "gemini-3.5-flash-lite",
      url: `${base}/chat/completions`, key: env.GEMINI_API_KEY, headers: {},
    });
  }
  return attempts;
}

async function askAttempt(attempt, { message, mode = "chat", fetchImpl = globalThis.fetch, timeoutMs = 15000 }) {
  let response;
  try {
    response = await fetchImpl(attempt.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${attempt.key}`, "Content-Type": "application/json", ...attempt.headers },
      body: JSON.stringify({
        model: attempt.model,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: mode === "prompt" ? `Составь запрос для фото: ${message}` : message },
        ],
        max_tokens: 350,
      }),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch {
    return { outcome: "failure", errorCode: "ASSISTANT_PROVIDER_UNKNOWN" };
  }
  if (!response.ok) return { outcome: "failure", errorCode: `ASSISTANT_HTTP_${response.status}` };
  let body = null;
  try { body = await response.json(); } catch { return { outcome: "failure", errorCode: "ASSISTANT_INVALID_JSON" }; }
  const text = body?.choices?.[0]?.message?.content;
  if (typeof text !== "string" || !text.trim()) return { outcome: "failure", errorCode: "ASSISTANT_EMPTY" };
  return { outcome: "success", text: text.trim() };
}

export async function askAssistant({ env = {}, message, mode = "chat", fetchImpl = globalThis.fetch, timeoutMs = 15000, retryDelayMs = 1500 } = {}) {
  const attempts = providerAttempts(env);
  if (!attempts.length) return { outcome: "unavailable", errorCode: "ASSISTANT_UNAVAILABLE", attempts: [] };
  const journal = [];
  let last = null;
  for (const attempt of attempts) {
    const r = await askAttempt(attempt, { message, mode, fetchImpl, timeoutMs });
    journal.push({ provider: attempt.provider, model: attempt.model, outcome: r.outcome, errorCode: r.errorCode || null });
    if (r.outcome === "success") return { ...r, provider: attempt.provider, model: attempt.model, attempts: journal };
    last = r;
  }
  // Single-provider setup (Gemini only, as before): one retry on a
  // transient limit/overload, matching the old behaviour.
  if (attempts.length === 1 && /ASSISTANT_HTTP_(429|500|502|503)/.test(last?.errorCode || "")) {
    await new Promise((res) => setTimeout(res, retryDelayMs));
    const attempt = attempts[0];
    const r = await askAttempt(attempt, { message, mode, fetchImpl, timeoutMs });
    journal.push({ provider: attempt.provider, model: attempt.model, outcome: r.outcome, errorCode: r.errorCode || null });
    if (r.outcome === "success") return { ...r, provider: attempt.provider, model: attempt.model, attempts: journal };
    last = r;
  }
  return { outcome: "failure", errorCode: "ASSISTANT_POOL_EXHAUSTED", lastErrorCode: last?.errorCode || "ASSISTANT_PROVIDER_UNKNOWN", provider: null, model: null, attempts: journal };
}

// Canned replies for typical questions: no model call, and the route
// answers before reserving, so the user's message is not spent.
const CANNED = [
  { re: /^\s*(привет|здравствуй|здравствуйте|добрый\s+(день|вечер|утро)|хай|hello|hi)[!.\s]*$/i,
    text: "Привет! Я помощник «Фото генератор &Dr». Выбери образ на главной, загрузи фото — и я подскажу, как сделать кадр красивее. Спроси про образ, цены или лимиты." },
  { re: /(как\s+(пользоваться|работает|сделать|создать)|что\s+(ты\s+)?умеешь|помощь|инструкция)/i,
    text: "Как пользоваться: выбери образ на главной или в «Ещё образы», загрузи своё фото, при желании опиши образ своими словами и нажми «Создать». Все фото создаёт Muse Image 2, чистое фото 1216×1632 без подписи: 2 обычных фото в день бесплатно, дальше 10 кредитов, пара из двух фото — 12 кредитов." },
  { re: /(цен|стоит|стоимость|сколько\s+(стоит|платить)|тариф|звёзд|звезд|кредит)/i,
    text: "Цены: 2 обычных фото в день бесплатно на Muse Image 2 1216×1632 без подписи, дальше обычное фото — 10 кредитов, пара из двух фото — 12 кредитов. Пакеты: 10 звёзд — 10 кредитов, 12 звёзд — 12 кредитов, 100 звёзд — 100 кредитов и 100 сообщений помощника. За друга, который впервые купит любой пакет, пригласившему +5 кредитов; старый билет за друга по-прежнему покрывает одно фото Muse или открытие старого кадра 512×512 за 7 кредитов." },
  { re: /(лимит|бесплатн|сколько\s+(генераций|фото|сообщений|раз)|когда\s+(верн|обнов))/i,
    text: "Лимиты: 2 обычных фото в день бесплатно на Muse Image 2, каждое возвращается через 24 часа после использования; пара из двух фото в бесплатные не входит и стоит 12 кредитов. Бесплатно также 10 сообщений помощника, каждое возвращается через 24 часа." },
];
export function cannedAssistantReply(message, mode = "chat") {
  if (mode !== "chat" || typeof message !== "string") return null;
  const text = message.trim();
  if (!text || text.length > 200) return null;
  for (const c of CANNED) if (c.re.test(text)) return c.text;
  return null;
}
