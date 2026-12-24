// Optional R2 storage with graceful fallback to provider URL.
// Signature raster: Workers has no canvas/ImageMagick. If env.PUBLIC_IMAGES
// (Cloudflare Images binding with .input().transform().output()) is present,
// we draw the signature band via transform overlay is NOT supported for text,
// so raster compositing stays a documented fallback: signed copy is stored
// separately in R2 with overlay plan metadata, mini-app renders the band,
// signature_status='overlay_plan_only' until a raster pipeline (WASM resvg
// or Images draw with pre-rendered PNG overlay) is wired. Clean original is
// always stored separately for historical compatibility; the public app no
// longer exposes a paid unlock flow for signed legacy previews.
import { signatureOverlayPlan, compositeSignature } from "./signature.js";

export async function storeGenerationOutput({ env = {}, jobId, ownerId, outputUrl, outputBytes = null, contentType: bytesContentType = null, kind, botUsername, fetchImpl = globalThis.fetch }) {
  const bucket = env.PUBLIC_R2;
  if (!bucket || typeof bucket.put !== "function") {
    if (outputBytes) return { cleanUrl: null, signedUrl: null, storageProvider: "r2_missing", signatureStatus: kind === "free_signed" ? "overlay_plan_only" : null };
    return { cleanUrl: outputUrl, signedUrl: outputUrl, storageProvider: "provider_url", signatureStatus: kind === "free_signed" ? "overlay_plan_only" : null };
  }
  try {
    let bytes, contentType;
    if (outputBytes) {
      bytes = outputBytes;
      contentType = bytesContentType || "image/jpeg";
    } else {
      const res = await fetchImpl(outputUrl);
      if (!res.ok) throw new Error(`fetch ${res.status}`);
      bytes = await res.arrayBuffer();
      contentType = res.headers?.get?.("content-type") || "image/jpeg";
    }
    const ext = contentType.includes("png") ? "png" : contentType.includes("webp") ? "webp" : "jpg";
    const cleanKey = `pub/${ownerId}/${jobId}/clean.${ext}`;
    await bucket.put(cleanKey, bytes, { httpMetadata: { contentType } });
    let signedKey = null;
    let signatureStatus = null;
    if (kind === "free_signed") {
      try {
        const signed = compositeSignature(bytes, botUsername || "PhotoDrotsBot");
        signedKey = `pub/${ownerId}/${jobId}/signed.jpg`;
        await bucket.put(signedKey, signed.bytes, {
          httpMetadata: { contentType: signed.contentType },
          customMetadata: { overlayPlan: JSON.stringify(signatureOverlayPlan(botUsername)), signatureStatus: "burned_in" },
        });
        signatureStatus = "burned_in";
      } catch {
        signedKey = `pub/${ownerId}/${jobId}/signed.${ext}`;
        await bucket.put(signedKey, bytes, {
          httpMetadata: { contentType },
          customMetadata: { overlayPlan: JSON.stringify(signatureOverlayPlan(botUsername)), signatureStatus: "overlay_plan_only" },
        });
        signatureStatus = "overlay_plan_only";
      }
    }
    const base = env.PUBLIC_R2_PUBLIC_BASE ? String(env.PUBLIC_R2_PUBLIC_BASE).replace(/\/$/, "") : null;
    return {
      cleanUrl: base ? `${base}/${cleanKey}` : cleanKey,
      signedUrl: signedKey ? (base ? `${base}/${signedKey}` : signedKey) : (base ? `${base}/${cleanKey}` : cleanKey),
      storageProvider: "r2",
      signatureStatus,
    };
  } catch {
    // Storage failure must not lose a paid generation: fall back to provider URL.
    return { cleanUrl: outputUrl, signedUrl: outputUrl, storageProvider: "provider_url_fallback", signatureStatus: kind === "free_signed" ? "overlay_plan_only" : null };
  }
}

export async function deleteStoredObjects({ env = {}, keys = [] }) {
  const bucket = env.PUBLIC_R2;
  if (!bucket || typeof bucket.delete !== "function") return { deleted: 0 };
  let deleted = 0;
  for (const key of keys) { try { await bucket.delete(key); deleted++; } catch { /* best effort */ } }
  return { deleted };
}
