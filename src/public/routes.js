// Public bot webhook + mini-app API. Separate bot token/secret from HQ;
// identity comes from verified initData / webhook secret. While
// PUBLIC_BOT_CLOSED=true only the boss allowlist may use the bot.
import { publicCall } from "../../coordinator/client.js";
import { verifyInitData } from "./init-data.js";
import { generatePaid } from "./replicate.js";
import { runFluxFree, isBoss } from "./flux.js";
import { PACKAGES, BOSS_PAID_DAILY_LIMIT_DEFAULT, FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT, resolvePaidLevel } from "./tariffs.js";
import { recipePrompt, twoPhotoPrompt, customPrompt, isKnownRecipe, isPairRecipe } from "./recipes.js";
import { validateUpload } from "./upload.js";
import { storeGenerationOutput, deleteStoredObjects } from "./storage.js";
import { assistantAvailable, askAssistant, cannedAssistantReply } from "./assistant.js";

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
}
function constantTimeEqual(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest)).map(b => b.toString(16).padStart(2, "0")).join("");
}
function globalFreeDailyLimit(env) {
  const raw = Number.parseInt(env?.FREE_GENERATIONS_GLOBAL_DAILY_LIMIT, 10);
  return Number.isInteger(raw) && raw >= 0 ? raw : FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT;
}
const BOT_CLOSED_MESSAGE = "Бот временно закрыт: идёт обновление интерфейса. Загляни позже ❤️";
function botClosedFor(env, telegramUserId) {
  return String(env?.PUBLIC_BOT_CLOSED || "").toLowerCase() === "true" && !isBoss(env, telegramUserId);
}
function botClosedResponse() {
  return json({ ok: false, error_code: "bot_closed", message: BOT_CLOSED_MESSAGE }, 403);
}
async function telegramApi(env, method, body) {
  const res = await fetch(`https://api.telegram.org/bot${env.PUBLIC_TELEGRAM_BOT_TOKEN}/${method}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  return res.json().catch(() => null);
}

export async function handlePublicWebhook(request, env) {
  if (!env.PUBLIC_TELEGRAM_WEBHOOK_SECRET || !constantTimeEqual(request.headers.get("X-Telegram-Bot-Api-Secret-Token"), env.PUBLIC_TELEGRAM_WEBHOOK_SECRET)) {
    return json({ ok: false, error: "UNAUTHORIZED" }, 403);
  }
  let update; try { update = await request.json(); } catch { return json({ ok: false, error: "INVALID_JSON" }, 400); }
  if (!Number.isInteger(update.update_id)) return json({ ok: false, error: "INVALID_UPDATE" }, 400);
  const dedup = await publicCall(env, "markWebhookUpdate", { updateId: update.update_id }).catch(() => null);
  if (!dedup) return json({ ok: false, error: "DEDUP_UNAVAILABLE" }, 503);
  if (dedup?.duplicate) return dedup.processing ? json({ ok: false, error: "PROCESSING" }, 409) : json({ ok: true, duplicate: true });

  if (update.pre_checkout_query) {
    const q = update.pre_checkout_query;
    let ok = true, errorMessage;
    if (botClosedFor(env, q.from.id)) { ok = false; errorMessage = BOT_CLOSED_MESSAGE; }
    else {
      const { user } = await publicCall(env, "ensureUser", { telegramUserId: q.from.id, globalFreeDailyLimit: globalFreeDailyLimit(env) });
      try {
        await publicCall(env, "preCheckout", { ownerId: user.id, invoicePayload: q.invoice_payload, currency: q.currency, totalAmount: q.total_amount });
      } catch { ok = false; errorMessage = "Заказ не найден или сумма не совпадает"; }
    }
    if (await claimStillMine(env, update, dedup)) await telegramApi(env, "answerPreCheckoutQuery", { pre_checkout_query_id: q.id, ok, ...(errorMessage ? { error_message: errorMessage } : {}) });
    return completeWebhook(env, update, dedup);
  }
  const msg = update.message;
  if (msg?.successful_payment) {
    const p = msg.successful_payment;
    const { user } = await publicCall(env, "ensureUser", { telegramUserId: msg.from.id, globalFreeDailyLimit: globalFreeDailyLimit(env) });
    if (!(await claimStillMine(env, update, dedup))) return json({ ok: false, error: "STALE_CLAIM" }, 409);
    await publicCall(env, "applyPayment", {
      ownerId: user.id, invoicePayload: p.invoice_payload, currency: p.currency,
      totalAmount: p.total_amount, telegramPaymentChargeId: p.telegram_payment_charge_id,
    });
    return completeWebhook(env, update, dedup);
  }
  if (typeof msg?.text === "string" && msg.from?.id) {
    const start = msg.text.match(/^\/start(?:@\w+)?(?:\s+(\S+))?/);
    if (start) {
      const closed = botClosedFor(env, msg.from.id);
      if (!closed) {
        if (start[1]) await publicCall(env, "creditReferral", { invitedTelegramId: msg.from.id, referralCode: start[1] }).catch(() => null);
        else await publicCall(env, "ensureUser", { telegramUserId: msg.from.id, globalFreeDailyLimit: globalFreeDailyLimit(env) });
      }
      if (await claimStillMine(env, update, dedup)) await telegramApi(env, "sendMessage", {
        chat_id: msg.chat.id,
        text: closed ? BOT_CLOSED_MESSAGE : "Фото генератор &Dr: 2 обычных фото в день бесплатно, высокое качество без подписи. Дальше обычное фото — 10 ⭐, пара из двух фото — 12 ⭐.",
      });
    }
  }
  return completeWebhook(env, update, dedup);
}

async function completeWebhook(env, update, dedup) {
  const r = await publicCall(env, "completeWebhookUpdate", { updateId: update.update_id, claimToken: dedup?.claimToken }).catch(() => null);
  return r?.ok ? json({ ok: true }) : json({ ok: false, error: "STALE_CLAIM" }, 409);
}
async function claimStillMine(env, update, dedup) {
  const r = await publicCall(env, "verifyWebhookClaim", { updateId: update.update_id, claimToken: dedup?.claimToken }).catch(() => null);
  return Boolean(r?.ok);
}
async function sessionUser(request, env) {
  const initData = request.headers.get("X-Telegram-Init-Data") || "";
  const verified = await verifyInitData(initData, env.PUBLIC_TELEGRAM_BOT_TOKEN);
  if (!verified.ok) return { error: verified.error, status: 401 };
  if (botClosedFor(env, verified.telegramUserId)) return { error: "bot_closed", status: 403, message: BOT_CLOSED_MESSAGE };
  const { user, balances } = await publicCall(env, "ensureUser", { telegramUserId: verified.telegramUserId, globalFreeDailyLimit: globalFreeDailyLimit(env) });
  return { user, balances, verified };
}


// Queue processor: claim exactly once, run provider, store output, finish.
// Called via ctx.waitUntil on create and on polling a queued/stale job.
export async function processGenerationJob(env, jobId, { prompt, imageDataUrl = null, secondImageDataUrl = null } = {}) {
  const claimToken = crypto.randomUUID();
  const claim = await publicCall(env, "claimGeneration", { jobId, claimToken });
  if (!claim.claimed) return claim;
  const job = claim.job;
  // New jobs (free and paid) are Muse Image 2. Legacy free/quality jobs already in
  // the journal still finish through FLUX/Pruna so history is intact.
  // Any unexpected throw (photon/AI/storage) must land in the journal as
  // a coded definite failure, never leave the job hanging in "running".
  let result, stored = {};
  try {
    result = job.kind === "free_signed"
      ? await runFluxFree({ env, prompt: prompt || job.prompt_snapshot, imageDataUrl: imageDataUrl || null, secondImageDataUrl: secondImageDataUrl || null })
      : await generatePaid({ env, level: job.paid_level || "quality", prompt: prompt || job.prompt_snapshot, imageUrls: [imageDataUrl, secondImageDataUrl].filter(Boolean), ownerId: job.owner_user_id, jobId });
    if (result.outcome === "success") {
      stored = await storeGenerationOutput({ env, jobId, ownerId: job.owner_user_id, outputUrl: result.outputUrl || null, outputBytes: result.outputBytes || null, contentType: result.contentType || null, kind: job.kind, botUsername: env.PUBLIC_BOT_USERNAME || "PhotoDrotsBot" });
    }
  } catch {
    result = { outcome: "definite_failure", errorCode: "PROCESSING_FAILED", model: job.kind === "free_signed" ? "flux" : null };
    stored = {};
  }
  return publicCall(env, "finishGeneration", {
    jobId, claimToken, outcome: result.outcome, outputUrl: stored.cleanUrl || result.outputUrl || null,
    signedUrl: stored.signedUrl || null, storageProvider: stored.storageProvider,
    signatureStatus: stored.signatureStatus || null,
    model: result.model, providerRequestId: result.providerRequestId || null, errorCode: result.errorCode || null,
    botUsername: env.PUBLIC_BOT_USERNAME || "PhotoDrotsBot",
  });
}

async function rateGate(env, ownerId, bucket, limit, windowMs = 60000) {
  const r = await publicCall(env, "rateLimit", { ownerId, bucket, limit, windowMs });
  return r.allowed ? null : json({ ok: false, error_code: "rate_limited", retry_after_ms: r.retry_after_ms }, 429);
}

export async function handlePublicApi(request, env, url, ctx = null) {
  const path = url.pathname.replace("/public/api", "");
  let body = {};
  if (request.method === "POST" || request.method === "DELETE") { const text = await request.text(); if (text) { try { body = JSON.parse(text); } catch { return json({ ok: false, error_code: "validation_error" }, 400); } } }
  if (path === "/session" && request.method === "POST") {
    const verified = await verifyInitData(body.initData || "", env.PUBLIC_TELEGRAM_BOT_TOKEN);
    if (!verified.ok) return json({ ok: false, error_code: verified.error }, 401);
    if (botClosedFor(env, verified.telegramUserId)) return botClosedResponse();
    if (verified.startParam) await publicCall(env, "creditReferral", { invitedTelegramId: verified.telegramUserId, referralCode: verified.startParam }).catch(() => null);
    const data = await publicCall(env, "ensureUser", { telegramUserId: verified.telegramUserId, globalFreeDailyLimit: globalFreeDailyLimit(env) });
    return json({ ok: true, user: data.user, age_confirmed: Boolean(data.user.age_confirmed) || isBoss(env, verified.telegramUserId), balances: data.balances, is_boss: isBoss(env, verified.telegramUserId), server_time: Date.now() });
  }
  const session = await sessionUser(request, env);
  if (session.error) return json({ ok: false, error_code: session.error, ...(session.message ? { message: session.message } : {}) }, session.status);
  const ownerId = session.user.id;
  try {
    if (path === "/stats") { if (!isBoss(env, session.verified.telegramUserId)) return json({ ok: false, error_code: "not_found" }, 404); return json({ ok: true, ...(await publicCall(env, "stats", { globalFreeDailyLimit: globalFreeDailyLimit(env) })) }); }
    if (path === "/me") return json({ ok: true, user: session.user, age_confirmed: Boolean(session.user.age_confirmed), balances: session.balances, is_boss: isBoss(env, session.verified.telegramUserId) });
    if (path === "/age-confirm" && request.method === "POST") {
      if (body.confirmed !== true) return json({ ok: false, error_code: "age_confirmation_required", message: "Поставь галочку «Мне есть 18 лет» и нажми подтверждение." }, 400);
      const r = await publicCall(env, "confirmAge", { ownerId });
      return json({ ok: true, age_confirmed: Boolean(r.age_confirmed), age_confirmed_at: r.age_confirmed_at ?? null, cached: Boolean(r.cached) });
    }
    if (path === "/gallery") return json({ ok: true, ...(await publicCall(env, "gallery", { ownerId })) });
    const photo = path.match(/^\/photo\/([^/]+)$/);
    if (photo && request.method === "GET") {
      const limited = await rateGate(env, ownerId, "photo", 120); if (limited) return limited;
      const { asset } = await publicCall(env, "getAsset", { ownerId, assetId: photo[1] });
      const key = asset.object_key;
      if (!key) return json({ ok: false, error_code: "not_found" }, 404);
      if (/^https:\/\//.test(key)) { let host=""; try { host=new URL(key).hostname; } catch { return json({ ok:false, error_code:"not_found" },404); } if (!/(^|\.)replicate\.delivery$/.test(host)) return json({ ok:false, error_code:"not_found" },404); const upstream = await fetch(key, { signal: AbortSignal.timeout(10000) }).catch(()=>null); if (!upstream) return json({ ok:false, error_code:"upstream_timeout" },504); if (!upstream.ok) return json({ ok: false, error_code: "not_found" }, 404); return new Response(upstream.body, { headers: { "Content-Type": upstream.headers.get("Content-Type") || "image/jpeg", "Cache-Control": "private, max-age=300" } }); }
      const obj = env.PUBLIC_R2 ? await env.PUBLIC_R2.get(key) : null;
      if (!obj) return json({ ok: false, error_code: "not_found" }, 404);
      return new Response(obj.body, { headers: { "Content-Type": obj.httpMetadata?.contentType || "image/jpeg", "Cache-Control": "private, max-age=300" } });
    }
    if (path === "/generations" && request.method === "POST") {
      if (!session.user.age_confirmed && !isBoss(env, session.verified.telegramUserId)) return json({ ok: false, error_code: "age_confirmation_required", message: "Сначала подтверди: «Мне есть 18 лет». Генерация не запущена, ресурс не списан." }, 403);
      const limited = await rateGate(env, ownerId, "generations", 10); if (limited) return limited;
      const idempotencyKey = request.headers.get("Idempotency-Key") || body.idempotencyKey;
      const boss = isBoss(env, session.verified.telegramUserId);
      // Single-model switch: quality is removed. Free rolling means
      // two ordinary Muse photos per 24h; pair pricing/free exclusion
      // are enforced again in the store from the validated input count.
      if (body.paidLevel === "quality") return json({ ok: false, error_code: "model_removed", message: "Все фото высокого качества: 2 обычных в день бесплатно, дальше 10 ⭐, пара из двух фото — 12. Генерация не запущена, ресурс не списан." }, 400);
      if (body.resource !== "paid" && body.resource !== "free_rolling") return json({ ok: false, error_code: "resource_choice_required", message: "Выбери создание фото. Генерация не запущена, ресурс не списан." }, 400);
      // Two photos, one generation: validate both inputs the same way
      // before reserving anything. A lone second photo is used as the
      // single input; two photos keep both identities (gender lock in
      // the server prompt, never swapped).
      const firstUpload = validateUpload(body.imageDataUrl);
      if (!firstUpload.ok) return json({ ok: false, error_code: firstUpload.error, message: "Фото не дошло или повреждено. Загрузи фото ещё раз — генерация не запущена, ресурс не списан." }, 400);
      const secondUpload = validateUpload(body.secondImageDataUrl);
      if (!secondUpload.ok) return json({ ok: false, error_code: secondUpload.error, message: "Второе фото не дошло или повреждено. Загрузи его ещё раз — генерация не запущена, ресурс не списан." }, 400);
      // Client says a photo was chosen but nothing arrived (Telegram Web
      // loss): honest error before reserving, never a random person.
      if (body.hasPhoto && !firstUpload.dataUrl) return json({ ok: false, error_code: "upload_missing", message: "Фото выбрано, но не дошло до сервера. Загрузи фото ещё раз — генерация не запущена, ресурс не списан." }, 400);
      if (body.hasSecondPhoto && !secondUpload.dataUrl) return json({ ok: false, error_code: "upload_missing", message: "Второе фото выбрано, но не дошло до сервера. Загрузи его ещё раз — генерация не запущена, ресурс не списан." }, 400);
      const uploads = [firstUpload, secondUpload].filter(u => u.dataUrl);
      const inputCount = uploads.length;
      const upload = uploads[0] || firstUpload;
      const second = inputCount === 2 ? uploads[1] : null;
      const paidLevel = resolvePaidLevel(body.paidLevel);
      if (!paidLevel) return json({ ok: false, error_code: "paid_level_invalid", message: "Доступно фото высокого качества: обычное — 10 ⭐, пара из двух фото — 12. Генерация не запущена, ресурс не списан." }, 400);
      if (body.recipeId && !isKnownRecipe(body.recipeId)) return json({ ok: false, error_code: "recipe_not_found", message: "Образ не найден. Обнови приложение и попробуй ещё раз — генерация не запущена, ресурс не списан." }, 400);
      if (isPairRecipe(body.recipeId) && inputCount !== 2) return json({ ok: false, error_code: "pair_photos_required", message: "Для парного образа нужны оба фото: твоё и партнёра. Генерация не запущена, ресурс не списан." }, 400);
      if (body.recipeId && !isPairRecipe(body.recipeId) && inputCount === 2) return json({ ok: false, error_code: "pair_recipe_required", message: "Фото партнёра доступно только в парных образах. Генерация не запущена, ресурс не списан." }, 400);
      if (body.recipeId && !isPairRecipe(body.recipeId) && inputCount !== 1) return json({ ok: false, error_code: "recipe_photo_required", message: "Добавь своё фото: для этого образа оно обязательно. Генерация не запущена, ресурс не списан." }, 400);
      if (!body.recipeId && inputCount === 2) return json({ ok: false, error_code: "pair_recipe_required", message: "Фото партнёра доступно только в парных образах. Генерация не запущена, ресурс не списан." }, 400);
      if (body.resource === "free_rolling" && inputCount === 2) return json({ ok: false, error_code: "pair_not_free", message: "Пара из двух фото не входит в бесплатные: 12 ⭐. Генерация не запущена, ресурс не списан." }, 400);
      let prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
      const preset = recipePrompt(body.recipeId, inputCount);
      if (preset) prompt = preset;
      else if (inputCount === 2) prompt = twoPhotoPrompt(prompt, body.recipeId || null);
      else prompt = customPrompt(prompt, inputCount);
      if (!idempotencyKey || !prompt) return json({ ok: false, error_code: "validation_error" }, 400);
      // Two photos in one Muse Image 2 generation.
      // Pair consent (Selena/Cap, 2026-12-21): two photos need the
      // explicit adult+permission confirmation, checked server-side
      // before any reserve. One photo needs no checkbox.
      if (inputCount === 2 && body.pairConsent !== true) return json({ ok: false, error_code: "pair_consent_required", message: "Поставь галочку подтверждения: оба человека совершеннолетние, и у тебя есть разрешение использовать оба фото. Генерация не запущена, ресурс не списан." }, 400);
      const imageHash = upload.dataUrl ? await sha256(upload.dataUrl) : null;
      const secondImageHash = second ? await sha256(second.dataUrl) : null;
      const requestHash = await sha256(JSON.stringify({ prompt, recipeId: body.recipeId || null, resource: body.resource, paidLevel: paidLevel?.level || null, imageHash, secondImageHash, inputCount, pairConsent: inputCount === 2 }));
      const bossPaidDailyLimit = Number.parseInt(env.BOSS_PAID_DAILY_LIMIT, 10) > 0 ? Number.parseInt(env.BOSS_PAID_DAILY_LIMIT, 10) : BOSS_PAID_DAILY_LIMIT_DEFAULT;
      const created = await publicCall(env, "createGeneration", { ownerId, prompt, recipeId: body.recipeId || null, resource: body.resource, idempotencyKey, requestHash, hasInput: Boolean(upload.dataUrl), inputBytes: upload.bytes || null, inputHash: imageHash, secondInputBytes: second?.bytes || null, secondInputHash: secondImageHash, pairConsentConfirmed: inputCount === 2, isBoss: boss, bossPaidDailyLimit, globalFreeDailyLimit: globalFreeDailyLimit(env), paidLevel: paidLevel?.level || null });
      if (!created.cached) {
        const run = (async () => { await new Promise(r => setTimeout(r, 100)); return processGenerationJob(env, created.job.id, { prompt, imageDataUrl: upload.dataUrl, secondImageDataUrl: second?.dataUrl || null }); })();
        if (ctx?.waitUntil) ctx.waitUntil(run.catch(() => null)); else run.catch(() => null);
      }
      const { balances } = await publicCall(env, "balances", { ownerId, globalFreeDailyLimit: globalFreeDailyLimit(env) });
      return json({ ok: true, job: created.job, cached: Boolean(created.cached), balances }, created.cached ? 200 : 202);
    }
    const jobMatch = path.match(/^\/generations\/([^/]+)$/);
    if (jobMatch && request.method === "GET") {
      const r = await publicCall(env, "getJob", { ownerId, jobId: jobMatch[1] });
      if ((r.job.status === "queued" && r.job.created_at < Date.now() - 30000) || (r.job.status === "running" && r.job.claimed_at && r.job.claimed_at < Date.now() - 90*1000)) {
        if (r.job.input_kind === "photo") {
          const claimToken = crypto.randomUUID();
          const claim = await publicCall(env, "claimGeneration", { jobId: r.job.id, claimToken });
          if (claim.claimed) await publicCall(env, "finishGeneration", { jobId: r.job.id, claimToken, outcome: "definite_failure", errorCode: "input_lost_recovery", botUsername: env.PUBLIC_BOT_USERNAME || "PhotoDrotsBot" });
          const after = await publicCall(env, "getJob", { ownerId, jobId: r.job.id });
          const { balances } = await publicCall(env, "balances", { ownerId, globalFreeDailyLimit: globalFreeDailyLimit(env) });
          return json({ ok: true, job: after.job, assets: after.assets, balances });
        }
        const run = processGenerationJob(env, r.job.id, {});
        if (ctx?.waitUntil) ctx.waitUntil(run.catch(() => null)); else run.catch(() => null);
      }
      const { balances } = await publicCall(env, "balances", { ownerId, globalFreeDailyLimit: globalFreeDailyLimit(env) });
      return json({ ok: true, job: r.job, assets: r.assets, balances });
    }
    if (path === "/assistant" && request.method === "POST") {
      const limited = await rateGate(env, ownerId, "assistant", 20); if (limited) return limited;
      if (typeof body.message !== "string" || !body.message.trim()) return json({ ok: false, error_code: "validation_error" }, 400);
      const canned = cannedAssistantReply(body.message, body.mode === "prompt" ? "prompt" : "chat");
      if (canned) { const { balances } = await publicCall(env, "balances", { ownerId, globalFreeDailyLimit: globalFreeDailyLimit(env) }); return json({ ok: true, text: canned, canned: true, balances }); }
      if (!assistantAvailable(env)) return json({ ok: false, error_code: "assistant_unavailable" }, 503);
      const idempotencyKey = request.headers.get("Idempotency-Key") || body.idempotencyKey || crypto.randomUUID();
      const reserved = await publicCall(env, "reserveAssistant", { ownerId, idempotencyKey });
      if (reserved.cached) return json({ ok: false, error_code: "duplicate_request" }, 409);
      let answer;
      try { answer = await askAssistant({ env, message: body.message.slice(0, 2000), mode: body.mode === "prompt" ? "prompt" : "chat" }); }
      catch (e) { await publicCall(env, "settleAssistant", { ownerId, source: reserved.source, eventId: reserved.eventId, success: false }).catch(() => null); throw e; }
      const settled = await publicCall(env, "settleAssistant", { ownerId, source: reserved.source, eventId: reserved.eventId, success: answer.outcome === "success", provider: answer.provider || null, model: answer.model || null, errorCode: answer.errorCode || null });
      if (answer.outcome !== "success") return json({ ok: false, error_code: answer.errorCode, balances: settled.balances }, 502);
      return json({ ok: true, text: answer.text, balances: settled.balances });
    }
    const delAsset = path.match(/^\/assets\/([^/]+)$/);
    if (delAsset && request.method === "DELETE") {
      const r = await publicCall(env, "deleteAsset", { ownerId, assetId: delAsset[1] });
      await deleteStoredObjects({ env, keys: r.objectKeys || [] });
      return json({ ok: true, deleted: r.deleted });
    }
    if (path === "/account" && request.method === "DELETE") {
      const r = await publicCall(env, "deleteAccount", { ownerId });
      await deleteStoredObjects({ env, keys: r.objectKeys || [] });
      return json({ ok: true, deleted: true });
    }
    const sendAsset = path.match(/^\/assets\/([^/]+)\/send$/);
    if (sendAsset && request.method === "POST") {
      const { asset } = await publicCall(env, "getAsset", { ownerId, assetId: sendAsset[1] });
      const key = asset.object_key; if (!key) return json({ ok:false, error_code:"not_found" },404);
      let blob;
      if (/^https:\/\//.test(key)) { const up = await fetch(key); if (!up.ok) return json({ ok:false, error_code:"not_found" },404); blob = await up.blob(); }
      else { const obj = env.PUBLIC_R2 ? await env.PUBLIC_R2.get(key) : null; if (!obj) return json({ ok:false, error_code:"not_found" },404); blob = new Blob([await obj.arrayBuffer()], { type: obj.httpMetadata?.contentType || "image/jpeg" }); }
      const form = new FormData(); form.append("chat_id", String(session.verified.telegramUserId)); form.append("photo", blob, "photo-dr.jpg"); form.append("caption", "Твоё фото &Dr ❤️");
      const tgRes = await fetch(`https://api.telegram.org/bot${env.PUBLIC_TELEGRAM_BOT_TOKEN}/sendPhoto`, { method:"POST", body:form });
      if (!tgRes.ok) return json({ ok:false, error_code:"send_failed" },502);
      return json({ ok:true, sent:true });
    }
    const hd = path.match(/^\/assets\/([^/]+)\/hd-unlock$/);
    if (hd && request.method === "POST") {
      const limited = await rateGate(env, ownerId, "hd_unlock", 20); if (limited) return limited;
      const r = await publicCall(env, "hdUnlock", { ownerId, assetId: hd[1], idempotencyKey: request.headers.get("Idempotency-Key") || crypto.randomUUID() });
      return json({ ok: true, ...r });
    }
    if (path === "/orders" && request.method === "POST") {
      const limited = await rateGate(env, ownerId, "orders", 20); if (limited) return limited;
      const pkg = PACKAGES[body.packageCode];
      if (!pkg) return json({ ok: false, error_code: "validation_error" }, 400);
      const { order } = await publicCall(env, "createOrder", { ownerId, packageCode: pkg.code });
      const invoice = { title: `Фото генератор &Dr — ${pkg.stars} ⭐`, description: `${pkg.credits} ⭐ (обычное фото — 10, пара из двух фото — 12)${pkg.assistantMessages ? ` + ${pkg.assistantMessages} сообщений помощника` : ""}`, payload: order.invoice_payload, currency: "XTR", prices: [{ label: "⭐", amount: pkg.stars }] };
      let invoiceLink = null;
      if (env.PUBLIC_TELEGRAM_BOT_TOKEN) {
        const link = await telegramApi(env, "createInvoiceLink", invoice);
        if (link?.ok) invoiceLink = link.result;
      }
      return json({ ok: true, order_id: order.id, invoice, invoice_link: invoiceLink });
    }
    return json({ ok: false, error_code: "not_found" }, 404);
  } catch (error) {
    return json({ ok: false, error_code: error?.code || "internal_error" }, error?.status || 500);
  }
}
