// Free tier: FLUX.2 klein 4B on Cloudflare Workers AI (AI binding).
// 10,000 neurons/day free on the account; 512x512 output ~31 neurons
// (~318/day). Input photo must be <512x512: resized server-side with
// photon. Any failure = definite_failure (free resource refunded by
// store), never an automatic switch to the paid model.
import { PhotonImage, resize, crop, watermark, SamplingFilter } from "@cf-wasm/photon/workerd";
import { MODELS } from "./tariffs.js";

export function isBoss(env, telegramUserId) {
  const list = String(env?.BOSS_TELEGRAM_IDS || "").split(",").map(s => s.trim()).filter(Boolean);
  return list.includes(String(telegramUserId));
}

function dataUrlToBytes(dataUrl) {
  const match = String(dataUrl).match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,(.+)$/);
  if (!match) return null;
  const bin = atob(match[2]);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { bytes, mime: match[1] };
}

function shrinkInput(bytes) {
  const img = PhotonImage.new_from_byteslice(bytes);
  const w = img.get_width(), h = img.get_height();
  if (!w || !h) throw new Error("FLUX_INPUT_INVALID");
  if (w < 512 && h < 512) return { bytes, mime: "image/jpeg" };
  const scale = 500 / Math.max(w, h);
  const small = resize(img, Math.max(1, Math.round(w * scale)), Math.max(1, Math.round(h * scale)), SamplingFilter.Lanczos3);
  const out = small.get_bytes_jpeg(90);
  try { small.free(); img.free(); } catch { /* best effort */ }
  return { bytes: out, mime: "image/jpeg" };
}

// FLUX takes one input image. Two photos are collaged side by side
// server-side (each cover-cropped to a 250x500 half, 500x500 total, so
// the <512 input limit holds) and the prompt tells the model both
// people in the collage stay themselves. Faces hold weaker than the
// paid two-reference path; the UI says so honestly.
function halfFrame(bytes) {
  const img = PhotonImage.new_from_byteslice(bytes);
  const w = img.get_width(), h = img.get_height();
  if (!w || !h) throw new Error("FLUX_INPUT_INVALID");
  const cropW = Math.min(w, Math.floor(h / 2)) || 1;
  const cropH = Math.min(h, cropW * 2);
  const x = Math.max(0, Math.floor((w - cropW) / 2));
  const y = Math.max(0, Math.floor((h - cropH) / 2));
  const cropped = crop(img, x, y, x + cropW, y + cropH);
  const half = resize(cropped, 250, 500, SamplingFilter.Lanczos3);
  try { cropped.free(); img.free(); } catch { /* best effort */ }
  return half;
}
export function collageTwoInputs(firstDataUrl, secondDataUrl) {
  const first = dataUrlToBytes(firstDataUrl);
  const second = dataUrlToBytes(secondDataUrl);
  if (!first || !second) throw new Error("FLUX_INPUT_INVALID");
  const left = halfFrame(first.bytes);
  const right = halfFrame(second.bytes);
  // 500x500 base, fully covered by the two halves side by side.
  const base = resize(left, 500, 500, SamplingFilter.Lanczos3);
  watermark(base, left, 0n, 0n);
  watermark(base, right, 250n, 0n);
  const bytes = base.get_bytes_jpeg(90);
  try { base.free(); left.free(); right.free(); } catch { /* best effort */ }
  return { bytes, mime: "image/jpeg", width: 500, height: 500 };
}

export async function runFluxFree({ env = {}, prompt, imageDataUrl = null, secondImageDataUrl = null }) {
  const model = MODELS.free.model;
  if (!env.AI || typeof env.AI.run !== "function") return { outcome: "definite_failure", errorCode: "FLUX_AI_BINDING_MISSING", model };
  const form = new FormData();
  form.append("prompt", prompt);
  form.append("width", "512");
  form.append("height", "512");
  if (imageDataUrl) {
    let input;
    try {
      if (secondImageDataUrl) input = collageTwoInputs(imageDataUrl, secondImageDataUrl);
      else {
        const parsed = dataUrlToBytes(imageDataUrl);
        if (!parsed) return { outcome: "definite_failure", errorCode: "FLUX_INPUT_INVALID", model };
        input = shrinkInput(parsed.bytes);
      }
    } catch { return { outcome: "definite_failure", errorCode: "FLUX_INPUT_INVALID", model }; }
    form.append("input_image_0", new Blob([input.bytes], { type: input.mime }), "input.jpg");
  }
  const serialized = new Response(form);
  let result;
  try {
    result = await env.AI.run(model, { multipart: { body: serialized.body, contentType: serialized.headers.get("content-type") } });
  } catch (e) {
    const msg = String(e?.message || e).toLowerCase();
    const moderated = /nsfw|moderation|safety|content.policy|flagged/.test(msg);
    return { outcome: moderated ? "moderated" : "definite_failure", errorCode: moderated ? "MODERATION_REJECTED" : "FLUX_FAILED", model };
  }
  if (!result?.image) return { outcome: "definite_failure", errorCode: "FLUX_EMPTY_OUTPUT", model };
  const bin = atob(result.image);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { outcome: "success", outputBytes: bytes, contentType: "image/jpeg", model };
}
