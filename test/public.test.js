import { describe, it, expect } from "vitest";
import { env, runInDurableObject } from "cloudflare:test";
import { verifyInitData, signInitDataForTest } from "../src/public/init-data.js";
import { generatePaid } from "../src/public/replicate.js";
import { PAID_LEVELS, PACKAGES, FREE_GENERATIONS_LIMIT, generationCredits, resolvePaidLevel } from "../src/public/tariffs.js";
import { MIGRATIONS } from "../src/migrations.js";
import * as pub from "../src/public/store.js";
import { isBoss, runFluxFree, collageTwoInputs } from "../src/public/flux.js";
import { SHOWCASE_IMAGES } from "../src/public/images.js";
import { freeRecipePrompt, LOOKS, IDENTITY_PROMPT, twoPhotoPrompt } from "../src/public/recipes.js";

const stub = () => env.THREE_DROTS_COORDINATOR.get(env.THREE_DROTS_COORDINATOR.idFromName("main"));
async function inTx(fn) {
  return runInDurableObject(stub(), (instance) =>
    instance.ctx.storage.transactionSync(() => fn(instance.ctx.storage.sql)));
}
const T0 = Date.UTC(2026, 11, 19, 12, 0, 0);
function grantCredits(sql, ownerId, amount, now = T0) {
  sql.exec(`INSERT INTO pub_balances (owner_user_id, resource_kind, available, reserved, updated_at) VALUES (?, 'photo_credits', ?, 0, ?)
    ON CONFLICT(owner_user_id, resource_kind) DO UPDATE SET available=available+excluded.available, updated_at=excluded.updated_at`, ownerId, amount, now);
}
function seedLegacyFreeJob(sql, ownerId, key, now = T0) {
  const id = "job_legacy_" + key;
  sql.exec(`INSERT INTO pub_generation_jobs (id, owner_user_id, kind, resource_kind, status, prompt_snapshot, idempotency_key, request_hash, created_at, input_kind, input_count)
    VALUES (?, ?, 'free_signed', 'free_rolling', 'queued', 'legacy', ?, 'h', ?, 'none', 0)`, id, ownerId, key, now);
  return { job: { id } };
}

describe("public generator slice 1", () => {
  it("initData: valid signature passes, tampered and expired fail", async () => {
    const fields = { auth_date: String(Math.floor(T0 / 1000)), user: JSON.stringify({ id: 777, first_name: "A" }) };
    const signed = await signInitDataForTest(fields, "pubtoken");
    expect((await verifyInitData(signed, "pubtoken", { now: T0 })).telegramUserId).toBe(777);
    expect((await verifyInitData(signed.replace("777", "778"), "pubtoken", { now: T0 })).ok).toBe(false);
    expect((await verifyInitData(signed, "pubtoken", { now: T0 + 25 * 3600 * 1000 })).error).toBe("init_data_expired");
    expect((await verifyInitData(signed, "othertoken", { now: T0 })).ok).toBe(false);
  });

  it("single model: 2 free Muse photos, quality rejected, paid single 10", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 1001, T0);
      pub.confirmAge(sql, u.id, T0);
      grantCredits(sql, u.id, 26);
      expect(FREE_GENERATIONS_LIMIT).toBe(2);
      expect(pub.getBalances(sql, u.id, T0).free_generations).toMatchObject({ available: 2, limit: 2 });
      const free = pub.createGeneration(sql, { ownerId: u.id, prompt: "cat", resource: "free_rolling", paidLevel: "max", idempotencyKey: "free-muse", requestHash: "hf", now: T0 });
      expect(free.error).toBeUndefined(); expect(free.job.kind).toBe("paid_clean"); expect(free.job.resource_kind).toBe("free_rolling"); expect(free.job.paid_level).toBe("max");
      expect(pub.getBalances(sql, u.id, T0).free_generations.available).toBe(1);
      pub.claimGeneration(sql, { jobId: free.job.id, claimToken: "free-token", now: T0 });
      const freeDone = pub.finishGeneration(sql, { jobId: free.job.id, claimToken: "free-token", outcome: "success", outputUrl: "https://img/free.jpg", model: "muse-image-2.0", now: T0 });
      expect(freeDone.assets).toHaveLength(1); expect(freeDone.assets[0].kind).toBe("paid_clean");
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "cat", resource: "paid", paidLevel: "quality", idempotencyKey: "removed-quality", requestHash: "h", now: T0 }).error).toBe("model_removed");
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(26);
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "cat", resource: "paid", paidLevel: "max", idempotencyKey: "k1", requestHash: "h1", now: T0 });
      const dup = pub.createGeneration(sql, { ownerId: u.id, prompt: "cat", resource: "paid", paidLevel: "max", idempotencyKey: "k1", requestHash: "h1", now: T0 });
      expect(dup.cached).toBe(true); expect(dup.job.id).toBe(a.job.id);
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "dog", resource: "paid", paidLevel: "max", idempotencyKey: "k1", requestHash: "h2", now: T0 }).error).toBe("idempotency_conflict");
      pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "test-token", now: T0 }); const done = pub.finishGeneration(sql, { jobId: a.job.id, claimToken: "test-token", outcome: "success", outputUrl: "https://img/1.jpg", model: "muse-image-2.0", now: T0 });
      expect(done.job.status).toBe("ready");
      expect(done.assets).toHaveLength(1); expect(done.assets[0].kind).toBe("paid_clean");
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(16);
    });
  });

  it("free Muse limit: two per 24h, failure returns slot, third rejected", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 1010, T0);
      pub.confirmAge(sql, u.id, T0);
      for (let i = 0; i < 2; i++) {
        const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "free-limit-" + i, requestHash: "h" + i, now: T0 });
        expect(a.error).toBeUndefined();
        pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "ct-free-" + i, now: T0 });
        pub.finishGeneration(sql, { jobId: a.job.id, claimToken: "ct-free-" + i, outcome: "success", outputUrl: "https://img/free" + i + ".jpg", model: "muse-image-2.0", now: T0 });
      }
      expect(pub.getBalances(sql, u.id, T0).free_generations.available).toBe(0);
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "free-limit-3", requestHash: "h3", now: T0 }).error).toBe("insufficient_resource");
      expect(pub.getBalances(sql, u.id, T0 + 24 * 3600 * 1000 + 1).free_generations.available).toBe(2);
      const v = pub.ensureUser(sql, 1011, T0);
      pub.confirmAge(sql, v.id, T0);
      const failed = pub.createGeneration(sql, { ownerId: v.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "free-fail", requestHash: "hf", now: T0 });
      pub.claimGeneration(sql, { jobId: failed.job.id, claimToken: "ct-free-fail", now: T0 });
      pub.finishGeneration(sql, { jobId: failed.job.id, claimToken: "ct-free-fail", outcome: "definite_failure", errorCode: "PROVIDER_FAILED", now: T0 });
      expect(pub.getBalances(sql, v.id, T0).free_generations.available).toBe(2);
    });
  });

  it("definite failure refunds, unknown holds reserve", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 1002, T0);
      pub.confirmAge(sql, u.id, T0);
      grantCredits(sql, u.id, 26);
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "f1", requestHash: "h", now: T0 });
      pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "test-token", now: T0 }); const failed = pub.finishGeneration(sql, { jobId: a.job.id, claimToken: "test-token", outcome: "definite_failure", errorCode: "PROVIDER_FAILED", now: T0 });
      expect(failed.refunded).toBe(true);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(26);
      const b = pub.createGeneration(sql, { ownerId: u.id, prompt: "y", resource: "paid", paidLevel: "max", idempotencyKey: "f2", requestHash: "h", now: T0 });
      pub.claimGeneration(sql, { jobId: b.job.id, claimToken: "test-token", now: T0 }); const unknown = pub.finishGeneration(sql, { jobId: b.job.id, claimToken: "test-token", outcome: "unknown", errorCode: "PROVIDER_TIMEOUT_UNKNOWN", now: T0 });
      expect(unknown.refunded).toBe(false);
      expect(unknown.job.reconciliation_deadline).toBeGreaterThan(T0);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(16);
    });
  });

  it("owner isolation: foreign asset and sealed clean original forbidden", async () => {
    await inTx((sql) => {
      const owner = pub.ensureUser(sql, 1003, T0);
      pub.confirmAge(sql, owner.id, T0);
      const stranger = pub.ensureUser(sql, 1004, T0);
      pub.confirmAge(sql, stranger.id, T0);
      const a = seedLegacyFreeJob(sql, owner.id, "o1");
      pub.claimGeneration(sql, { jobId: a.job.id, claimToken: "test-token", now: T0 }); const done = pub.finishGeneration(sql, { jobId: a.job.id, claimToken: "test-token", outcome: "success", outputUrl: "https://img/2.jpg", now: T0 });
      expect(pub.getAssetForOwner(sql, stranger.id, done.assets[0].id).error).toBe("forbidden_owner");
      const clean = sql.exec(`SELECT id FROM pub_photo_assets WHERE generation_job_id=? AND kind='clean_original'`, a.job.id).one();
      expect(pub.getAssetForOwner(sql, owner.id, clean.id).error).toBe("forbidden_owner");
      expect(pub.galleryAssets(sql, stranger.id)).toHaveLength(0);
    });
  });

  it("Stars payment idempotent: double webhook grants once, 100 package = 100 credits + 100 messages", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 1005, T0);
      pub.confirmAge(sql, u.id, T0);
      const { order } = pub.createOrder(sql, { ownerId: u.id, packageCode: "stars_100", now: T0 });
      const pay = { ownerId: u.id, invoicePayload: order.invoice_payload, currency: "XTR", totalAmount: 100, telegramPaymentChargeId: "charge_1", now: T0 };
      expect(pub.validatePreCheckout(sql, { ownerId: u.id, invoicePayload: order.invoice_payload, currency: "XTR", totalAmount: 100, now: T0 }).ok).toBe(true);
      const first = pub.applySuccessfulPayment(sql, pay);
      const second = pub.applySuccessfulPayment(sql, pay);
      expect(second.cached).toBe(true);
      expect(first.balances.photo_credits).toBe(100);
      expect(pub.getBalances(sql, u.id, T0).assistant_messages).toBe(100);
      const bad = pub.createOrder(sql, { ownerId: u.id, packageCode: "stars_10", now: T0 }).order;
      expect(pub.createOrder(sql, { ownerId: u.id, packageCode: "stars_7", now: T0 }).error).toBe("validation_error");
      expect(pub.createOrder(sql, { ownerId: u.id, packageCode: "stars_13", now: T0 }).error).toBe("validation_error");
      expect(pub.validatePreCheckout(sql, { ownerId: u.id, invoicePayload: bad.invoice_payload, currency: "XTR", totalAmount: 999, now: T0 }).ok).toBe(false);
    });
  });

  it("referral +5 is credited only after friend first payment", async () => {
    await inTx((sql) => {
      const inviter = pub.ensureUser(sql, 1006, T0);
      pub.confirmAge(sql, inviter.id, T0);
      const r1 = pub.creditReferral(sql, { invitedTelegramId: 1007, referralCode: inviter.referral_code, now: T0 });
      expect(r1).toMatchObject({ credited: false, attributed: true });
      expect(pub.getBalances(sql, inviter.id, T0).photo_credits).toBe(0);
      expect(pub.getBalances(sql, inviter.id, T0).referral_hd_credits).toBe(0);
      const friend = pub.ensureUser(sql, 1007, T0);
      pub.confirmAge(sql, friend.id, T0);
      const { order } = pub.createOrder(sql, { ownerId: friend.id, packageCode: "stars_10", now: T0 });
      const paid = pub.applySuccessfulPayment(sql, { ownerId: friend.id, invoicePayload: order.invoice_payload, currency: "XTR", totalAmount: 10, telegramPaymentChargeId: "charge_friend_10", now: T0 });
      expect(paid.referral_reward).toMatchObject({ inviter_user_id: inviter.id, credits: 5 });
      expect(pub.getBalances(sql, inviter.id, T0).photo_credits).toBe(5);
      const { order: order2 } = pub.createOrder(sql, { ownerId: friend.id, packageCode: "stars_12", now: T0 });
      const paid2 = pub.applySuccessfulPayment(sql, { ownerId: friend.id, invoicePayload: order2.invoice_payload, currency: "XTR", totalAmount: 12, telegramPaymentChargeId: "charge_friend_12", now: T0 });
      expect(paid2.referral_reward).toBeNull();
      expect(pub.getBalances(sql, inviter.id, T0).photo_credits).toBe(5);
      // Attribution has no 24h cap now; reward waits for each friend's payment.
      const r2 = pub.creditReferral(sql, { invitedTelegramId: 1008, referralCode: inviter.referral_code, now: T0 + 1000 });
      expect(r2).toMatchObject({ credited: false, attributed: true });
      expect(pub.creditReferral(sql, { invitedTelegramId: 1007, referralCode: inviter.referral_code, now: T0 + 25 * 3600 * 1000 }).credited).toBe(false);
      // Existing referral resource remains available for ordinary generation.
      sql.exec(`INSERT INTO pub_balances (owner_user_id, resource_kind, available, reserved, updated_at) VALUES (?, 'referral_hd_credits', 1, 0, ?)`, inviter.id, T0);
      expect(pub.getBalances(sql, inviter.id, T0).referral_hd_credits).toBe(1);
      const referralGeneration = pub.createGeneration(sql, { ownerId: inviter.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "referral-generation", requestHash: "ref-h", now: T0 });
      expect(referralGeneration.ok).toBe(true);
      expect(referralGeneration.job.kind).toBe("paid_clean");
      expect(referralGeneration.job.resource_kind).toBe("paid_referral");
      expect(referralGeneration.job.paid_level).toBe("max");
      expect(referralGeneration.job.credit_amount).toBe(1);
      expect(sql.exec(`SELECT resource_kind, operation, amount, related_type FROM pub_ledger WHERE owner_user_id=? AND related_id=?`, inviter.id, referralGeneration.job.id).toArray()).toEqual([
        { resource_kind: "referral_hd_credits", operation: "reserve", amount: -1, related_type: "generation_job" },
      ]);
      const referralDuplicate = pub.createGeneration(sql, { ownerId: inviter.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "referral-generation", requestHash: "ref-h", now: T0 + 1 });
      expect(referralDuplicate.cached).toBe(true);
      expect(referralDuplicate.job.id).toBe(referralGeneration.job.id);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM pub_ledger WHERE owner_user_id=? AND resource_kind='referral_hd_credits' AND related_type='generation_job'`, inviter.id).one().n).toBe(1);
      expect(pub.getBalances(sql, inviter.id, T0).referral_hd_credits).toBe(0);
    });
  });

  it("paid model: only Muse Image 2 for new jobs, legacy quality can finish, invalid rejected", async () => {
    expect(Object.keys(PAID_LEVELS)).toEqual(["max"]);
    expect(resolvePaidLevel("quality")).toBeNull();
    expect(resolvePaidLevel()).toBe(PAID_LEVELS.max);
    expect(resolvePaidLevel("seedream")).toBeNull();
    const bodies = [];
    const fetchImpl = async (url, opts) => { bodies.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ id: "p1", status: "failed", error: "content moderation blocked" }) }; };
    const moderated = await generatePaid({ env: { REPLICATE_API_TOKEN: "t" }, level: "quality", prompt: "x", imageUrl: "data:image/jpeg;base64,AA==", fetchImpl });
    expect(moderated.outcome).toBe("moderated"); expect(moderated.attempts).toBe(1); expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toContain("prunaai/p-image-2");
    expect(bodies[0].body.input).toMatchObject({ mode: "quality", aspect_ratio: "3:4", megapixels: 2, enable_safety_filter: true, enable_output_moderation: true, images: ["data:image/jpeg;base64,AA=="] });
    const maxCalls = [];
    const max = await generatePaid({ env: { MODEL_API_KEY: "meta-key" }, level: "max", prompt: "couple", imageUrls: ["data:image/jpeg;base64,MAN", "data:image/jpeg;base64,WOMAN"], ownerId: 42, jobId: "job-max", fetchImpl: async (url, opts) => { maxCalls.push({ url, headers: opts.headers, body: JSON.parse(opts.body) }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ id: "m1", data: [{ b64_json: "/9j/" }], output_format: "jpeg", size: "1216x1632" }) }; } });
    expect(max.outcome).toBe("success"); expect(max.model).toBe("muse-image-2.0"); expect(max.contentType).toBe("image/jpeg"); expect(max.outputBytes).toBeInstanceOf(Uint8Array);
    expect(maxCalls).toHaveLength(1); expect(maxCalls[0].url).toBe("https://api.meta.ai/v1/images/edits");
    expect(maxCalls[0].headers.Authorization).toBe("Bearer meta-key");
    expect(maxCalls[0].body).toMatchObject({ model: "muse-image-2.0", size: "1216x1632", output_format: "jpeg", response_format: "b64_json", images: [{ image_url: "data:image/jpeg;base64,MAN" }, { image_url: "data:image/jpeg;base64,WOMAN" }] });
    expect(maxCalls[0].body.prompt).toContain("@Image1"); expect(maxCalls[0].body.prompt).toContain("@Image2");
    expect(maxCalls[0].body.safety_identifier).toMatch(/^[0-9a-f]{32}$/); expect(maxCalls[0].body.safety_identifier).not.toContain("42");
    const noPhotoCalls = [];
    const noPhoto = await generatePaid({ env: { MODEL_API_KEY: "meta-key" }, level: "max", prompt: "portrait", ownerId: 42, fetchImpl: async (url, opts) => { noPhotoCalls.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ data: [{ b64_json: "/9j/" }] }) }; } });
    expect(noPhoto.outcome).toBe("success"); expect(noPhotoCalls[0].url).toBe("https://api.meta.ai/v1/images/generations"); expect(noPhotoCalls[0].body.images).toBeUndefined();
    const metaModerated = await generatePaid({ env: { MODEL_API_KEY: "meta-key" }, level: "max", prompt: "x", fetchImpl: async () => ({ ok: false, status: 400, headers: { get: () => null }, json: async () => ({ error: { code: "content_policy_violation" } }) }) });
    expect(metaModerated.outcome).toBe("moderated"); expect(metaModerated.errorCode).toBe("MODERATION_REJECTED"); expect(metaModerated.attempts).toBe(1);
    let missingCalls = 0;
    const missing = await generatePaid({ env: {}, level: "max", prompt: "x", fetchImpl: async () => { missingCalls++; } });
    expect(missing.outcome).toBe("definite_failure"); expect(missing.errorCode).toBe("MODEL_API_KEY_MISSING"); expect(missingCalls).toBe(0);
    const pair = await generatePaid({ env: { REPLICATE_API_TOKEN: "t" }, level: "quality", prompt: "couple", imageUrls: ["data:image/jpeg;base64,MAN", "data:image/jpeg;base64,WOMAN"], fetchImpl: async (url, opts) => { bodies.push({ url, body: JSON.parse(opts.body) }); return { ok: true, status: 200, json: async () => ({ id: "p3", status: "succeeded", output: "https://img/pair.jpg" }) }; } });
    expect(pair.outcome).toBe("success");
    expect(bodies[1].body.input.images).toEqual(["data:image/jpeg;base64,MAN", "data:image/jpeg;base64,WOMAN"]);
    let calls = 0;
    const invalid = await generatePaid({ env: { REPLICATE_API_TOKEN: "t" }, level: "banana", prompt: "x", fetchImpl: async () => { calls++; } });
    expect(invalid.errorCode).toBe("PAID_LEVEL_INVALID"); expect(calls).toBe(0);
    const timeout = await generatePaid({ env: { REPLICATE_API_TOKEN: "t" }, level: "quality", prompt: "x", fetchImpl: async () => { throw new Error("timeout"); } });
    expect(timeout.outcome).toBe("unknown"); expect(timeout.attempts).toBe(1);
  });

  it("star credits: single 10, pair 12, packages 10/12/100, exact refund", async () => {
    expect(PAID_LEVELS.quality).toBeUndefined();
    expect(PAID_LEVELS.max.credits).toBe(10);
    expect(PAID_LEVELS.max.pairCredits).toBe(12);
    expect(generationCredits(0)).toBe(10); expect(generationCredits(1)).toBe(10); expect(generationCredits(2)).toBe(12);
    expect(PACKAGES.stars_7).toBeUndefined(); expect(PACKAGES.stars_13).toBeUndefined();
    expect(PACKAGES.stars_10).toMatchObject({ stars: 10, credits: 10 });
    expect(PACKAGES.stars_12).toMatchObject({ stars: 12, credits: 12 });
    expect(PACKAGES.stars_100).toMatchObject({ stars: 100, credits: 100, assistantMessages: 100 });
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2005, T0);
      pub.confirmAge(sql, u.id, T0);
      const { order } = pub.createOrder(sql, { ownerId: u.id, packageCode: "stars_10", now: T0 });
      pub.applySuccessfulPayment(sql, { ownerId: u.id, invoicePayload: order.invoice_payload, currency: "XTR", totalAmount: 10, telegramPaymentChargeId: "charge_10", now: T0 });
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(10);
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "seedream", idempotencyKey: "badlevel", requestHash: "h", now: T0 }).error).toBe("paid_level_invalid");
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "quality", idempotencyKey: "qlevel", requestHash: "h", now: T0 }).error).toBe("model_removed");
      // Pair cannot sneak into free, and client cannot choose its price.
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", recipeId: "pair_morning", resource: "free_rolling", paidLevel: "max", idempotencyKey: "freepair", requestHash: "h", hasInput: true, inputHash: "a", secondInputHash: "b", pairConsentConfirmed: true, now: T0 }).error).toBe("pair_not_free");
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(10);
      const q = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "qlevel", requestHash: "h", now: T0 });
      expect(q.job.paid_level).toBe("max"); expect(q.job.credit_amount).toBe(10);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
      const dup = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "qlevel", requestHash: "h", now: T0 });
      expect(dup.cached).toBe(true); expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
      pub.claimGeneration(sql, { jobId: q.job.id, claimToken: "ctq", now: T0 });
      const done = pub.finishGeneration(sql, { jobId: q.job.id, claimToken: "ctq", outcome: "moderated", errorCode: "MODERATION_REJECTED", model: "muse-image-2.0", now: T0 });
      expect(done.refunded).toBe(true); expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(10);
      grantCredits(sql, u.id, 2);
      const pair = pub.createGeneration(sql, { ownerId: u.id, prompt: "pair", recipeId: "pair_morning", resource: "paid", paidLevel: "max", idempotencyKey: "pair12", requestHash: "hp", hasInput: true, inputHash: "a", secondInputHash: "b", pairConsentConfirmed: true, now: T0 });
      expect(pair.job.credit_amount).toBe(12); expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
      pub.claimGeneration(sql, { jobId: pair.job.id, claimToken: "ctp", now: T0 });
      pub.finishGeneration(sql, { jobId: pair.job.id, claimToken: "ctp", outcome: "success", outputUrl: "https://img/pair12.jpg", model: "muse-image-2.0", now: T0 });
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
    });
  });

  it("old 7-star order snapshot still fulfills without restoring HD unlock", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2007, T0);
      pub.confirmAge(sql, u.id, T0);
      sql.exec(`INSERT INTO pub_orders (id, owner_user_id, package_code, stars_amount, entitlements_snapshot, invoice_payload, status, created_at, expires_at)
        VALUES ('order_old_7', ?, 'stars_7', 7, ?, 'puborder:order_old_7', 'created', ?, ?)`, u.id, JSON.stringify({ code: "stars_7", stars: 7, credits: 7, assistantMessages: 0 }), T0, T0 + 3600000);
      pub.applySuccessfulPayment(sql, { ownerId: u.id, invoicePayload: "puborder:order_old_7", currency: "XTR", totalAmount: 7, telegramPaymentChargeId: "charge_old_7", now: T0 });
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(7);
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "max7", requestHash: "h", now: T0 }).error).toBe("insufficient_resource");
      const legacy = seedLegacyFreeJob(sql, u.id, "u7free");
      pub.claimGeneration(sql, { jobId: legacy.job.id, claimToken: "ct7", now: T0 });
      const done = pub.finishGeneration(sql, { jobId: legacy.job.id, claimToken: "ct7", outcome: "success", outputUrl: "https://img/7.jpg", now: T0 });
      expect(done.assets[0].kind).toBe("signed_preview");
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(7);
    });
  });

  it("migration v22: legacy photo credits convert x13 incl. reserved job", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2008, T0);
      pub.confirmAge(sql, u.id, T0);
      sql.exec(`INSERT INTO pub_balances (owner_user_id, resource_kind, available, reserved, updated_at) VALUES (?, 'photo_credits', 2, 1, ?)`, u.id, T0);
      sql.exec(`INSERT INTO pub_generation_jobs (id, owner_user_id, kind, resource_kind, status, prompt_snapshot, idempotency_key, request_hash, created_at, paid_level, credit_amount) VALUES ('job_legacy_v22', ?, 'paid_clean', 'paid', 'queued', 'x', 'legacyv22', 'h', ?, 'quality', NULL)`, u.id, T0);
      MIGRATIONS.find(m => m.version === 22).apply(sql, T0);
      const bal = sql.exec(`SELECT available, reserved FROM pub_balances WHERE owner_user_id=? AND resource_kind='photo_credits'`, u.id).one();
      expect(bal.available).toBe(26);
      expect(bal.reserved).toBe(13);
      const job = sql.exec(`SELECT credit_amount FROM pub_generation_jobs WHERE id='job_legacy_v22'`).one();
      expect(job.credit_amount).toBe(13);
      pub.claimGeneration(sql, { jobId: "job_legacy_v22", claimToken: "ctlegacy", now: T0 });
      const done = pub.finishGeneration(sql, { jobId: "job_legacy_v22", claimToken: "ctlegacy", outcome: "definite_failure", errorCode: "PROVIDER_FAILED", now: T0 });
      expect(done.refunded).toBe(true);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(39);
    });
  });

  it("boss flag: Muse unlimited, quality rejected, free counter untouched", async () => {
    expect(isBoss({ BOSS_TELEGRAM_IDS: "111, 222" }, 222)).toBe(true);
    expect(isBoss({ BOSS_TELEGRAM_IDS: "111" }, 222)).toBe(false);
    expect(isBoss({}, 111)).toBe(false);
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2001, T0);
      pub.confirmAge(sql, u.id, T0);
      const bossFree = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "bossfree", requestHash: "h", isBoss: true, now: T0 });
      expect(bossFree.error).toBeUndefined(); expect(bossFree.job.kind).toBe("paid_clean"); expect(bossFree.job.resource_kind).toBe("boss");
      expect(pub.getBalances(sql, u.id, T0).free_generations.available).toBe(2);
      expect(pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "quality", idempotencyKey: "bossquality", requestHash: "h", isBoss: true, now: T0 }).error).toBe("model_removed");
      for (let i = 0; i < 5; i++) {
        const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "boss" + i, requestHash: "h", isBoss: true, now: T0 });
        expect(a.error).toBeUndefined(); expect(a.job.kind).toBe("paid_clean"); expect(a.job.resource_kind).toBe("boss");
      }
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
    });
  });

  it("look presets: server prompt only, unknown recipe rejected", async () => {
    expect(freeRecipePrompt("fireplace")).toContain("fireplace");
    expect(freeRecipePrompt("undress")).toBeNull();
    expect(freeRecipePrompt(null)).toBeNull();
    expect(freeRecipePrompt("evil_custom")).toBeNull();
    expect(freeRecipePrompt("couple")).toBeNull();
    const pairPrompt = freeRecipePrompt("couple", 2);
    expect(pairPrompt).toContain("both input photos");
    expect(pairPrompt).toContain("A man remains a man and a woman remains a woman");
    expect(pairPrompt).toContain("Never swap their faces, genders or identities");
    expect(pairPrompt).not.toContain("invented");
    expect(twoPhotoPrompt("anything", "couple")).toBe(pairPrompt);
    expect(twoPhotoPrompt("viking duo", "viking")).toContain("A man remains a man");
  });

  it("26 looks: seasonal New Year first, tabs, order, identity locked server-side", async () => {
    expect(LOOKS).toHaveLength(26);
    expect(LOOKS.filter(r => r.tab === "women")).toHaveLength(15);
    expect(LOOKS.filter(r => r.tab === "pairs")).toHaveLength(6);
    expect(LOOKS.filter(r => r.tab === "men")).toHaveLength(5);
    expect(LOOKS.filter(r => r.tab === "women").slice(0,4).map(r=>r.title)).toEqual(["Красный бархат у ёлки","Белое платье с бантом","Красное платье","Деловое селфи"]);
    expect(LOOKS.filter(r => r.tab === "pairs").slice(0,4).map(r=>r.title)).toEqual(["Пара у ёлки","Утренняя пара","Под зонтом","Весёлая свадьба"]);
    expect(LOOKS.filter(r => r.tab === "men").slice(0,4).map(r=>r.title)).toEqual(["Подтяжки","Итальянский костюм","Оливковая рубашка","Теннис"]);
    expect(LOOKS.filter(r => r.tab === "men").at(-1).title).toBe("Бархатный пиджак");
    expect(LOOKS.map(r=>r.id)).not.toContain("bar");
    for (const r of LOOKS) {
      const prompt = freeRecipePrompt(r.id, r.pair ? 2 : 1);
      expect(prompt.startsWith(IDENTITY_PROMPT) || prompt.toLowerCase().includes("exactly two adult people")).toBe(true);
      expect(prompt).toMatch(/same face, same gender, same age|keeps their own face, gender, age/);
      expect(prompt).toContain("photorealistic");
      expect(prompt.toLowerCase()).toMatch(/no (readable )?text/);
      expect(prompt).toContain("candid");
      expect(prompt).toContain("Not a glossy doll");
      if (r.pair) {
        expect(prompt.toLowerCase()).toContain("exactly two adult people");
        expect(freeRecipePrompt(r.id, 1)).toBeNull();
      } else {
        expect(freeRecipePrompt(r.id, 2)).toBeNull();
      }
    }
  });

  it("global free cap stops free flow, paid and boss continue; stats spend", async () => {
    await inTx((sql) => {
      const a = pub.ensureUser(sql, 2101, T0);
      pub.confirmAge(sql, a.id, T0);
      const b = pub.ensureUser(sql, 2102, T0);
      pub.confirmAge(sql, b.id, T0);
      const before = pub.publicStats(sql, { now: T0, globalFreeDailyLimit: 50 }).free_today;
      const opts = { globalFreeDailyLimit: before + 1, now: T0 };
      const free = pub.createGeneration(sql, { ownerId: a.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "gfree1", requestHash: "h", ...opts });
      expect(free.error).toBeUndefined();
      const blocked = pub.createGeneration(sql, { ownerId: b.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "gfree2", requestHash: "h", ...opts });
      expect(blocked.error).toBe("free_daily_cap_reached");
      expect(pub.getBalances(sql, b.id, T0, before + 1).free_generations).toMatchObject({ available: 2, global_used_today: before + 1, global_limit: before + 1, global_available: 0 });
      grantCredits(sql, b.id, 10);
      const paid = pub.createGeneration(sql, { ownerId: b.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "gpaid", requestHash: "h", ...opts });
      expect(paid.error).toBeUndefined(); expect(pub.getBalances(sql, b.id, T0).photo_credits).toBe(0);
      const boss = pub.createGeneration(sql, { ownerId: b.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "gboss", requestHash: "h", isBoss: true, ...opts });
      expect(boss.error).toBeUndefined();
      const stats = pub.publicStats(sql, { now: T0, globalFreeDailyLimit: before + 1 });
      expect(stats.free_today).toBe(before + 1); expect(stats.free_daily_limit).toBe(before + 1);
      expect(stats.free_spend_usd_today).toBeCloseTo((before + 1) * 0.01);
      expect(stats.generations_launched_today).toBeGreaterThanOrEqual(3);
      expect(stats.generation_spend_usd_today).toBeCloseTo(stats.generations_launched_today * 0.01);
    });
  });

  it("pair recipe server validation: both photos and consent, single rejects second", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2103, T0);
      pub.confirmAge(sql, u.id, T0); grantCredits(sql, u.id, 30);
      const base = { ownerId: u.id, prompt: "x", resource: "paid", paidLevel: "max", requestHash: "h", now: T0 };
      expect(pub.createGeneration(sql, { ...base, recipeId: "pair_morning", idempotencyKey: "pv1", hasInput: true, inputHash: "a" }).error).toBe("pair_photos_required");
      expect(pub.createGeneration(sql, { ...base, recipeId: "pair_morning", idempotencyKey: "pv2", hasInput: true, inputHash: "a", secondInputHash: "b" }).error).toBe("pair_consent_required");
      expect(pub.createGeneration(sql, { ...base, recipeId: "woman_red_dress", idempotencyKey: "pv3", hasInput: true, inputHash: "a", secondInputHash: "b", pairConsentConfirmed: true }).error).toBe("pair_recipe_required");
      expect(pub.createGeneration(sql, { ...base, recipeId: "woman_red_dress", idempotencyKey: "pv4" }).error).toBe("recipe_photo_required");
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(30);
    });
  });

  it("18+ gate: no generation or spend before confirmation, idempotent confirm, boss included", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2104, T0); grantCredits(sql, u.id, 10);
      expect(u.age_confirmed_at).toBeNull();
      const rejected = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "age1", requestHash: "h", now: T0 });
      expect(rejected).toMatchObject({ error: "age_confirmation_required", status: 403 });
      expect(pub.getBalances(sql, u.id, T0)).toMatchObject({ photo_credits: 10 });
      expect(pub.getBalances(sql, u.id, T0).free_generations.available).toBe(2);
      expect(sql.exec(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=?`, u.id).toArray()[0].n).toBe(0);
      const first = pub.confirmAge(sql, u.id, T0 + 1000);
      expect(first).toMatchObject({ ok: true, age_confirmed: true, age_confirmed_at: T0 + 1000, cached: false });
      const repeat = pub.confirmAge(sql, u.id, T0 + 2000);
      expect(repeat).toMatchObject({ ok: true, age_confirmed: true, age_confirmed_at: T0 + 1000, cached: true });
      const allowed = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "age1", requestHash: "h", now: T0 + 3000 });
      expect(allowed.error).toBeUndefined();
      expect(pub.getBalances(sql, u.id, T0 + 3000).free_generations.available).toBe(1);
      const boss = pub.ensureUser(sql, 2105, T0);
      expect(pub.createGeneration(sql, { ownerId: boss.id, prompt: "x", resource: "paid", paidLevel: "max", idempotencyKey: "age-boss", requestHash: "h", isBoss: true, now: T0 }).error).toBeUndefined();
    });
  });

  it("boss Muse daily cap on paid resource, free boss job does not consume counter", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2002, T0);
      pub.confirmAge(sql, u.id, T0);
      for (let i = 0; i < 2; i++) {
        const a = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", idempotencyKey: "cap" + i, requestHash: "h", isBoss: true, bossPaidDailyLimit: 2, now: T0 });
        expect(a.error).toBeUndefined();
      }
      const third = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "paid", idempotencyKey: "cap2", requestHash: "h", isBoss: true, bossPaidDailyLimit: 2, now: T0 });
      expect(third.error).toBe("boss_paid_daily_limit");
      const free = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "capfree", requestHash: "h", isBoss: true, bossPaidDailyLimit: 2, now: T0 });
      expect(free.error).toBeUndefined(); expect(pub.getBalances(sql, u.id, T0).free_generations.available).toBe(2);
    });
  });

  it("legacy free pool reserve releases on failure; new free Muse does not use pool", async () => {
    const day = T0 + 5 * 24 * 3600 * 1000;
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2003, day);
      pub.confirmAge(sql, u.id, T0);
      const newFree = pub.createGeneration(sql, { ownerId: u.id, prompt: "x", resource: "free_rolling", paidLevel: "max", idempotencyKey: "pool-new", requestHash: "h", now: day });
      expect(newFree.error).toBeUndefined(); expect(newFree.job.kind).toBe("paid_clean");
      const dayStr = new Date(day).toISOString().slice(0, 10);
      sql.exec(`INSERT INTO pub_free_pool (day, neurons_reserved) VALUES (?,1000) ON CONFLICT(day) DO UPDATE SET neurons_reserved=1000`, dayStr);
      const b = seedLegacyFreeJob(sql, u.id, "pool2", day);
      sql.exec(`INSERT INTO pub_free_pool_reservations (job_id, day, neurons, status, created_at) VALUES (?, ?, 31, 'reserved', ?)`, b.job.id, dayStr, day);
      const claim = pub.claimGeneration(sql, { jobId: b.job.id, claimToken: "ct1", now: day });
      expect(claim.claimed).toBe(true);
      pub.finishGeneration(sql, { jobId: b.job.id, claimToken: "ct1", outcome: "definite_failure", errorCode: "FLUX_FAILED", botUsername: "PhotoDrotsBot", now: day });
      const row = sql.exec(`SELECT neurons_reserved FROM pub_free_pool WHERE day=?`, dayStr).toArray()[0];
      expect(row.neurons_reserved).toBe(969);
    });
  });

  it("legacy flux job: success bytes, failure is definite", async () => {
    const ok = await runFluxFree({ env: { AI: { run: async () => ({ image: btoa("jpegbytes") }) } }, prompt: "cat" });
    expect(ok.outcome).toBe("success"); expect(ok.outputBytes.length).toBe(9);
    const fail = await runFluxFree({ env: { AI: { run: async () => { throw new Error("quota exceeded"); } } }, prompt: "cat" });
    expect(fail.outcome).toBe("definite_failure");
    const missing = await runFluxFree({ env: {}, prompt: "cat" });
    expect(missing.outcome).toBe("definite_failure");
  });

  it("journal: input flag/bytes/hash, recipe and actual prompt with identity", async () => {
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2004, T0);
      pub.confirmAge(sql, u.id, T0);
      grantCredits(sql, u.id, 26);
      const prompt = freeRecipePrompt("street_fashion");
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt, recipeId: "street_fashion", resource: "paid", paidLevel: "max", idempotencyKey: "j1", requestHash: "h", hasInput: true, inputBytes: 123456, inputHash: "abc123", now: T0 });
      expect(a.error).toBeUndefined();
      expect(a.job.input_kind).toBe("photo");
      expect(a.job.input_bytes).toBe(123456);
      expect(a.job.input_hash).toBe("abc123");
      expect(a.job.recipe_id).toBe("street_fashion");
      expect(a.job.prompt_snapshot).toBe(prompt);
      expect(a.job.prompt_snapshot.startsWith(IDENTITY_PROMPT)).toBe(true);
      const b = pub.createGeneration(sql, { ownerId: u.id, prompt: "cat", resource: "paid", paidLevel: "max", idempotencyKey: "j2", requestHash: "h", now: T0 });
      expect(b.job.input_kind).toBe("none");
      expect(b.job.input_bytes).toBeNull();
      expect(b.job.input_hash).toBeNull();
    });
  });

  it("two photos: legacy collage still works, Muse journal records second", async () => {
    const man = "data:image/jpeg;base64," + SHOWCASE_IMAGES["man-suspenders"];
    const woman = "data:image/jpeg;base64," + SHOWCASE_IMAGES["cover"];
    const collage = collageTwoInputs(man, woman);
    expect(collage.width).toBe(500); expect(collage.height).toBe(500);
    expect(collage.bytes[0]).toBe(0xff); expect(collage.bytes[1]).toBe(0xd8);
    expect(collage.bytes.length).toBeGreaterThan(5000);
    let aiPrompt = "";
    const ok = await runFluxFree({ env: { AI: { run: async (model, opts) => { aiPrompt = await new Response(opts.multipart.body).text(); return { image: btoa("jpegbytes") }; } } }, prompt: freeRecipePrompt("couple", 2), imageDataUrl: man, secondImageDataUrl: woman });
    expect(ok.outcome).toBe("success");
    expect(aiPrompt).toContain("A man remains a man and a woman remains a woman");
    await inTx((sql) => {
      const u = pub.ensureUser(sql, 2009, T0);
      pub.confirmAge(sql, u.id, T0);
      grantCredits(sql, u.id, 12);
      const a = pub.createGeneration(sql, { ownerId: u.id, prompt: pairPromptText(), recipeId: "couple", resource: "paid", paidLevel: "max", idempotencyKey: "pair1", requestHash: "h", hasInput: true, inputBytes: 111, inputHash: "manhash", secondInputBytes: 222, secondInputHash: "womanhash", pairConsentConfirmed: true, now: T0 });
      expect(a.error).toBeUndefined();
      expect(a.job.input_count).toBe(2);
      expect(a.job.second_input_bytes).toBe(222);
      expect(a.job.second_input_hash).toBe("womanhash");
      const dup = pub.createGeneration(sql, { ownerId: u.id, prompt: pairPromptText(), recipeId: "couple", resource: "paid", paidLevel: "max", idempotencyKey: "pair1", requestHash: "h", hasInput: true, inputBytes: 111, inputHash: "manhash", secondInputBytes: 222, secondInputHash: "womanhash", pairConsentConfirmed: true, now: T0 });
      expect(dup.cached).toBe(true); expect(dup.job.id).toBe(a.job.id);
      expect(pub.getBalances(sql, u.id, T0).photo_credits).toBe(0);
    });
    function pairPromptText() { return freeRecipePrompt("couple", 2); }
  });
});
