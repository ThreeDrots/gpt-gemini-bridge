import { describe, it, expect } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import worker from "../src/worker.js";
import * as pub from "../src/public/store.js";
import { validateUpload } from "../src/public/upload.js";
import { storeGenerationOutput } from "../src/public/storage.js";
import { assistantAvailable, askAssistant, cannedAssistantReply } from "../src/public/assistant.js";
import { appHtml, legalHtml, RECIPES, profileVisibility } from "../src/public/app.js";
import { handlePublicApi, handlePublicWebhook, processGenerationJob } from "../src/public/routes.js";
import { signInitDataForTest } from "../src/public/init-data.js";
import { SHOWCASE_IMAGES } from "../src/public/images.js";

const stub = () => env.THREE_DROTS_COORDINATOR.get(env.THREE_DROTS_COORDINATOR.idFromName("main"));
async function inTx(fn) {
  return runInDurableObject(stub(), (instance) =>
    instance.ctx.storage.transactionSync(() => fn(instance.ctx.storage.sql)));
}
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
    expect(profileVisibility(false)).toEqual({ showPrices: true, showPackages: true, showBossStats: false });
    expect(profileVisibility(true)).toEqual({ showPrices: false, showPackages: false, showBossStats: true });
    expect(html).toContain('id="botStats" class="muted" style="display:none;');
    expect(html).toContain("object-fit:contain;object-position:center center");
    expect(html).toContain("max-height:62dvh");
    expect(html).toContain("max-height:60dvh");
    expect(html).toContain("font-size:12px;line-height:1.3;color:#ffffff;margin:0 2px 6px");
    expect(html).toContain("#recipeWindow #photoSlots:not(.pair) .photoSlot{width:76px;height:76px;min-height:76px;");
    expect(html).toContain("#recipeWindow #uploadHint{grid-column:2;display:flex;flex-direction:column;justify-content:center;align-self:stretch;min-height:76px;gap:3px;");
    expect(RECIPES.find(r => r.id === "man_tennis").img).toBe("/public/img/man-tennis.jpg?v=2");
    expect(RECIPES.find(r => r.id === "woman_new_year_red_velvet").img).toBe("/public/img/woman-new-year-red-velvet.jpg?v=2");
    expect(RECIPES.find(r => r.id === "woman_tennis").img).toBe("/public/img/woman-tennis.jpg");
    expect(RECIPES.filter(r => r.tab === "men").every(r => !r.img.includes("woman-"))).toBe(true);
    expect(SHOWCASE_IMAGES["man-tennis"]).not.toBe(SHOWCASE_IMAGES["woman-tennis"]);
    expect(SHOWCASE_IMAGES["woman-new-year-red-velvet"]).not.toBe(SHOWCASE_IMAGES["woman-business-selfie"]);
    // Heads fully in frame on the 4:3 main grid: per-card object-position
    expect(html).toContain('object-position:center ');
    expect(html).toContain('id="photoSlots" class="photoSlots"');
    expect(html).toContain('id="photoSlot"');
    expect(html).toContain('id="photo2Slot"');
    expect(html).toContain(".photoSlots.pair{grid-template-columns:1fr 1fr}");
    expect(html).toContain(".photoSlots.pair .photoSlot{aspect-ratio:3/4}");
    expect(html).not.toContain('id="pairEntry"');
    expect(html).not.toContain("manualPair");
    expect(html).not.toContain("photoPreviewWrap");
    expect(html).not.toContain("photo2PreviewWrap");
    expect(html).toContain("Фото партнёра");
    expect(html).toContain("Описать образ");
    expect(html).toContain("calc(104px + env(safe-area-inset-top,0px))");
    expect(html).toContain("calc(64px + env(safe-area-inset-top,0px))");
    expect(html).toContain("Подтверждаю: оба человека совершеннолетние, и у меня есть разрешение использовать оба фото.");
    expect(html).toContain("pairConsent");
    expect(html).toContain("Создать · 12 ⭐");
    expect(html).toContain("Создать · бесплатно");
    expect(html).toContain("Создать · 10 ⭐");
    expect(html).toContain("2 обычных фото в день, пара не входит");
    expect(html).toContain('data-buy="stars_10"');
    expect(html).toContain('data-buy="stars_12"');
    expect(html).toContain('data-buy="stars_100"');
    expect(html).not.toContain("hd-unlock");
    expect(html).not.toContain("Чистое HD");
    expect(legalHtml("privacy")).not.toContain("Muse");
    expect(legalHtml("privacy")).not.toContain("Image 2");
    expect(html).toContain("Мне есть 18 лет");
    expect(html).not.toContain("7 ⭐");
    expect(html).not.toContain("открытие старого кадра");
    expect(html).not.toContain("data-hd");
    // Order: two windows, checkbox, button. One generator: no quality selector.
    expect(html.indexOf("Фото партнёра")).toBeLessThan(html.indexOf('id="pairConsentWrap"'));
    expect(html.indexOf('id="pairConsentWrap"')).toBeLessThan(html.indexOf('id="generate"'));
    expect(html).not.toContain("Какое фото создаём");
    expect(html).not.toContain('id="resource"');
    expect(html).not.toContain("512×512");
    expect(html).not.toContain("КУПЛЕННОЕ");
    expect(html).not.toContain("Витрина примеров");
    expect(html).toContain("--text:#ffffff");
    expect(html).toContain("Создать · BOSS · безлимит");
    // Tennis/suit images not swapped: distinct payloads under correct keys
    expect(SHOWCASE_IMAGES["woman-tennis"]).not.toBe(SHOWCASE_IMAGES["man-italian-suit"]);
    expect(RECIPES.find(r => r.id === "woman_tennis").img).toBe("/public/img/woman-tennis.jpg");
    expect(RECIPES.find(r => r.id === "man_italian_suit").img).toBe("/public/img/man-italian-suit.jpg");
    expect(html).toContain("secondImageDataUrl");
    expect(html).toContain("Пара · 12 ⭐");
    expect(html).not.toContain("1216");
    expect(html).toContain(".lookSub{display:block;font-size:11px;line-height:1.25;color:#fff");
    expect(html).toContain('.pairCaption{color:#fff');
    // Caption rule: every pair card gets it via the pair flag, ordinary cards do not
    expect(RECIPES.filter(r => r.pair).map(r => r.id)).toEqual(["pair_new_year_tree","pair_morning","pair_umbrellas","pair_wedding","pair_wheat","pair_studio_glasses"]);
    expect(RECIPES.filter(r => !r.pair)).toHaveLength(20);
    expect(html).toContain("r.pair?");
    expect(html).not.toContain('r.id==="couple"');
    // Consent checkbox only for pairs: hidden until a pair look is chosen or partner photo loaded
    expect(html).toContain('id="pairConsentWrap" style="display:none;');
    expect(html).toContain('const pairMode=!!(selectedRecipe&&selectedRecipe.pair);');
    expect(html).toContain("Пара из двух фото — 12 ⭐, в бесплатные не входит");
    expect(html).not.toContain("лица могут держаться слабее");
    expect(html).toContain("/public/img/cover.jpg?v=4");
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
    expect(html).toContain("+5 ⭐ за друга");
    expect(html).toContain("Просто за Start награды нет");
    expect(html).not.toContain("Pruna");
    expect(html).not.toContain("FLUX");
    expect(html).toContain("free_rolling");
    expect(html).not.toContain("paid_quality");
    expect(html).toContain("2 обычных фото в день бесплатно · дальше 10 ⭐ · пара из двух фото 12 ⭐");
    expect(RECIPES).toHaveLength(26);
    expect(RECIPES.filter(r=>r.tab==="women")).toHaveLength(15);
    expect(RECIPES.filter(r=>r.tab==="pairs")).toHaveLength(6);
    expect(RECIPES.filter(r=>r.tab==="men")).toHaveLength(5);
    expect(RECIPES.filter(r=>r.tab==="women").slice(0,4).map(r=>r.title)).toEqual(["Красный бархат у ёлки","Белое платье с бантом","Красное платье","Деловое селфи"]);
    expect(RECIPES.filter(r=>r.tab==="pairs").slice(0,4).map(r=>r.title)).toEqual(["Пара у ёлки","Утренняя пара","Под зонтом","Весёлая свадьба"]);
    expect(RECIPES.filter(r=>r.tab==="men").slice(0,4).map(r=>r.title)).toEqual(["Подтяжки","Итальянский костюм","Оливковая рубашка","Теннис"]);
    expect(RECIPES.filter(r=>r.tab==="men").at(-1).title).toBe("Бархатный пиджак");
    expect(html).toContain('data-look-tab="women"'); expect(html).toContain('data-look-tab="pairs"'); expect(html).toContain('data-look-tab="men"');
    expect(html).toContain("Бесплатно сегодня: ");
    expect(html).not.toContain("Muse"); expect(html).not.toContain("photorealistic");
    expect(html).toContain("const ready=ageConfirmed&&"); expect(html).toContain("btn.disabled=isGenerating||!ready"); expect(html).toContain('id="ageGate"'); expect(html).toContain("Мне есть 18 лет"); expect(html).toContain("/age-confirm"); expect(html).not.toContain("страна"); expect(html).not.toContain("country");
    for (const r of RECIPES) {
      const img = await worker.fetch(new Request("https://x" + r.img), {});
      expect(img.status).toBe(200);
      expect(img.headers.get("Content-Type")).toContain("image/jpeg");
    }
    const cover = await worker.fetch(new Request("https://x/public/img/cover.jpg"), {});
    expect(cover.status).toBe(200);
    expect(html).toContain("heroTitle");
    expect(html).toContain("Ещё в этой вкладке");
    expect(html).toContain("Описать образ");
    expect(html).toContain("lookOverlay");
    expect(html).toContain("Пример образа. Твоё лицо сохраняется");
    expect(html).toContain("lookCaption");
    expect(html).toContain("Опиши образ своими словами");
    expect(html.indexOf("Опиши образ своими словами")).toBeLessThan(html.indexOf('id="photoSlots"'));
    expect(html).toContain("lookClose");
    // Recipe window: swipe carousel + sticky panel, our model only
    expect(html).toContain('id="recipeWindow"');
    expect(html).toContain('id="rwCarousel"');
    expect(html).toContain("scroll-snap-type:x mandatory");
    expect(html).toContain("Добавьте своё фото");
    expect(html).toContain("Обязательно");
    expect(html).toContain("Одно лицо, хороший свет. JPG, PNG или WebP.");
    expect(html).not.toContain("rwChips");
    expect(html).toContain("2 фото · пара — 12 ⭐");
    expect(html).toContain("rwPanelPrice");
    expect(html).toContain("rwTitle");
    expect(html).not.toContain('rwCardInfo"><h3');
    expect(html).toContain("closeRecipeWindow");
    expect(html).toContain("для этого образа оно обязательно");
    expect(RECIPES.every(r => typeof r.desc === "string" && r.desc.length > 10)).toBe(true);
    for (const alien of ["Nano Banana", "Seedream", "GPT Image"]) expect(html).not.toContain(alien);
    expect(html).not.toContain("Выбрать этот образ");
    expect(html).toContain("openRecipeWindow(Number(el.dataset.idx))");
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
    expect([coverW, coverH]).toEqual([800, 500]);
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
    expect(legalHtml("privacy")).not.toContain("Meta Muse Image 2");
    expect(legalHtml("privacy")).not.toContain("Replicate");
    expect(legalHtml("terms")).toContain("Бесплатно: 2 обычных фото в день");
    expect(legalHtml("terms")).toContain("обычное фото — 10 ⭐");
    expect(legalHtml("terms")).toContain("+5 ⭐");
    expect(legalHtml("terms")).toContain("10 сообщений помощника");
  });

  it("removed HD unlock endpoint is unavailable and does not touch balances", async () => {
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 3010, first_name: "H" }) }, "pubtoken");
    const testEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken" };
    await inTx((sql) => pub.ensureUser(sql, 3010, Date.now()));
    const before = await inTx((sql) => pub.getBalances(sql, pub.ensureUser(sql, 3010, Date.now()).id, Date.now()));
    const res = await handlePublicApi(new Request("https://x/public/api/assets/legacy/hd-unlock", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData },
      body: "{}",
    }), testEnv, new URL("https://x/public/api/assets/legacy/hd-unlock"), null);
    expect(res.status).toBe(404);
    expect((await res.json()).error_code).toBe("not_found");
    const after = await inTx((sql) => pub.getBalances(sql, pub.ensureUser(sql, 3010, Date.now()).id, Date.now()));
    const sideEffects = await inTx((sql) => ({
      ledger: sql.exec(`SELECT COUNT(*) AS n FROM pub_ledger WHERE owner_user_id=?`, pub.ensureUser(sql, 3010, Date.now()).id).one().n,
      assets: sql.exec(`SELECT COUNT(*) AS n FROM pub_photo_assets WHERE owner_user_id=?`, pub.ensureUser(sql, 3010, Date.now()).id).one().n,
      hdUnlocks: sql.exec(`SELECT COUNT(*) AS n FROM pub_hd_unlocks WHERE owner_user_id=?`, pub.ensureUser(sql, 3010, Date.now()).id).one().n,
    }));
    const { server_time: _beforeTime, ...beforeStable } = before;
    const { server_time: _afterTime, ...afterStable } = after;
    expect(afterStable).toEqual(beforeStable);
    expect(sideEffects).toEqual({ ledger: 0, assets: 0, hdUnlocks: 0 });
  });

  it("historical signed photo remains visible in gallery and fetchable through owner route", async () => {
    const telegramUserId = 3011;
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: telegramUserId, first_name: "Legacy" }) }, "pubtoken");
    const testEnv = {
      ...env,
      PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken",
      PUBLIC_R2: { get: async (key) => key === "legacy/signed.jpg" ? { body: new Uint8Array([0xff, 0xd8, 0xff]), httpMetadata: { contentType: "image/jpeg" } } : null },
    };
    const assetId = await inTx((sql) => {
      const u = pub.ensureUser(sql, telegramUserId, T0);
      pub.confirmAge(sql, u.id, T0);
      sql.exec(`INSERT INTO pub_hd_unlocks (id, owner_user_id, source_asset_id, hd_asset_id, credit_source, status, idempotency_key, created_at, unlocked_at)
        VALUES ('legacy-hd-row', ?, 'legacy-source', 'legacy-hd-asset', 'referral_hd_credits', 'unlocked', 'legacy-hd-key', ?, ?)`, u.id, T0, T0);
      const legacy = seedLegacyFreeJob(sql, u.id, "historical-photo", T0);
      pub.claimGeneration(sql, { jobId: legacy.job.id, claimToken: "legacy-token", now: T0 });
      const done = pub.finishGeneration(sql, { jobId: legacy.job.id, claimToken: "legacy-token", outcome: "success", outputUrl: "legacy/clean.jpg", signedUrl: "legacy/signed.jpg", storageProvider: "r2", now: T0 });
      expect(done.assets[0].kind).toBe("signed_preview");
      return done.assets[0].id;
    });
    const historicalHdRowBefore = await inTx((sql) => sql.exec(`SELECT * FROM pub_hd_unlocks WHERE id='legacy-hd-row'`).one());
    const gallery = await handlePublicApi(new Request("https://x/public/api/gallery", {
      method: "GET", headers: { "X-Telegram-Init-Data": initData },
    }), testEnv, new URL("https://x/public/api/gallery"), null);
    expect(gallery.status).toBe(200);
    const galleryBody = await gallery.json();
    expect(galleryBody.assets).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: assetId, kind: "signed_preview", url: `/public/api/photo/${assetId}` }),
    ]));
    const photo = await handlePublicApi(new Request(`https://x/public/api/photo/${assetId}`, {
      method: "GET", headers: { "X-Telegram-Init-Data": initData },
    }), testEnv, new URL(`https://x/public/api/photo/${assetId}`), null);
    expect(photo.status).toBe(200);
    expect(photo.headers.get("Content-Type")).toContain("image/jpeg");
    expect(new Uint8Array(await photo.arrayBuffer())).toEqual(new Uint8Array([0xff, 0xd8, 0xff]));
    const historicalHdRowAfter = await inTx((sql) => sql.exec(`SELECT * FROM pub_hd_unlocks WHERE id='legacy-hd-row'`).one());
    expect(historicalHdRowAfter).toEqual(historicalHdRowBefore);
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
      const u = pub.ensureUser(sql, 2001, T0);
      pub.confirmAge(sql, u.id, T0);
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "q1", requestHash: "h", isBoss: true, now: T0 });
      const first = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t1", now: T0 });
      const second = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t2", now: T0 + 1000 });
      expect(first.claimed).toBe(true);
      expect(second.claimed).toBe(false);
      const stale = pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "t3", now: T0 + 6 * 60 * 1000 });
      expect(stale.claimed).toBe(true);
      expect(pub.getJobForOwner(sql, u.id, a.job.id).job.status).toBe("running");
      const stranger = pub.ensureUser(sql, 2002, T0);
      pub.confirmAge(sql, stranger.id, T0);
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
      const u = pub.ensureUser(sql, 2003, T0);
      pub.confirmAge(sql, u.id, T0);
      for (let i = 0; i < 10; i++) {
        const r = pub.reserveAssistant(sql, { ownerId: u.id, idempotencyKey: `a${i}`, now: T0 });
        expect(r.source).toBe("free_rolling");
        pub.settleAssistant(sql, { ownerId: u.id, source: r.source, eventId: r.eventId, success: true, now: T0 });
      }
      expect(pub.reserveAssistant(sql, { ownerId: u.id, idempotencyKey: "a11", now: T0 }).error).toBe("insufficient_resource");
      expect(pub.getBalances(sql, u.id, T0 + 24 * 3600 * 1000).free_assistant_messages.available).toBe(10);
      const u2 = pub.ensureUser(sql, 2004, T0);
      pub.confirmAge(sql, u2.id, T0);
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
      const u = pub.ensureUser(sql, 2007, T0);
      pub.confirmAge(sql, u.id, T0);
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
    expect(cannedAssistantReply("сколько стоит max?")).toContain("10 ⭐");
    expect(cannedAssistantReply("сколько стоит max?")).toContain("12 ⭐");
    expect(cannedAssistantReply("какие лимиты бесплатно?")).toContain("2 обычных фото");
    expect(cannedAssistantReply("какие лимиты бесплатно?")).toContain("10 сообщений помощника");
    expect(cannedAssistantReply("придумай образ пирата на закате")).toBeNull();
    expect(cannedAssistantReply("привет", "prompt")).toBeNull();
  });

  it("rate limit per user bucket", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2005, T0);
      pub.confirmAge(sql, u.id, T0);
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
      const u = pub.ensureUser(sql, 2006, T0);
      pub.confirmAge(sql, u.id, T0);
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
    await inTx((sql) => { const u = pub.ensureUser(sql, 3001, Date.now()); pub.confirmAge(sql, u.id, Date.now()); });
    const lost = await call({ recipeId: "street_fashion", resource: "paid", paidLevel: "max", imageDataUrl: null, hasPhoto: true });
    expect(lost.status).toBe(400);
    expect((await lost.json()).error_code).toBe("upload_missing");
    const corrupt = await call({ recipeId: "street_fashion", resource: "paid", paidLevel: "max", imageDataUrl: "data:image/jpeg;base64," + "A".repeat(2000), hasPhoto: true });
    expect(corrupt.status).toBe(400);
    expect((await corrupt.json()).error_code).toBe("upload_invalid");
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 3001, Date.now());
      pub.confirmAge(sql, u.id, T0);
      const jobs = sql.exec(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=?`, u.id).toArray()[0].n;
      expect(jobs).toBe(0);
      expect(pub.getBalances(sql, u.id).photo_credits).toBe(0);
    });
  });

  it("all looks single model: red dress passes path", async () => {
    const initData = await signInitDataForTest(
      { auth_date: String(Math.floor(Date.now() / 1000)), user: JSON.stringify({ id: 3003, first_name: "F" }) }, "pubtoken");
    const testEnv = { ...env, PUBLIC_TELEGRAM_BOT_TOKEN: "pubtoken", BOSS_TELEGRAM_IDS: "3003" };
    await inTx((sql) => { const u = pub.ensureUser(sql, 3003, Date.now()); pub.confirmAge(sql, u.id, Date.now()); });
    const res = await handlePublicApi(new Request("https://x/public/api/generations", {
      method: "POST", headers: { "Content-Type": "application/json", "X-Telegram-Init-Data": initData, "Idempotency-Key": crypto.randomUUID() },
      body: JSON.stringify({ recipeId: "woman_red_dress", resource: "paid", paidLevel: "max", imageDataUrl: "data:image/jpeg;base64," + SHOWCASE_IMAGES["woman-red-dress"], hasPhoto: true }),
    }), testEnv, new URL("https://x/public/api/generations"), null);
    expect(res.status).toBe(202);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.job.kind).toBe("paid_clean");
    expect(body.job.paid_level).toBe("max");
    expect(body.job.recipe_id).toBe("woman_red_dress");
  });

  it("processing crash lands in journal as coded definite failure, refunded", async () => {
    const jobId = await inTx((sql) => {
      const u = pub.ensureUser(sql, 3002, Date.now());
      pub.confirmAge(sql, u.id, T0);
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
    await inTx((sql) => { const u = pub.ensureUser(sql, 3005, Date.now()); pub.confirmAge(sql, u.id, Date.now()); });
    const man = "data:image/jpeg;base64," + SHOWCASE_IMAGES["man-suspenders"];
    const woman = "data:image/jpeg;base64," + SHOWCASE_IMAGES["cover"];
    const corruptSecond = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: "data:image/jpeg;base64," + "A".repeat(8000), hasSecondPhoto: true });
    expect(corruptSecond.status).toBe(400);
    expect((await corruptSecond.json()).error_code).toBe("upload_invalid");
    const lostSecond = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: null, hasSecondPhoto: true });
    expect(lostSecond.status).toBe(400);
    expect((await lostSecond.json()).error_code).toBe("upload_missing");
    // Pair cannot be free and quality is removed, boss (3005) included;
    // one ordinary photo on Muse still works.
    const pairFree = await call({ recipeId: "pair_morning", resource: "free_rolling", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pairFree.status).toBe(400);
    expect((await pairFree.json()).error_code).toBe("pair_not_free");
    const pairQuality = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "quality", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pairQuality.status).toBe(400);
    expect((await pairQuality.json()).error_code).toBe("model_removed");
    const soloFree = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "max", imageDataUrl: man, hasPhoto: true });
    expect(soloFree.status).toBe(400);
    expect((await soloFree.json()).error_code).toBe("pair_photos_required");
    // No checkbox: server rejects two photos before any job/reserve.
    const pairNoConsent = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "max", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true });
    expect(pairNoConsent.status).toBe(400);
    expect((await pairNoConsent.json()).error_code).toBe("pair_consent_required");
    const pair = await call({ recipeId: "pair_morning", resource: "paid", paidLevel: "max", prompt: "client text", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(pair.status).toBe(202);
    const body = await pair.json();
    expect(body.job.input_count).toBe(2);
    expect(body.job.pair_consent_confirmed).toBe(1);
    expect(body.job.second_input_hash).toBeTruthy();
    expect(body.job.prompt_snapshot).toContain("A man remains a man and a woman remains a woman");
    expect(body.job.prompt_snapshot).toContain("Never swap their faces, genders or identities");
    expect(body.job.prompt_snapshot).not.toContain("invented");
    const romanticFree = await call({ recipeId: "pair_morning", resource: "free_rolling", paidLevel: "max", imageDataUrl: man, hasPhoto: true, secondImageDataUrl: woman, hasSecondPhoto: true, pairConsent: true });
    expect(romanticFree.status).toBe(400);
    expect((await romanticFree.json()).error_code).toBe("pair_not_free");
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 3005, Date.now());
      pub.confirmAge(sql, u.id, T0);
      const jobs = sql.exec(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=?`, u.id).toArray()[0].n;
      expect(jobs).toBe(1); // only the valid pair; rejects created none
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
    expect(sent[1].text).not.toContain("Muse");
    expect(sent[1].text).toContain("2 обычных фото в день бесплатно");
    expect(appHtml()).toContain("bot_closed");
  });
});
