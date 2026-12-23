// Meta Model API Muse Image 2: the paid "max" level. No fallback to
// another provider: timeout/5xx after send = unknown (reserve held),
// content-policy rejection = moderated (reserve refunded by store).
const META_IMAGE_MODEL = "muse-image-2.0";

function classifyMetaImage(status, body) {
  const text = JSON.stringify(body || {}).toLowerCase();
  if (text.includes("content_policy_violation") || /content.policy|moderation|safety/.test(text)) return "moderated";
  if (status >= 400 && status < 500) return "definite_failure";
  return "unknown";
}

async function safetyIdentifier(ownerId, jobId) {
  const seed = `photo-drots:${ownerId ?? jobId ?? "anonymous"}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

function withPairTags(prompt, imageCount) {
  const text = String(prompt || "");
  if (imageCount !== 2 || (text.includes("@Image1") && text.includes("@Image2"))) return text;
  return "The person from @Image1 is the first input photo and the person from @Image2 is the second input photo. " + text;
}

function decodeBase64(value) {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export async function runMetaImage({ env = {}, prompt, imageUrl = null, imageUrls = null, ownerId = null, jobId = null, fetchImpl = globalThis.fetch, timeoutMs = 120000 }) {
  if (!env.MODEL_API_KEY) return { outcome: "definite_failure", errorCode: "MODEL_API_KEY_MISSING" };
  const images = (Array.isArray(imageUrls) && imageUrls.length ? imageUrls : [imageUrl]).filter(Boolean);
  const endpoint = images.length
    ? "https://api.meta.ai/v1/images/edits"
    : "https://api.meta.ai/v1/images/generations";
  const body = {
    model: META_IMAGE_MODEL,
    prompt: withPairTags(prompt, images.length),
    size: "1216x1632",
    output_format: "jpeg",
    response_format: "b64_json",
    safety_identifier: await safetyIdentifier(ownerId, jobId),
  };
  if (images.length) body.images = images.map((image_url) => ({ image_url }));

  let response;
  try {
    response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { Authorization: `Bearer ${env.MODEL_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
    });
  } catch {
    return { outcome: "unknown", errorCode: "PROVIDER_TIMEOUT_UNKNOWN" };
  }

  let data = null;
  try { data = await response.json(); } catch {
    return { outcome: "unknown", errorCode: "PROVIDER_INVALID_JSON_UNKNOWN", providerRequestId: null };
  }
  const providerRequestId = data?.id || data?.request_id || response.headers?.get?.("x-request-id") || null;
  if (!response.ok) {
    const outcome = classifyMetaImage(response.status, data);
    return {
      outcome,
      errorCode: outcome === "moderated" ? "MODERATION_REJECTED" : `PROVIDER_HTTP_${response.status}`,
      providerRequestId,
    };
  }
  const b64 = data?.data?.[0]?.b64_json;
  if (typeof b64 !== "string" || !b64) {
    return { outcome: "unknown", errorCode: "PROVIDER_EMPTY_OUTPUT_UNKNOWN", providerRequestId };
  }
  try {
    return {
      outcome: "success",
      outputBytes: decodeBase64(b64),
      contentType: "image/jpeg",
      providerRequestId,
    };
  } catch {
    return { outcome: "unknown", errorCode: "PROVIDER_INVALID_OUTPUT_UNKNOWN", providerRequestId };
  }
}
