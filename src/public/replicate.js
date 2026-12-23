import { resolvePaidLevel } from "./tariffs.js";
import { runMetaImage } from "./meta-image.js";
// Outcome classes: success | definite_failure | moderated | unknown.
// Timeout/network/5xx after send = unknown: reserve held, NO fallback,
// NO auto-retry, and never a silent quality -> max switch.

export function classifyReplicate(status, body) {
  const text = JSON.stringify(body || {}).toLowerCase();
  if (status === 422 || /nsfw|moderation|safety|content.policy|flagged/.test(text)) return "moderated";
  if (status >= 400 && status < 500) return "definite_failure";
  return "unknown";
}

export async function runReplicateModel({ env = {}, model, mode, prompt, imageUrl = null, imageUrls = null, fetchImpl = globalThis.fetch, timeoutMs = 120000 }) {
  if (!env.REPLICATE_API_TOKEN) return { outcome: "definite_failure", errorCode: "REPLICATE_TOKEN_MISSING" };
  const input = { prompt, mode, aspect_ratio: "3:4", megapixels: 2, enable_safety_filter: true, enable_output_moderation: true };
  // Pruna takes up to 10 references: two photos go as two images, one
  // generation, both identities preserved by the server prompt.
  const images = (Array.isArray(imageUrls) && imageUrls.length ? imageUrls : [imageUrl]).filter(Boolean);
  if (images.length) input.images = images;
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

export async function generatePaid({ level, ...args }) {
  // New jobs are Muse-only (routes/store reject quality before reserve).
  // This legacy branch only finishes quality jobs created before the
  // single-model switch, so their reserve/history are not broken.
  if (level === "quality") {
    const result = await runReplicateModel({ ...args, model: "prunaai/p-image-2", mode: "quality" });
    return { ...result, model: "prunaai/p-image-2:quality", attempts: 1 };
  }
  const paid = resolvePaidLevel(level);
  if (!paid) return { outcome: "definite_failure", errorCode: "PAID_LEVEL_INVALID", model: null, attempts: 0 };
  const result = await runMetaImage(args);
  return { ...result, model: paid.model, attempts: 1 };
}
