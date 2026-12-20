// Upload validation: base64 data URL from mini-app. Input photo is passed
// to provider as data URI and NOT stored by default.
const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp"]);

export function validateUpload(imageDataUrl) {
  if (imageDataUrl == null || imageDataUrl === "") return { ok: true, dataUrl: null, bytes: 0 };
  if (typeof imageDataUrl !== "string") return { ok: false, error: "upload_invalid" };
  const match = imageDataUrl.match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/);
  if (!match) return { ok: false, error: "upload_invalid" };
  const mime = match[1].toLowerCase();
  if (mime === "image/heic" || mime === "image/heif") return { ok: false, error: "upload_heic_unsupported" };
  if (!ALLOWED.has(mime)) return { ok: false, error: "upload_format_unsupported" };
  const b64 = match[2].replace(/\s/g, "");
  const bytes = Math.floor(b64.length * 3 / 4);
  if (bytes < 1024) return { ok: false, error: "upload_too_small" };
  if (bytes > MAX_BYTES) return { ok: false, error: "upload_too_large" };
  // Corrupt/truncated payloads (e.g. lost in Telegram Web) must fail here,
  // before any resource is reserved, not generate a random person.
  let head;
  try { head = atob(b64.slice(0, 32)); } catch { return { ok: false, error: "upload_invalid" }; }
  const sig = [...head].map(c => c.charCodeAt(0));
  const magicOk =
    (mime === "image/jpeg" && sig[0] === 0xff && sig[1] === 0xd8) ||
    (mime === "image/png" && sig[0] === 0x89 && sig[1] === 0x50 && sig[2] === 0x4e && sig[3] === 0x47) ||
    (mime === "image/webp" && head.slice(0, 4) === "RIFF" && head.slice(8, 12) === "WEBP");
  if (!magicOk) return { ok: false, error: "upload_invalid" };
  return { ok: true, dataUrl: `data:${mime};base64,${b64}`, bytes, mime };
}
