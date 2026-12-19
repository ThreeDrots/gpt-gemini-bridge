// Playful assistant &Dr. Gemini via OpenAI-compatible endpoint when
// GEMINI_API_KEY present; otherwise honest unavailable BEFORE any reserve.
export function assistantAvailable(env = {}) { return Boolean(env.GEMINI_API_KEY); }

const SYSTEM = `Ты помощник «Фото генератор &Dr». Игpивый, тёплый, слегка подкалываешь, без пошлости и навязчивости. Не угадывай пол. Помогаешь придумать образ для фото: одежда, свет, фон, настроение. Если просят составить запрос — дай один красивый промпт на английском и короткое объяснение по-русски. Отвечай по-русски, коротко.`;

async function askOnce({ env = {}, message, mode = "chat", fetchImpl = globalThis.fetch, timeoutMs = 30000 }) {
  if (!assistantAvailable(env)) return { outcome: "unavailable", errorCode: "ASSISTANT_UNAVAILABLE" };
  const base = env.GEMINI_BASE_URL || "https://generativelanguage.googleapis.com/v1beta/openai";
  const model = env.PUBLIC_ASSISTANT_MODEL || env.GEMINI_MODEL || "gemini-3.5-flash-lite";
  let response;
  try {
    response = await fetchImpl(`${base.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.GEMINI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [
          { role: "system", content: SYSTEM },
          { role: "user", content: mode === "prompt" ? `Составь запрос для фото: ${message}` : message },
        ],
        max_tokens: 600,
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

export async function askAssistant(args) {
  let r = await askOnce(args);
  if (r.outcome === "failure" && /ASSISTANT_HTTP_(429|500|502|503)/.test(r.errorCode || "")) {
    await new Promise((res) => setTimeout(res, 1500));
    r = await askOnce(args);
  }
  return r;
}
