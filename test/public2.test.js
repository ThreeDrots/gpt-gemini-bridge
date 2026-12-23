import { describe, it, expect } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import * as pub from "../src/public/store.js";
import { validateUpload } from "../src/public/upload.js";
import { storeGenerationOutput } from "../src/public/storage.js";
import { assistantAvailable, askAssistant, cannedAssistantReply } from "../src/public/assistant.js";
import { appHtml, legalHtml, RECIPES } from "../src/public/app.js";
import { handlePublicApi, handlePublicWebhook, processGenerationJob } from "../src/public/routes.js";
import { signInitDataForTest } from "../src/public/init-data.js";
import { SHOWCASE_IMAGES } from "../src/public/images.js";

const stub = () => env.THREE_DROTS_COORDINATOR.get(env.THREE_DROTS_COORDINATOR.idFromName("main"));
async function inTx(fn) {
  return runInDurableObject(stub(), (instance) =>
    instance.ctx.storage.transactionSync(() => fn(instance.ctx.storage.sql)));
}
function adult(sql,user,now){pub.confirmAge(sql,user.id,now);return pub.ensureUser(sql,user.telegram_user_id,now);}
const T0 = Date.UTC(2026, 11, 19, 14, 0, 0);
function seedLegacyFreeJob(sql, ownerId, key, now = T0) {
  const id = "job_legacy_" + key;
  sql.exec(`INSERT INTO pub_generation_jobs (id, owner_user_id, kind, resource_kind, status, prompt_snapshot, idempotency_key, request_hash, created_at, input_kind, input_count)
    VALUES (?, ?, 'free_signed', 'free_rolling', 'queued', 'legacy', ?, 'h', ?, 'none', 0)`, id, ownerId, key, now);
  return { job: { id } };
}

describe("public generator slice 2", () => {
  it("app and legal pages served by worker", async () => {
    const app = await worker.fetch(new Request("https://x/public/app"), {});
    expect(app.status).toBe(200);
    const html = await app.text();
    expect(html).toContain("Фото генератор &Dr");
    expect(html).toContain("telegram-web-app.js");
    expect(html).toContain("mainGrid");
    // Heads fully in frame on the 4:3 main grid: per-card object-position
    expect(html).toContain('object-position:center ');
    expect(RECIPES.filter(r => r.section === "main").map(r => r.pos)).toEqual([0,0,0,10,0,0,38,42,10,0,0,0]);
    expect(html).toContain('id="photoSlots" class="photoSlots"');
    expect(html).toContain('id="photoSlot"');
    expect(html).toContain('id="photo2Slot"');
    expect(html).toContain(".photoSlots.pair{grid-template-columns:1fr 1fr}");
    expect(html).toContain(".photoSlots.pair .photoSlot{aspect-ratio:3/4}");
    expect(html).toContain('id="pairEntry"');
    expect(html).toContain("manualPair=true");
    expect(html).not.toContain("photoPreviewWrap");
    expect(html).not.toContain("photo2PreviewWrap");
    expect(html).toContain("⬆ Фото партнёра");
    expect(html).toContain("Подтверждаю: оба человека совершеннолетние, и у меня есть разрешение использовать оба фото.");
    expect(html).toContain("pairConsent");
    expect(html).toContain("Создать пару");
    // Selena order: two windows, checkbox, quality, button
    expect(html.indexOf("⬆ Фото партнёра")).toBeLessThan(html.indexOf("pairConsentWrap"));
    expect(html.indexOf("pairConsentWrap")).toBeLessThan(html.indexOf('id="resource"'));
    expect(html.indexOf('id="resource"')).toBeLessThan(html.indexOf('id="generate"'));
    expect(html).toContain("secondImageDataUrl");
    expect(html).toContain("(пара из двух фото · 12 кредитов)"); expect(html).not.toContain("Muse Image"); expect(html).toContain("Мне есть 18 лет"); expect(html).toContain("/age-confirm");
    expect(html).toContain(".lookSub{display:block;font-size:11px;line-height:1.25;color:#fff");
    expect(html).toContain('.pairCaption{color:#fff');
    // Caption rule: every pair card gets it via the pair flag, ordinary cards do not
    expect(RECIPES.filter(r => r.pair).map(r => r.id)).toEqual(["new_year_couple_tree","romantic_evening","couple"]);
    expect(RECIPES.filter(r => r.section === "catalog")[0].id).toBe("romantic_evening");
    expect(RECIPES.find(r => r.id === "romantic_evening").maxOnly).toBe(true);
    expect(RECIPES.filter(r => !r.pair)).toHaveLength(16);
    expect(html).toContain("r.pair?");
    expect(html).not.toContain('r.id==="couple"');
    // Consent checkbox only for pairs: hidden until a pair look is chosen or partner photo loaded
    expect(html).toContain('id="pairConsentWrap" style="display:none;');
    expect(html).toContain('const pairMode=manualPair||!!photo2DataUrl;');
    expect(html).toContain("Пара из двух фото — 12 кредитов");
    expect(html).not.toContain("лица могут держаться слабее");
    expect(html).toContain("/public/img/cover.jpg?v=3");
    expect(html).not.toContain("платный образ");
    expect(html).not.toContain("бесплатно: ");
    expect(html).not.toContain("class=price");
    expect(html).not.toContain("paidOnly");
    expect(html).not.toContain("только платный");
    expect(html).toContain("2 обычных фото в день бесплатно");
    expect(html).not.toContain("3 бесплатные генерации");
    expect(html).toContain('id="pfFree"');
    expect(html).toContain("free_generations");
    expect(html).toContain('data-buy="stars_10"');
    expect(html).toContain('data-buy="stars_12"');
    expect(html).not.toContain('data-buy="stars_7"');
    expect(html).not.toContain('data-buy="stars_13"');
    expect(html).toContain("+5 кредитов за друга");
    expect(html).toContain("Просто за Start награды нет");
    expect(html).not.toContain("Pruna");
    expect(html).not.toContain("FLUX");
    expect(html).toContain("free_rolling");
    expect(html).not.toContain("paid_quality");
    expect(html).toContain("Высокое качество · чёткий портрет · 2 обычных бесплатно в день · дальше 10 · пара 12");
    expect(RECIPES).toHaveLength(19); expect(RECIPES.slice(0,3).map(r=>r.id)).toEqual(["new_year_red_velvet","new_year_white_bow","new_year_couple_tree"]);
    expect(RECIPES.filter(r => r.section === "main").map(r => r.id)).toEqual(["new_year_red_velvet","new_year_white_bow","new_year_couple_tree","fireplace","rooftop","bar","viking","pirate","suit","business","fitness","teacher"]);
    for (const r of RECIPES) {
      const img = await worker.fetch(new Request("https://x" + r.img), {});
      expect(img.status).toBe(200);
      expect(img.headers.get("Content-Type")).toContain("image/jpeg");
    }
    const cover = await worker.fetch(new Request("https://x/public/img/cover.jpg"), {});
    expect(cover.status).toBe(200);
    expect(html).toContain("heroTitle");
    expect(html).toContain("Популярные образы");
    expect(html).toContain("Смотреть все");
    expect(html).toContain("Описать образ");
    expect(html).toContain("lookOverlay");
    expect(html).toContain("Пример образа. Твоё лицо сохраняется");
    expect(html).toContain("lookCaption");
    expect(html).toContain("Опиши образ или выбери рецепт выше");
    expect(html.indexOf("Опиши образ или выбери рецепт выше")).toBeLessThan(html.indexOf('id="photoSlots"'));
    expect(html).toContain("lookClose");
    expect(html).toContain("Выбрать этот образ");
    expect(html).toContain("openLook(Number(el.dataset.idx))");
    expect(html).toContain("padding:33vh");
    const coverBytes = new Uint8Array(await cover.arrayBuffer());
    let coverW = 0, coverH = 0;
    for (let i = 0; i < coverBytes.length - 9; i++) {
      if (coverBytes[i] === 0xff && (coverBytes[i + 1] === 0xc0 || coverBytes[i + 1] === 0xc2)) {
        coverH = (coverBytes[i + 5] << 8) | coverBytes[i + 6];
        coverW = (coverBytes[i + 7] << 8) | coverBytes[i + 8];
        break;
      }
    }
    expect([coverW, coverH]).toEqual([810, 1080]);
    for (const path of ["/public/terms", "/public/privacy"]) {
      const page = await worker.fetch(new Request(`https://x${path}`), {});
      expect(page.status).toBe(200);
      expect(await page.text()).toContain("Фото генератор");
    }
    expect(appHtml()).toContain("/public/api");
    // Failed-to-fetch hardening: client downscale, honest unknown status.
    expect(html).toContain("shrinkPhoto");
    expect(html).toContain("1024/Math.max");
    expect(html).toContain("результат неизвестен");
    expect(html).not.toContain("Не получилось, ресурс не списан");
    expect(legalHtml("privacy")).toContain("Meta Muse Image 2");
    expect(legalHtml("privacy")).not.toContain("Replicate");
    expect(legalHtml("terms")).toContain("Бесплатно: 2 обычных фото в день");
    expect(legalHtml("terms")).toContain("10 Stars — 10 кредитов");
    expect(legalHtml("terms")).toContain("+5 кредитов");
    expect(legalHtml("terms")).toContain("10 сообщений помощника");
  });

  it("upload validation: formats, heic, size", () => {
    const small = "data:image/jpeg;base64,/9j/" + "A".repeat(2000);
    expect(validateUpload(small).ok).toBe(true);
    expect(validateUpload(null).dataUrl).toBe(null);
    expect(validateUpload("data:image/heic;base64," + "A".repeat(2000)).error).toBe("upload_heic_unsupported");
    expect(validateUpload("data:image/gif;base64," + "A".repeat(2000)).error).toBe("upload_format_unsupported");
    expect(validateUpload("not-a-data-url").ok).toBe(false);
    expect(validateUpload("data:image/png;base64,AAAA").error).toBe("upload_too_small");
    // Corrupt payload (valid base64, wrong magic) fails before any charge.
    expect(validateUpload("data:image/jpeg;base64," + "A".repeat(2000)).error).toBe("upload_invalid");
    expect(validateUpload("data:image/png;base64,/9j/" + "A".repeat(2000)).error).toBe("upload_invalid");
  });

  it("queue claim: exactly one processor, stale reclaim, polling view", async () => {
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 2001, T0));
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "q1", requestHash: "h", isBoss: true, now: T0 });
      const first = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t1", now: T0 });
      const second = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t2", now: T0 + 1000 });
      expect(first.claimed).toBe(true);
      expect(second.claimed).toBe(false);
      const stale = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t3", now: T0 + 6 * 60 * 1000 });
      expect(stale.claimed).toBe(true);
      expect(pub.getJobForOwner(sql, u.id, a.job.id).job.status).toBe("running");
      const stranger = adult(sql, pub.ensureUser(sql, 2002, T0));
      expect(pub.getJobForOwner(sql, stranger.id, a.job.id).error).toBe("forbidden_owner");
    });
  });

  it("assistant: unavailable without key, reserve/settle rolling limit", async () => {
    expect(assistantAvailable({})).toBe(false);
    expect((await askAssistant({ env: {}, message: "hi" })).outcome).toBe("unavailable");
    const ok = await askAssistant({
      env: { GEMINI_API_KEY: "k" }, message: "hi",
      fetchImpl: async () => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "Привет!" } }] }) }),
    });
    expect(ok.text).toBe("Привет!");
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 2003, T0));
      for (let i = 0; i < 10; i++) {
        const r = pub.reserveAssistant(sql, { ownerId: u.id, idempotencyKey: `a${i}`, now: T0 });
        expect(r.source).toBe("free_rolling");
        pub.settleAssistant(sql, { ownerId: u.id, source: r.source, eventId: r.eventId, success: true, now: T0 });
      }
      expect(pub.reserveAssistant(sql, { ownerId: u.id, idempotencyKey: "a11", now: T0 }).error).toBe("insufficient_resource");
      expect(pub.getBalances(sql, u.id, T0 + 24 * 3600 * 1000).free_assistant_messages.available).toBe(10);
      const u2 = adult(sql, pub.ensureUser(sql, 2004, T0));
      const r = pub.reserveAssistant(sql, { ownerId: u2.id, idempotencyKey: "b1", now: T0 });
      pub.settleAssistant(sql, { ownerId: u2.id, source: r.source, eventId: r.eventId, success: false, now: T0 });
      expect(pub.getBalances(sql, u2.id, T0).free_assistant_messages.available).toBe(10);
    });
  });

  it("assistant chain: groq -> openrouter -> gemini, skip missing keys", async () => {
    const okResp = (text) => ({ ok: true, status: 200, json: async () => ({ choices: [{ message: { content: text } }] }) });
    const errResp = (status) => ({ ok: false, status, json: async () => ({}) });
    const envAll = { GROQ_API_KEY: "g", OPENROUTER_API_KEY: "o", GEMINI_API_KEY: "k" };
    expect(assistantAvailable({ GROQ_API_KEY: "g" })).toBe(true);
    expect(assistantAvailable({ OPENROUTER_API_KEY: "o" })).toBe(true);

    // Groq answers first, others untouched.
    let calls = [];
    let r = await askAssistant({ env: envAll, message: "hi", fetchImpl: async (url, opts) => { calls.push([url, JSON.parse(opts.body).model]); return okResp("groq"); } });
    expect(r).toMatchObject({ outcome: "success", text: "groq", provider: "groq", model: "openai/gpt-oss-20b" });
    expect(calls).toEqual([["https://api.groq.com/openai/v1/chat/completions", "openai/gpt-oss-20b"]]);

    // Groq limit on both models -> OpenRouter free model answers.
    calls = [];
    r = await askAssistant({ env: envAll, message: "hi", fetchImpl: async (url, opts) => {
      const model = JSON.parse(opts.body).model; calls.push([url, model, opts.headers["X-Title"] || null]);
      return url.includes("groq.com") ? errResp(429) : okResp("openrouter");
    } });
    expect(r).toMatchObject({ outcome: "success", provider: "openrouter", model: "google/gemma-4-31b-it:free" });
    expect(calls.map(c => c[1])).toEqual(["openai/gpt-oss-20b", "qwen/qwen3.8-27b", "google/gemma-4-31b-it:free"]);
    expect(calls[2][2]).toBe("Photo generator &Dr");

    // Groq and OpenRouter down -> Gemini answers.
    r = await askAssistant({ env: envAll, message: "hi", fetchImpl: async (url) => url.includes("generativelanguage") ? okResp("gemini") : errResp(503) });
    expect(r).toMatchObject({ outcome: "success", provider: "gemini" });
    expect(r.attempts.map(a => a.provider)).toEqual(["groq", "groq", "openrouter", "openrouter", "gemini"]);

    // All down -> failure, and settle releases the reserved message.
    r = await askAssistant({ env: envAll, message: "hi", fetchImpl: async () => errResp(429) });
    expect(r.outcome).toBe("failure");
    expect(r.errorCode).toBe("ASSISTANT_POOL_EXHAUSTED");
    expect(r.provider).toBeNull();
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 2007, T0));
      const res = pub.reserveAssistant(sql, { ownerId: u.id, idempotencyKey: "chain1", now: T0 });
      pub.settleAssistant(sql, { ownerId: u.id, source: res.source, eventId: res.eventId, success: false, provider: null, errorCode: r.errorCode, now: T0 });
      expect(pub.getBalances(sql, u.id, T0).free_assistant_messages.available).toBe(10);
      const log = sql.exec(`SELECT provider, outcome FROM pub_assistant_log WHERE owner_user_id=?`, u.id).toArray();
      expect(log).toEqual([{ provider: null, outcome: "failure" }]);
    });

    // No Groq/OpenRouter keys -> Gemini only, as before.
    calls = [];
    r = await askAssistant({ env: { GEMINI_API_KEY: "k" }, message: "hi", fetchImpl: async (url) => { calls.push(url); return okResp("only gemini"); } });
    expect(r).toMatchObject({ outcome: "success", provider: "gemini" });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("generativelanguage.googleapis.com");
  });

  it("assistant canned replies: no model, typical questions only", () => {
    expect(cannedAssistantReply("Привет!")).toContain("помощник");
    expect(cannedAssistantReply("как пользоваться?")).toContain("Как пользоваться");
    expect(cannedAssistantReply("сколько стоит max?")).toContain("10 кредитов");
    expect(cannedAssistantReply("сколько стоит max?")).toContain("12 кредитов");
    expect(cannedAssistantReply("какие лимиты бесплатно?")).toContain("2 обычных фото");
    expect(cannedAssistantReply("какие лимиты бесплатно?")).toContain("10 сообщений помощника");
    expect(cannedAssistantReply("придумай образ пирата на закате")).toBeNull();
    expect(cannedAssistantReply("привет", "prompt")).toBeNull();
  });

  it("rate limit per user bucket", async () => {
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 2005, T0));
      for (let i = 0; i < 3; i++) {
        expect(pub.checkRateLimit(sql, { ownerId: u.id, bucket: "generations", limit: 3, windowMs: 60000, now: T0 + i }).allowed).toBe(true);
      }
      const blocked = pub.checkRateLimit(sql, { ownerId: u.id, bucket: "generations", limit: 3, windowMs: 60000, now: T0 + 10 });
      expect(blocked.allowed).toBe(false);
      expect(blocked.retry_after_ms).toBeGreaterThan(0);
      expect(pub.checkRateLimit(sql, { ownerId: u.id, bucket: "generations", limit: 3, windowMs: 60000, now: T0 + 61000 }).allowed).toBe(true);
      expect(pub.checkRateLimit(sql, { ownerId: u.id, bucket: "assistant", limit: 3, windowMs: 60000, now: T0 }).allowed).toBe(true);
    });
  });

  it("delete asset and account wipe public data", async () => {
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 2006, T0));
      const a = seedLegacyFreeJob(sql, u.id, "d1");
      pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "test-token", now: T0 }); const done = pub.finishGeneration(sql, { jobId: a.job.id, claimToken: "test-token", outcome: "success", outputUrl: "pub/u/job/clean.jpg", signedUrl: "pub/u/job/signed.jpg", storageProvider: "r2", signatureStatus: "overlay_plan_only", now: T0 });
      expect(done.assets[0].signature_status).toBe("overlay_plan_only");
      const del = pub.deleteAsset(sql, { ownerId: u.id, assetId: done.assets[0].id, now: T0 });
      expect(del.deleted).toBe(2);
      expect(del.objectKeys).toContain("pub/u/job/clean.jpg");
      expect(pub.galleryAssets(sql, u.id)).toHaveLength(0);
      const wiped = pub.deleteAccount(sql, { ownerId: u.id, now: T0 });
      expect(wiped.ok).toBe(true);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
      const row = sql.exec(`SELECT status FROM pub_users WHERE id=?`, u.id).one();
      expect(row.status).toBe("deleted");
    });
  });

  it("storage: R2 optional, graceful fallback to provider URL", async () => {
    const noR2 = await storeGenerationOutput({ env: {}, jobId: "j1", ownerId: "u1", outputUrl: "https://img/x.jpg", kind: "free_signed" });
    expect(noR2.storageProvider).toBe("provider_url");
    expect(noR2.signatureStatus).toBe("overlay_plan_only");
    const puts = [];
    const withR2 = await storeGenerationOutput({
      env: { PUBLIC_R2: { put: async (k) => puts.push(k) }, PUBLIC_R2_PUBLIC_BASE: "https://cdn.example" },
      jobId: "j1", ownerId: "u1", outputUrl: "https://img/x.jpg", kind: "free_signed",
      fetchImpl: async () => ({ ok: true, headers: { get: () => "image/jpeg" }, arrayBuffer: async () => new ArrayBuffer(10) }),
    });
    expect(withR2.storageProvider).toBe("r2");
    expect(puts).toHaveLength(2);
    expect(withR2.signedUrl).toContain("signed.jpg");
    const broken = await storeGenerationOutput({
      env: { PUBLIC_R2: { put: async () => { throw new Error("r2 down"); } } },
      jobId: "j1", ownerId: "u1", outputUrl: "https://img/x.jpg", kind: "paid_clean",
      fetchImpl: async () => ({ ok: true, headers: { get: () => "image/jpeg" }, arrayBuffer: async () => new ArrayBuffer(10) }),
    });
    expect(broken.storageProvider).toBe("provider_url_fallback");
    expect(broken.cleanUrl).toBe("https://img/x.jpg");
  });

  it("hasPhoto but input lost: honest error, no job, no charge", async () => {
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 3001, first_name: "S" }) }, "pubtoken");
    const testEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken" };
    const call = (body) => handlePublicApi(new Request("https://x/public/api/generations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    }), testEnv, new URL("https://x/public/api/generations"), null);
    await inTx((sql) => adult(sql, pub.ensureUser(sql, 3001, Date.now())));
    const lost = await call({ recipeId: "street_fashion", resource: "paid", paidLevel: "max", imageDataUrl: null, hasPhoto: true });
    expect(lost.status).toBe(400);
    expect((await lost.json()).error_code).toBe("upload_missing");
    const corrupt = await call({ recipeId: "street_fashion", resource: "paid", paidLevel: "max", imageDataUrl: "data:image/jpeg;base64," + "A".repeat(2000), hasPhoto: true });
    expect(corrupt.status).toBe(400);
    expect((await corrupt.json()).error_code).toBe("upload_invalid");
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 3001, Date.now()));
      const jobs = sql.exec(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=?`, u.id).toArray()[0].n;
      expect(jobs).toBe(0);
      expect(pub.getBalances(sql, u.id).photo_credits).toBe(0);
    });
  });

  it("all looks Muse: fireplace passes single-model path", async () => {
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 3003, first_name: "F" }) }, "pubtoken");
    const testEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken", BOSS_TELEGRAM_IDS: "3003" };
    await inTx((sql) => adult(sql, pub.ensureUser(sql, 3003, Date.now())));
    const res = await handlePublicApi(new Request("https://x/public/api/generations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ recipeId: "fireplace", resource: "paid", paidLevel: "max", imageDataUrl: null, hasPhoto: false }),
    }), testEnv, new URL("https://x/public/api/generations"), null);
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.job.kind).toBe("paid_clean");
    expect(body.job.paid_level).toBe("max");
    expect(body.job.recipe_id).toBe("fireplace");
  });

  it("processing crash lands in journal as coded definite failure, refunded", async () => {
    const jobId = await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 3002, Date.now()));
      const a = seedLegacyFreeJob(sql, u.id, "crash1", Date.now());
      return a.job.id;
    });
    // AI returns invalid base64: atob throws outside runFluxFree's own
    // try/catch; processGenerationJob must journal PROCESSING_FAILED.
    const crashEnv = { ...env, AI: { run: async () => ({ image: "!!!" }) } };
    const done = await processGenerationJob(crashEnv, jobId, { prompt: "x", imageDataUrl: null });
    expect(done.job.status).toBe("failed_definite");
    expect(done.job.error_code).toBe("PROCESSING_FAILED");
    expect(done.refunded).toBe(true);
  });

  it("two photos: corrupt second rejected no job; pair is one job, gender lock in prompt", async () => {
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 3005, first_name: "P" }) }, "pubtoken");
    const testEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken", BOSS_TELEGRAM_IDS: "3005" };
    const call = (body) => handlePublicApi(new Request("https://x/public/api/generations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify(body),
    }), testEnv, new URL("https://x/public/api/generations"), null);
    const man = "data:image/jpeg;base64," + SHOWCASE_IMAGES["suit-kap"];
    const woman = "data:image/jpeg;base64," + SHOWCASE_IMAGES["cover"];
    await inTx((sql) => adult(sql, pub.ensureUser(sql, 3005, Date.now())));
    const corruptSecond = await call({ recipeId: "couple", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: "data:image/jpeg;base64," + "A".repeat(2000), hasSecondPhoto: true });
    expect(corruptSecond.status).toBe(400);
    expect((await corruptSecond.json()).error_code).toBe("upload_invalid");
    const lostSecond = await call({ recipeId: "couple", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: null, hasSecondPhoto: true });
    expect(lostSecond.status).toBe(400);
    expect((await lostSecond.json()).error_code).toBe("upload_missing");
    // Pair cannot be free and quality is removed, boss (3005) included;
    // one ordinary photo on Muse still works.
    const pairFree = await call({ recipeId: "couple", resource: "free_rolling", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pairFree.status).toBe(400);
    expect((await pairFree.json()).error_code).toBe("pair_not_free");
    const pairQuality = await call({ recipeId: "couple", resource: "paid", paidLevel: "quality", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pairQuality.status).toBe(400);
    expect((await pairQuality.json()).error_code).toBe("model_removed");
    const soloFree = await call({ recipeId: "couple", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true });
    expect(soloFree.status).toBe(202);
    expect((await soloFree.json()).job.input_count).toBe(1);
    // No checkbox: server rejects two photos before any job/reserve.
    const pairNoConsent = await call({ recipeId: "couple", resource: "paid", paidLevel: "max", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true });
    expect(pairNoConsent.status).toBe(400);
    expect((await pairNoConsent.json()).error_code).toBe("pair_consent_required");
    const pair = await call({ recipeId: "couple", resource: "paid", paidLevel: "max", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pair.status).toBe(202);
    const body = await pair.json();
    expect(body.job.input_count).toBe(2);
    expect(body.job.pair_consent_confirmed).toBe(1);
    expect(body.job.second_input_hash).toBeTruthy();
    expect(body.job.prompt_snapshot).toContain("A man remains a man and a woman remains a woman");
    expect(body.job.prompt_snapshot).toContain("Never swap their faces, genders or identities");
    expect(body.job.prompt_snapshot).not.toContain("invented");
    // Romantic evening with one input is an ordinary Muse photo, so
    // it may use a free slot; only a pair from two inputs is paid-only.
    const romanticFree = await call({ recipeId: "romantic_evening", resource: "free_rolling", paidLevel: "max", imageDataUrl: man, hasPhoto: true });
    expect(romanticFree.status).toBe(202);
    expect((await romanticFree.json()).job.kind).toBe("paid_clean");
    const romanticQuality = await call({ recipeId: "romantic_evening", resource: "paid", paidLevel: "quality", prompt: "client text", imageDataUrl: man, hasPhoto: true });
    expect(romanticQuality.status).toBe(400);
    expect((await romanticQuality.json()).error_code).toBe("model_removed");
    const romanticMax = await call({ recipeId: "romantic_evening", resource: "paid", paidLevel: "max", prompt: "client text", imageDataUrl: man, hasPhoto: true });
    expect(romanticMax.status).toBe(202);
    const romanticBody = await romanticMax.json();
    expect(romanticBody.job.prompt_snapshot).toContain("black lace lingerie and stockings");
    expect(romanticBody.job.prompt_snapshot).toContain("same face, same gender");
    expect(romanticBody.job.prompt_snapshot).not.toContain("client text");
    await inTx((sql) => {
      const u = adult(sql, pub.ensureUser(sql, 3005, Date.now()));
      const jobs = sql.exec(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=?`, u.id).toArray()[0].n;
      expect(jobs).toBe(4); // solo + pair + romantic free + romantic paid; rejects created none
    });
  });

  it("closed bot: strangers get bot_closed everywhere, boss still works", async () => {
    const closedEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken", PUBLIC_TELEGRAM_WEBHOOK_SECRET: "whsecret", PUBLIC_BOT_CLOSED: "true", BOSS_TELEGRAM_IDS: "3902" };
    const mkInit = (id) => signInitDataForTest({ auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id, first_name: "T" }) }, "pubtoken");
    const strangerInit = await mkInit(3901);
    const bossInit = await mkInit(3902);
    const session = (initData) => handlePublicApi(new Request("https://x/public/api/session", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ initData }),
    }), closedEnv, new URL("https://x/public/api/session"), null);
    const strangerSession = await session(strangerInit);
    expect(strangerSession.status).toBe(403);
    expect((await strangerSession.json()).error_code).toBe("bot_closed");
    const bossSession = await session(bossInit);
    expect(bossSession.status).toBe(200);
    expect((await bossSession.json()).is_boss).toBe(true);
    const gen = await handlePublicApi(new Request("https://x/public/api/generations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": strangerInit, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ recipeId: "fireplace", resource: "free_rolling", imageDataUrl: null, hasPhoto: false }),
    }), closedEnv, new URL("https://x/public/api/generations"), null);
    expect(gen.status).toBe(403);
    expect((await gen.json()).error_code).toBe("bot_closed");
    await inTx((sql) => {
      const rows = sql.exec(`SELECT telegram_user_id FROM pub_users WHERE telegram_user_id=3901`).toArray();
      expect(rows).toHaveLength(0);
    });
    const sent = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, opts) => { sent.push(JSON.parse(opts.body)); return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json" } }); };
    try {
      const start = (updateId, fromId) => handlePublicWebhook(new Request("https://x/public/webhook", {
        method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Bot-Api-Secret-Token": "whsecret" },
        body: JSON.stringify({ update_id: updateId, message: { from: { id: fromId }, chat: { id: fromId }, text: "/start" } }),
      }), closedEnv);
      expect((await start(990001, 3901)).status).toBe(200);
      expect((await start(990002, 3902)).status).toBe(200);
    } finally { globalThis.fetch = realFetch; }
    expect(sent).toHaveLength(2);
    expect(sent[0].text).toContain("временно закрыт");
    expect(sent[1].text).not.toContain("Muse Image"); expect(sent[1].text).toContain("высокое качество");
    expect(sent[1].text).toContain("2 обычных фото в день бесплатно");
    expect(appHtml()).toContain("bot_closed");
  });

  it("18+ gate: generation blocked until confirmation, then allowed", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 3999, T0);
      expect(u.age_confirmed_at).toBeFalsy();
      expect(pub.createGeneration(sql,{ownerId:u.id,prompt:"x",resource:"free_rolling",paidLevel:"max",idempotencyKey:"age1",requestHash:"h",now:T0}).error).toBe("age_confirmation_required");
      expect(pub.getBalances(sql,u.id,T0).free_generations.available).toBe(2);
      const confirmed = pub.confirmAge(sql,u.id,T0);
      expect(confirmed.user.age_confirmed_at).toBe(T0);
      expect(pub.createGeneration(sql,{ownerId:u.id,prompt:"x",resource:"free_rolling",paidLevel:"max",idempotencyKey:"age2",requestHash:"h",now:T0}).error).toBeUndefined();
    });
  });
});
