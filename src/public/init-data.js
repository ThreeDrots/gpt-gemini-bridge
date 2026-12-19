// Telegram Mini App initData verification (HMAC-SHA256, key "WebAppData").
const enc = new TextEncoder();
function hex(bytes) { return Array.from(new Uint8Array(bytes)).map(b => b.toString(16).padStart(2, "0")).join(""); }
async function hmac(keyBytes, data) {
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", key, enc.encode(data));
}
function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
export async function verifyInitData(initData, botToken, { now = Date.now(), maxAgeMs = 24 * 3600 * 1000 } = {}) {
  if (typeof initData !== "string" || !initData || !botToken) return { ok: false, error: "unauthorized" };
  const params = new URLSearchParams(initData);
  const hash = params.get("hash");
  if (!hash) return { ok: false, error: "unauthorized" };
  const pairs = [];
  for (const [k, v] of params.entries()) if (k !== "hash") pairs.push(`${k}=${v}`);
  pairs.sort();
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const computed = hex(await hmac(new Uint8Array(secret), pairs.join("\n")));
  if (!constantTimeEqual(computed, hash.toLowerCase())) return { ok: false, error: "unauthorized" };
  const authDate = Number(params.get("auth_date"));
  if (!Number.isInteger(authDate) || authDate <= 0) return { ok: false, error: "unauthorized" };
  if (now - authDate * 1000 > maxAgeMs || authDate * 1000 - now > 5 * 60 * 1000) return { ok: false, error: "init_data_expired" };
  let user = null;
  try { user = JSON.parse(params.get("user") || "null"); } catch { return { ok: false, error: "unauthorized" }; }
  if (!user || !Number.isInteger(user.id) || user.id <= 0) return { ok: false, error: "unauthorized" };
  return { ok: true, telegramUserId: user.id, user, authDate, startParam: params.get("start_param") || null };
}
// Test helper: build signed initData like Telegram does.
export async function signInitDataForTest(fields, botToken) {
  const pairs = Object.entries(fields).map(([k, v]) => `${k}=${v}`).sort();
  const secret = await hmac(enc.encode("WebAppData"), botToken);
  const hash = hex(await hmac(new Uint8Array(secret), pairs.join("\n")));
  const params = new URLSearchParams(fields); params.set("hash", hash);
  return params.toString();
}
