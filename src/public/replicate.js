import { MODELS } from "./tariffs.js";
// Outcome classes: success | definite_failure | moderated | unknown.
// Timeout/network/5xx after send = unknown: reserve held, NO fallback,
// NO auto-retry. Fallback (Banana) only after confirmed terminal
// technical failure, never to bypass a moderation refusal.
export function shouldFallback(outcome) { return outcome === "definite_failure"; }

export function classifyReplicate(status, body) {
  const text = JSON.stringify(body || {}).toLowerCase();
  if (status === 422 || /nsfw|moderation|safety|content.policy|flagged/.test(text)) return "moderated";
  if (status >= 400 && status < 500) return "definite_failure";
  return "unknown";
}

export async function runReplicateModel({ env = {}, model, prompt, imageUrl = null, fetchImpl = globalThis.fetch, timeoutMs = 120000 }) {
  if (!env.REPLICATE_API_TOKEN) return { outcome: "definite_failure", errorCode: "REPLICATE_TOKEN_MISSING" };
  const input = { prompt, aspect_ratio: "3:4" };
  if (imageUrl) input.image_input = [imageUrl];
  let response;
  try {
    response = await fetchImpl(`https://api.replicate.com/v1/models/${model}/predictions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.REPLICATE_API_TOKEN}`, "Content-Type": "application/json", Prefer: "wait" },
      body: JSON.stringify({ input }),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch {
    return { outcome: "unknown", errorCode: "PROVIDER_TIMEOUT_UNKNOWN" };
  }
  let body = null;
  try { body = await response.json(); } catch { return { outcome: "unknown", errorCode: "PROVIDER_INVALID_JSON_UNKNOWN", providerRequestId: null }; }
  const providerRequestId = body?.id || null;
  if (response.ok && body?.status === "succeeded") {
    const out = Array.isArray(body.output) ? body.output[0] : body.output;
    if (typeof out === "string" && out) return { outcome: "success", outputUrl: out, providerRequestId };
    return { outcome: "unknown", errorCode: "PROVIDER_EMPTY_OUTPUT_UNKNOWN", providerRequestId };
  }
  if (body?.status === "failed" || body?.status === "canceled") {
    const outcome = classifyReplicate(422, body) === "moderated" ? "moderated" : "definite_failure";
    return { outcome, errorCode: outcome === "moderated" ? "MODERATION_REJECTED" : "PROVIDER_FAILED", providerRequestId };
  }
  if (!response.ok) return { outcome: classifyReplicate(response.status, body), errorCode: `PROVIDER_HTTP_${response.status}`, providerRequestId };
  // Still processing after wait window: outcome not confirmed.
  return { outcome: "unknown", errorCode: "PROVIDER_STILL_RUNNING_UNKNOWN", providerRequestId };
}

export async function generateWithFallback(args) {
  const primary = await runReplicateModel({ ...args, model: MODELS.primary.model });
  if (primary.outcome === "success" || !shouldFallback(primary.outcome)) {
    return { ...primary, model: MODELS.primary.model, attempts: 1 };
  }
  const fallback = await runReplicateModel({ ...args, model: MODELS.fallback.model });
  return { ...fallback, model: MODELS.fallback.model, attempts: 2, primaryErrorCode: primary.errorCode };
}
