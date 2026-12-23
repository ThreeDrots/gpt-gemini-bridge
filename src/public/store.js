// Public contour store. All functions run inside Coordinator
// transactionSync (single-threaded DO SQLite): check+reserve atomic.
// Tables pub_* (migration v13). HQ tables untouched.
import { FREE_GENERATIONS_LIMIT, FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT, GENERATION_COST_USD, FREE_ASSISTANT_LIMIT, ROLLING_WINDOW_MS, PACKAGES, BOSS_PAID_DAILY_LIMIT_DEFAULT, HD_UNLOCK_CREDITS, LEGACY_PHOTO_CREDIT_VALUE, REFERRAL_PAID_REWARD_CREDITS, generationCredits, resolvePaidLevel } from "./tariffs.js";
import { isKnownRecipe, isPairRecipe } from "./recipes.js";
import { signatureOverlayPlan } from "./signature.js";

const uid = (p) => `${p}_${crypto.randomUUID()}`;
const one = (sql, q, ...a) => sql.exec(q, ...a).toArray()[0] || null;
const all = (sql, q, ...a) => sql.exec(q, ...a).toArray();

export function ensureUser(sql, telegramUserId, now = Date.now()) {
  let user = one(sql, `SELECT * FROM pub_users WHERE telegram_user_id=?`, telegramUserId);
  if (!user) {
    const id = uid("user");
    sql.exec(`INSERT INTO pub_users (id, telegram_user_id, status, referral_code, created_at) VALUES (?,?, 'active', ?, ?)`,
      id, telegramUserId, crypto.randomUUID().replaceAll("-", "").slice(0, 16), now);
    user = one(sql, `SELECT * FROM pub_users WHERE id=?`, id);
  } else if (user.status === 'deleted') {
    sql.exec(`UPDATE pub_users SET status='active', deleted_at=NULL, age_confirmed_at=NULL, referral_code=? WHERE id=?`, crypto.randomUUID().replaceAll("-", "").slice(0, 16), user.id);
    user = one(sql, `SELECT * FROM pub_users WHERE id=?`, user.id);
  }
  return user;
}

// One-time 18+ confirmation. Idempotent: the first timestamp wins and
// repeat calls return the same confirmed state.
export function confirmAge(sql, ownerId, now = Date.now()) {
  const user = one(sql, `SELECT * FROM pub_users WHERE id=?`, ownerId);
  if (!user || user.status === 'deleted') return { error: "not_found", status: 404 };
  if (user.age_confirmed_at) return { ok: true, age_confirmed: true, age_confirmed_at: user.age_confirmed_at, cached: true };
  sql.exec(`UPDATE pub_users SET age_confirmed_at=? WHERE id=? AND age_confirmed_at IS NULL`, now, ownerId);
  const after = one(sql, `SELECT age_confirmed_at FROM pub_users WHERE id=?`, ownerId);
  return { ok: true, age_confirmed: Boolean(after?.age_confirmed_at), age_confirmed_at: after?.age_confirmed_at ?? null, cached: false };
}

function rollingState(sql, ownerId, resourceKind, limit, now) {
  const rows = all(sql, `SELECT status, returns_at FROM pub_rolling_events WHERE owner_user_id=? AND resource_kind=? AND (status='reserved' OR (status='consumed' AND returns_at>?))`, ownerId, resourceKind, now);
  const next = rows.filter(r => r.status === "consumed").map(r => r.returns_at).sort((a, b) => a - b)[0] ?? null;
  return { available: Math.max(0, limit - rows.length), limit, next_return_at: next };
}
function balance(sql, ownerId, kind) {
  return one(sql, `SELECT available, reserved FROM pub_balances WHERE owner_user_id=? AND resource_kind=?`, ownerId, kind) || { available: 0, reserved: 0 };
}
function grant(sql, ownerId, kind, amount, relatedType, relatedId, idemKey, now) {
  const inserted = sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
    VALUES (?,?,?,'grant',?,?,?,?,?) ON CONFLICT(idempotency_key) DO NOTHING RETURNING id`,
    uid("led"), ownerId, kind, amount, relatedType, relatedId, idemKey, now).toArray();
  if (!inserted.length) return false;
  sql.exec(`INSERT INTO pub_balances (owner_user_id, resource_kind, available, reserved, updated_at) VALUES (?,?,?,0,?)
    ON CONFLICT(owner_user_id, resource_kind) DO UPDATE SET available=available+excluded.available, updated_at=excluded.updated_at`,
    ownerId, kind, amount, now);
  return true;
}

const utcDayStart = (now) => Date.parse(new Date(now).toISOString().slice(0, 10) + "T00:00:00Z");
function globalFreeState(sql, now, limit = FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT) {
  const cap = Number.isInteger(limit) && limit >= 0 ? limit : FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT;
  const used = one(sql, `SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE resource_kind='free_rolling' AND kind='paid_clean' AND created_at>=? AND status NOT IN ('failed_definite','moderated')`, utcDayStart(now))?.n ?? 0;
  return { used_today: used, limit: cap, available: Math.max(0, cap - used), spend_usd_today: Math.round(used * GENERATION_COST_USD * 100) / 100 };
}

export function getBalances(sql, ownerId, now = Date.now(), globalFreeDailyLimit = FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT) {
  const free = rollingState(sql, ownerId, "free_generation", FREE_GENERATIONS_LIMIT, now);
  const globalFree = globalFreeState(sql, now, globalFreeDailyLimit);
  return {
    free_generations: { ...free, global_available: globalFree.available, global_limit: globalFree.limit, global_used_today: globalFree.used_today },
    free_assistant_messages: rollingState(sql, ownerId, "free_assistant_message", FREE_ASSISTANT_LIMIT, now),
    photo_credits: balance(sql, ownerId, "photo_credits").available,
    referral_hd_credits: balance(sql, ownerId, "referral_hd_credits").available,
    assistant_messages: balance(sql, ownerId, "assistant_messages").available,
    referral_reward: { available: true, next_return_at: null },
    server_time: now,
  };
}

const utcDay = (now) => new Date(now).toISOString().slice(0, 10);
function releaseFreePool(sql, jobId) {
  const r = one(sql, `SELECT * FROM pub_free_pool_reservations WHERE job_id=? AND status='reserved'`, jobId);
  if (!r) return;
  sql.exec(`UPDATE pub_free_pool_reservations SET status='released' WHERE job_id=?`, jobId);
  sql.exec(`UPDATE pub_free_pool SET neurons_reserved=MAX(0, neurons_reserved-?) WHERE day=?`, r.neurons, r.day);
}
function consumeFreePool(sql, jobId) {
  sql.exec(`UPDATE pub_free_pool_reservations SET status='consumed' WHERE job_id=? AND status='reserved'`, jobId);
}

// Reserve one generation. resource: free_rolling | paid. Idempotent by
// (owner, idempotency_key); same key + other hash = conflict.
export function createGeneration(sql, { ownerId, prompt, recipeId = null, resource, idempotencyKey, requestHash, hasInput = false, inputBytes = null, inputHash = null, secondInputBytes = null, secondInputHash = null, pairConsentConfirmed = false, isBoss = false, bossPaidDailyLimit = BOSS_PAID_DAILY_LIMIT_DEFAULT, globalFreeDailyLimit = FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT, paidLevel = null, now = Date.now() }) {
  const inputCount = hasInput ? (secondInputHash ? 2 : 1) : 0;
  const existing = one(sql, `SELECT * FROM pub_generation_jobs WHERE owner_user_id=? AND idempotency_key=?`, ownerId, idempotencyKey);
  if (existing) {
    if (existing.request_hash !== requestHash) return { error: "idempotency_conflict", status: 409 };
    return { ok: true, job: existing, cached: true };
  }
  // 18+ gate before any reserve/spend, boss included. A rejected attempt
  // creates no job, so the same idempotency key works after confirming.
  const owner = one(sql, `SELECT age_confirmed_at FROM pub_users WHERE id=?`, ownerId);
  if (!owner?.age_confirmed_at && !isBoss) return { error: "age_confirmation_required", status: 403 };
  // Single-model switch: quality is removed. Free rolling is back only
  // as two ordinary Muse photos per 24h; a pair from two inputs is
  // never free. Existing cached/legacy jobs above/in the journal are
  // untouched and can still finish through their original provider.
  if (paidLevel === "quality") return { error: "model_removed", status: 400 };
  if (recipeId && !isKnownRecipe(recipeId)) return { error: "recipe_not_found", status: 400 };
  if (isPairRecipe(recipeId) && inputCount !== 2) return { error: "pair_photos_required", status: 400, credits_required: generationCredits(2) };
  if (recipeId && !isPairRecipe(recipeId) && inputCount === 2) return { error: "pair_recipe_required", status: 400 };
  if (recipeId && !isPairRecipe(recipeId) && inputCount !== 1) return { error: "recipe_photo_required", status: 400 };
  if (!recipeId && inputCount === 2) return { error: "pair_recipe_required", status: 400 };
  if (inputCount === 2 && !pairConsentConfirmed) return { error: "pair_consent_required", status: 400 };
  if (resource === "free_rolling" && inputCount === 2) return { error: "pair_not_free", status: 400, credits_required: generationCredits(2) };
  const paid = resource === "paid" || resource === "free_rolling" ? resolvePaidLevel(paidLevel) : null;
  if ((resource === "paid" || resource === "free_rolling") && !paid) return { error: "paid_level_invalid", status: 400 };
  const creditsRequired = generationCredits(inputCount);
  // Boss flag (server-side allowlist): unlimited, no reserve rows.
  // kind still follows the requested resource; resource_kind='boss'
  // makes release/consume no-ops.
  if (isBoss && (resource === "free_rolling" || resource === "paid")) {
    if (resource === "paid") {
      const dayStart = Date.parse(utcDay(now) + "T00:00:00Z");
      const used = one(sql, `SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE owner_user_id=? AND resource_kind='boss' AND kind='paid_clean' AND created_at>=? AND status NOT IN ('failed_definite','moderated')`, ownerId, dayStart)?.n ?? 0;
      if (used >= bossPaidDailyLimit) return { error: "boss_paid_daily_limit", status: 429, limit: bossPaidDailyLimit };
    }
    const jobId = uid("job");
    // New free Muse jobs are clean paid_clean jobs with a free_rolling
    // or boss resource. kind='free_signed' is reserved for legacy FLUX
    // jobs already in the journal, so routing/history stay intact.
    sql.exec(`INSERT INTO pub_generation_jobs (id, owner_user_id, kind, resource_kind, status, prompt_snapshot, recipe_id, idempotency_key, request_hash, created_at, input_kind, input_bytes, input_hash, paid_level, input_count, second_input_bytes, second_input_hash, pair_consent_confirmed)
      VALUES (?,?,?,?, 'queued', ?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      jobId, ownerId, "paid_clean", "boss", prompt, recipeId, idempotencyKey, requestHash, now, hasInput ? "photo" : "none", hasInput ? inputBytes : null, hasInput ? inputHash : null, paid?.level || null, inputCount, inputCount === 2 ? secondInputBytes : null, inputCount === 2 ? secondInputHash : null, inputCount === 2 && pairConsentConfirmed ? 1 : null);
    return { ok: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId) };
  }
  if (resource === "free_rolling") {
    const state = rollingState(sql, ownerId, "free_generation", FREE_GENERATIONS_LIMIT, now);
    if (state.available < 1) return { error: "insufficient_resource", status: 409, next_return_at: state.next_return_at };
    const globalFree = globalFreeState(sql, now, globalFreeDailyLimit);
    if (globalFree.available < 1) return { error: "free_daily_cap_reached", status: 429, global_free_limit: globalFree.limit, global_free_used_today: globalFree.used_today };
  } else if (resource === "paid") {
    // Server-side price: ordinary photo 10, pair from two photos 12.
    // An existing referral ticket still covers one Muse generation
    // (or an old signed-frame unlock), so old tickets are not broken.
    if (balance(sql, ownerId, "photo_credits").available < creditsRequired) {
      if (balance(sql, ownerId, "referral_hd_credits").available < 1) return { error: "insufficient_resource", status: 409, credits_required: creditsRequired };
      resource = "paid_referral";
    }
  } else return { error: "resource_choice_required", status: 400, balances: getBalances(sql, ownerId, now) };

  const jobId = uid("job");
  // Exact amount reserved from the balance, so refund/consume settle the
  // same sum even if tariffs change while the job is in flight.
  const creditAmount = resource === "paid" ? creditsRequired : resource === "paid_referral" ? 1 : null;
  sql.exec(`INSERT INTO pub_generation_jobs (id, owner_user_id, kind, resource_kind, status, prompt_snapshot, recipe_id, idempotency_key, request_hash, created_at, input_kind, input_bytes, input_hash, paid_level, credit_amount, input_count, second_input_bytes, second_input_hash, pair_consent_confirmed)
    VALUES (?,?,?,?, 'queued', ?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    jobId, ownerId, "paid_clean", resource, prompt, recipeId, idempotencyKey, requestHash, now, hasInput ? "photo" : "none", hasInput ? inputBytes : null, hasInput ? inputHash : null, paid?.level || null, creditAmount, inputCount, inputCount === 2 ? secondInputBytes : null, inputCount === 2 ? secondInputHash : null, inputCount === 2 && pairConsentConfirmed ? 1 : null);
  if (resource === "free_rolling") {
    sql.exec(`INSERT INTO pub_rolling_events (id, owner_user_id, resource_kind, related_type, related_id, status, reserved_at, idempotency_key, created_at)
      VALUES (?,?, 'free_generation','generation_job',?,'reserved',?,?,?)`, uid("evt"), ownerId, jobId, now, `gen:${idempotencyKey}`, now);
  } else {
    sql.exec(`UPDATE pub_balances SET available=available-?, reserved=reserved+?, updated_at=? WHERE owner_user_id=? AND resource_kind=? AND available>=?`, creditAmount, creditAmount, now, ownerId, resource === "paid_referral" ? "referral_hd_credits" : "photo_credits", creditAmount);
    sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
      VALUES (?,?,?,'reserve',?,'generation_job',?,?,?)`, uid("led"), ownerId, resource === "paid_referral" ? "referral_hd_credits" : "photo_credits", -creditAmount, jobId, `gen-reserve:${jobId}`, now);
  }
  return { ok: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId) };
}

export function markGenerationRunning(sql, jobId, now = Date.now()) {
  sql.exec(`UPDATE pub_generation_jobs SET status='running' WHERE id=? AND status='queued'`, jobId);
}

// Finish: success consumes; definite_failure/moderated releases (refund);
// unknown holds reserve until reconciliation deadline.
export function finishGeneration(sql, { jobId, claimToken = null, outcome, outputUrl = null, signedUrl = null, storageProvider = 'provider_url', signatureStatus = null, model = null, providerRequestId = null, errorCode = null, botUsername, now = Date.now() }) {
  const job = one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId);
  if (!job) return { error: "not_found", status: 404 };
  if (["ready", "failed_definite", "moderated"].includes(job.status)) return { ok: true, job, cached: true };
  if (!claimToken || !job.claim_token || job.claim_token !== claimToken) return { error: "stale_claim", status: 409 };
  sql.exec(`INSERT INTO pub_provider_attempts (id, owner_user_id, generation_job_id, provider, model, attempt_no, outcome, provider_request_id, error_code, created_at)
    VALUES (?,?,?,'replicate',?,1,?,?,?,?) ON CONFLICT(generation_job_id, attempt_no) DO NOTHING`,
    uid("att"), job.owner_user_id, jobId, model, outcome === "success" ? "definite_success" : outcome, providerRequestId, errorCode, now);

  if (outcome === "unknown") {
    sql.exec(`UPDATE pub_generation_jobs SET status='unknown', error_code=?, reconciliation_deadline=? WHERE id=?`, errorCode, now + 24 * 3600 * 1000, jobId);
    return { ok: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId), refunded: false };
  }
  if (outcome === "definite_failure" || outcome === "moderated") {
    releaseReserve(sql, job, now);
    sql.exec(`UPDATE pub_generation_jobs SET status=?, error_code=?, finished_at=? WHERE id=?`,
      outcome === "moderated" ? "moderated" : "failed_definite", errorCode, now, jobId);
    return { ok: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId), refunded: true };
  }
  // success
  consumeReserve(sql, job, now);
  const expires = now + 180 * 24 * 3600 * 1000;
  if (job.kind === "free_signed") {
    sql.exec(`INSERT INTO pub_photo_assets (id, owner_user_id, generation_job_id, kind, status, object_key, overlay_plan, expires_at, created_at, storage_provider, signature_status)
      VALUES (?,?,?,'clean_original','sealed',?,NULL,?,?,?,?)`, uid("asset"), job.owner_user_id, jobId, outputUrl, expires, now, storageProvider, signatureStatus);
    sql.exec(`INSERT INTO pub_photo_assets (id, owner_user_id, generation_job_id, kind, status, object_key, overlay_plan, expires_at, created_at, storage_provider, signed_object_key, signature_status)
      VALUES (?,?,?,'signed_preview','available',?,?,?,?,?,?,?)`, uid("asset"), job.owner_user_id, jobId, signedUrl || outputUrl, JSON.stringify(signatureOverlayPlan(botUsername)), expires, now, storageProvider, signedUrl, signatureStatus);
  } else {
    sql.exec(`INSERT INTO pub_photo_assets (id, owner_user_id, generation_job_id, kind, status, object_key, overlay_plan, expires_at, created_at, storage_provider)
      VALUES (?,?,?,'paid_clean','available',?,NULL,?,?,?)`, uid("asset"), job.owner_user_id, jobId, outputUrl, expires, now, storageProvider);
  }
  sql.exec(`UPDATE pub_generation_jobs SET status='ready', finished_at=? WHERE id=?`, now, jobId);
  return { ok: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId), assets: galleryAssets(sql, job.owner_user_id, jobId) };
}
// Amount this job reserved. Legacy jobs created before credit pricing
// have credit_amount NULL: their reserve was 1 old photo credit, which
// migration v22 converted to LEGACY_PHOTO_CREDIT_VALUE credits.
function reservedAmount(job) {
  if (job.credit_amount != null) return job.credit_amount;
  return job.resource_kind === "paid" ? LEGACY_PHOTO_CREDIT_VALUE : 1;
}
function releaseReserve(sql, job, now) {
  releaseFreePool(sql, job.id);
  if (job.resource_kind === "boss") return;
  if (job.resource_kind === "free_rolling") {
    sql.exec(`UPDATE pub_rolling_events SET status='released', released_at=? WHERE related_type='generation_job' AND related_id=? AND status='reserved'`, now, job.id);
  } else {
    const amount = reservedAmount(job);
    sql.exec(`UPDATE pub_balances SET available=available+?, reserved=reserved-?, updated_at=? WHERE owner_user_id=? AND resource_kind=? AND reserved>=?`, amount, amount, now, job.owner_user_id, job.resource_kind === "paid_referral" ? "referral_hd_credits" : "photo_credits", amount);
    sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
      VALUES (?,?,?,'refund',?,'generation_job',?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`, uid("led"), job.owner_user_id, job.resource_kind === "paid_referral" ? "referral_hd_credits" : "photo_credits", amount, job.id, `gen-refund:${job.id}`, now);
  }
}
function consumeReserve(sql, job, now) {
  consumeFreePool(sql, job.id);
  if (job.resource_kind === "boss") return;
  if (job.resource_kind === "free_rolling") {
    sql.exec(`UPDATE pub_rolling_events SET status='consumed', consumed_at=?, returns_at=? WHERE related_type='generation_job' AND related_id=? AND status='reserved'`,
      now, now + ROLLING_WINDOW_MS, job.id);
  } else {
    const amount = reservedAmount(job);
    sql.exec(`UPDATE pub_balances SET reserved=reserved-?, updated_at=? WHERE owner_user_id=? AND resource_kind=? AND reserved>=?`, amount, now, job.owner_user_id, job.resource_kind === "paid_referral" ? "referral_hd_credits" : "photo_credits", amount);
    sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
      VALUES (?,?,?,'consume',?,'generation_job',?,?,?) ON CONFLICT(idempotency_key) DO NOTHING`, uid("led"), job.owner_user_id, job.resource_kind === "paid_referral" ? "referral_hd_credits" : "photo_credits", -amount, job.id, `gen-consume:${job.id}`, now);
  }
}

export function galleryAssets(sql, ownerId, jobId = null) {
  const stale = all(sql, `SELECT * FROM pub_generation_jobs WHERE owner_user_id=? AND status IN ('unknown','running','queued') AND created_at < ?`, ownerId, Date.now() - 3*60*1000);
  for (const job of stale) { releaseReserve(sql, job, Date.now()); sql.exec(`UPDATE pub_generation_jobs SET status='failed_definite', error_code='stale_refunded', finished_at=? WHERE id=?`, Date.now(), job.id); }
  const rows = jobId
    ? all(sql, `SELECT * FROM pub_photo_assets WHERE owner_user_id=? AND generation_job_id=? AND status='available' AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at`, ownerId, jobId, Date.now())
    : all(sql, `SELECT * FROM pub_photo_assets WHERE owner_user_id=? AND status='available' AND (expires_at IS NULL OR expires_at>?) ORDER BY created_at DESC LIMIT 100`, ownerId, Date.now());
  return rows.map(r => ({ id: r.id, kind: r.kind, generation_job_id: r.generation_job_id, url: "/public/api/photo/" + r.id, overlay_plan: r.overlay_plan ? JSON.parse(r.overlay_plan) : null, expires_at: r.expires_at, created_at: r.created_at, signature_status: r.signature_status || null }));
}
export function getAssetForOwner(sql, ownerId, assetId) {
  const asset = one(sql, `SELECT * FROM pub_photo_assets WHERE id=?`, assetId);
  if (!asset || asset.owner_user_id !== ownerId) return { error: "forbidden_owner", status: 403 };
  if (asset.kind === "clean_original" && asset.status === "sealed") return { error: "forbidden_owner", status: 403 };
  if (asset.expires_at && asset.expires_at <= Date.now()) return { error: "asset_expired", status: 410 };
  return { ok: true, asset };
}

// HD unlock same photo, no regeneration. Already unlocked = free repeat.
export function hdUnlock(sql, { ownerId, assetId, idempotencyKey, now = Date.now() }) {
  const asset = one(sql, `SELECT * FROM pub_photo_assets WHERE id=?`, assetId);
  if (!asset || asset.owner_user_id !== ownerId) return { error: "forbidden_owner", status: 403 };
  const byKey = one(sql, `SELECT * FROM pub_hd_unlocks WHERE owner_user_id=? AND idempotency_key=?`, ownerId, idempotencyKey);
  if (byKey && byKey.source_asset_id !== assetId) return { error: "idempotency_conflict", status: 409 };
  const existing = one(sql, `SELECT * FROM pub_hd_unlocks WHERE owner_user_id=? AND source_asset_id=? AND status='unlocked'`, ownerId, assetId);
  if (existing) return { ok: true, unlock: existing, asset: galleryAssets(sql, ownerId, asset.generation_job_id).find(a => a.kind === "hd_unlocked") || null, cached: true };
  if (asset.kind !== "signed_preview") return { error: "validation_error", status: 400 };
  // Referral HD credit covers the opening in full, as promised;
  // otherwise it costs HD_UNLOCK_CREDITS star-credits.
  const source = balance(sql, ownerId, "referral_hd_credits").available > 0 ? "referral_hd_credits"
    : balance(sql, ownerId, "photo_credits").available >= HD_UNLOCK_CREDITS ? "photo_credits" : null;
  if (!source) return { error: "insufficient_resource", status: 409, credits_required: HD_UNLOCK_CREDITS };
  const amount = source === "referral_hd_credits" ? 1 : HD_UNLOCK_CREDITS;
  const clean = one(sql, `SELECT * FROM pub_photo_assets WHERE generation_job_id=? AND kind='clean_original'`, asset.generation_job_id);
  if (!clean) return { error: "not_found", status: 404 };
  sql.exec(`UPDATE pub_balances SET available=available-?, updated_at=? WHERE owner_user_id=? AND resource_kind=? AND available>=?`, amount, now, ownerId, source, amount);
  const changed = one(sql, `SELECT changes() AS c`);
  if (!changed || changed.c !== 1) return { error: "insufficient_resource", status: 409 };
  const unlockId = uid("hd");
  sql.exec(`INSERT INTO pub_hd_unlocks (id, owner_user_id, source_asset_id, hd_asset_id, credit_source, status, idempotency_key, created_at, unlocked_at)
    VALUES (?,?,?,?,?,'unlocked',?,?,?)`, unlockId, ownerId, assetId, clean.id, source, idempotencyKey, now, now);
  sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
    VALUES (?,?,?,'consume',?,'hd_unlock',?,?,?)`, uid("led"), ownerId, source, -amount, unlockId, `hd:${unlockId}`, now);
  sql.exec(`UPDATE pub_photo_assets SET kind='hd_unlocked', status='available' WHERE id=?`, clean.id);
  return { ok: true, unlock: one(sql, `SELECT * FROM pub_hd_unlocks WHERE id=?`, unlockId), asset: { id: clean.id, kind: "hd_unlocked", url: "/public/api/photo/" + clean.id } };
}

export function createOrder(sql, { ownerId, packageCode, now = Date.now() }) {
  const pkg = PACKAGES[packageCode];
  if (!pkg) return { error: "validation_error", status: 400 };
  const id = uid("order");
  const payload = `puborder:${id}`;
  sql.exec(`INSERT INTO pub_orders (id, owner_user_id, package_code, stars_amount, entitlements_snapshot, invoice_payload, status, created_at, expires_at)
    VALUES (?,?,?,?,?,?,'created',?,?)`, id, ownerId, pkg.code, pkg.stars, JSON.stringify(pkg), payload, now, now + 3600 * 1000);
  return { ok: true, order: one(sql, `SELECT * FROM pub_orders WHERE id=?`, id) };
}
export function validatePreCheckout(sql, { ownerId, invoicePayload, currency, totalAmount, now = Date.now() }) {
  const order = one(sql, `SELECT * FROM pub_orders WHERE invoice_payload=?`, invoicePayload);
  if (!order || order.owner_user_id !== ownerId) return { ok: false, error: "order_not_found" };
  if (currency !== "XTR" || totalAmount !== order.stars_amount) return { ok: false, error: "amount_mismatch" };
  if (order.expires_at < now || ["fulfilled", "cancelled", "refunded"].includes(order.status)) return { ok: false, error: "order_expired" };
  sql.exec(`UPDATE pub_orders SET status='pre_checkout_ok' WHERE id=? AND status IN ('created','invoice_sent')`, order.id);
  return { ok: true, order };
}
// Idempotent by telegram_payment_charge_id: repeat webhook grants nothing.
export function applySuccessfulPayment(sql, { ownerId, invoicePayload, currency, totalAmount, telegramPaymentChargeId, now = Date.now() }) {
  const existing = one(sql, `SELECT * FROM pub_payments WHERE telegram_payment_charge_id=?`, telegramPaymentChargeId);
  if (existing) { if (existing.owner_user_id !== ownerId) return { error: "payment_owner_mismatch", status: 409 }; return { ok: true, payment: existing, cached: true }; }
  const check = validatePreCheckout(sql, { ownerId, invoicePayload, currency, totalAmount, now });
  if (!check.ok) return { error: check.error, status: 409 };
  const order = check.order;
  const paymentId = uid("pay");
  sql.exec(`INSERT INTO pub_payments (id, owner_user_id, order_id, telegram_payment_charge_id, currency, stars_amount, status, created_at)
    VALUES (?,?,?,?,?,?,'recorded',?)`, paymentId, ownerId, order.id, telegramPaymentChargeId, currency, totalAmount, now);
  const snap = JSON.parse(order.entitlements_snapshot);
  // New packages snapshot star-credits directly. A legacy order created
  // before credit pricing snapshots old photo credits; convert at the
  // same rate as migration v22 so its promise is kept in full.
  const credits = snap.credits ?? (snap.photoCredits ? snap.photoCredits * LEGACY_PHOTO_CREDIT_VALUE : 0);
  if (credits) grant(sql, ownerId, "photo_credits", credits, "order", order.id, `order:${order.id}:photo`, now);
  if (snap.assistantMessages) grant(sql, ownerId, "assistant_messages", snap.assistantMessages, "order", order.id, `order:${order.id}:assistant`, now);
  // Referral reward: +5 credits to the inviter only after this invited
  // user's first successful Stars payment (any package), once per
  // invited user ever. A legacy credited ticket also counts as already
  // rewarded, so nobody is paid twice for the same friend.
  let referralReward = null;
  const payer = one(sql, `SELECT first_inviter_user_id FROM pub_users WHERE id=?`, ownerId);
  if (payer?.first_inviter_user_id && payer.first_inviter_user_id !== ownerId) {
    const already = one(sql, `SELECT id FROM pub_referrals WHERE invited_user_id=? AND status='credited'`, ownerId);
    const priorPayments = one(sql, `SELECT COUNT(*) AS n FROM pub_payments WHERE owner_user_id=? AND id<>?`, ownerId, paymentId)?.n ?? 0;
    if (!already && priorPayments === 0) {
      const refId = uid("ref");
      sql.exec(`INSERT INTO pub_referrals (id, inviter_user_id, invited_user_id, status, created_at, credited_at) VALUES (?,?,?,'credited',?,?)`, refId, payer.first_inviter_user_id, ownerId, now, now);
      if (grant(sql, payer.first_inviter_user_id, "photo_credits", REFERRAL_PAID_REWARD_CREDITS, "referral", refId, `referral-paid:${ownerId}`, now)) {
        referralReward = { inviter_user_id: payer.first_inviter_user_id, credits: REFERRAL_PAID_REWARD_CREDITS };
      }
    }
  }
  sql.exec(`UPDATE pub_payments SET status='applied' WHERE id=?`, paymentId);
  sql.exec(`UPDATE pub_orders SET status='fulfilled' WHERE id=?`, order.id);
  return { ok: true, payment: one(sql, `SELECT * FROM pub_payments WHERE id=?`, paymentId), balances: getBalances(sql, ownerId, now), referral_reward: referralReward };
}

// Referral attribution only: friend Start remembers the first inviter.
// No reward is granted here; +5 credits are granted in
// applySuccessfulPayment after the friend's first Stars payment.
export function creditReferral(sql, { invitedTelegramId, referralCode, now = Date.now() }) {
  const inviter = one(sql, `SELECT * FROM pub_users WHERE referral_code=?`, referralCode);
  if (!inviter) return { error: "referral_rejected", status: 400 };
  const existingInvited = one(sql, `SELECT * FROM pub_users WHERE telegram_user_id=?`, invitedTelegramId);
  if (existingInvited) return { ok: true, credited: false, attributed: false, reason: "already_existing_user" };
  const invited = ensureUser(sql, invitedTelegramId, now);
  if (invited.id === inviter.id) return { error: "referral_rejected", status: 400 };
  if (invited.first_inviter_user_id) return { ok: true, credited: false, attributed: false, reason: "already_attributed" };
  sql.exec(`UPDATE pub_users SET first_inviter_user_id=? WHERE id=? AND first_inviter_user_id IS NULL`, inviter.id, invited.id);
  return { ok: true, credited: false, attributed: true, inviter_user_id: inviter.id };
}

// ---- Slice 2 ----

// Fixed-window rate limit per user+bucket. Returns {allowed, retry_after_ms}.
export function checkRateLimit(sql, { ownerId, bucket, limit, windowMs, now = Date.now() }) {
  sql.exec(`DELETE FROM pub_rate_events WHERE owner_user_id=? AND bucket=? AND created_at<=?`, ownerId, bucket, now - windowMs);
  const count = one(sql, `SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM pub_rate_events WHERE owner_user_id=? AND bucket=?`, ownerId, bucket);
  if (count.n >= limit) return { allowed: false, retry_after_ms: Math.max(0, count.oldest + windowMs - now) };
  sql.exec(`INSERT INTO pub_rate_events (id, owner_user_id, bucket, created_at) VALUES (?,?,?,?)`, uid("rate"), ownerId, bucket, now);
  return { allowed: true, remaining: limit - count.n - 1 };
}

// Queue claim: exactly one processor wins a queued (or stale-running) job.
export function claimGeneration(sql, { jobId, claimToken, staleMs = 5 * 60 * 1000, now = Date.now() }) {
  const job = one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId);
  if (!job) return { error: "not_found", status: 404 };
  const claimable = job.status === "queued" || (job.status === "running" && job.claimed_at && job.claimed_at < now - staleMs);
  if (!claimable) return { ok: true, claimed: false, job };
  sql.exec(`UPDATE pub_generation_jobs SET status='running', claim_token=?, claimed_at=?, queue_attempts=queue_attempts+1 WHERE id=?`, claimToken, now, jobId);
  return { ok: true, claimed: true, job: one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId) };
}
export function getJobForOwner(sql, ownerId, jobId) {
  const job = one(sql, `SELECT * FROM pub_generation_jobs WHERE id=?`, jobId);
  if (!job || job.owner_user_id !== ownerId) return { error: "forbidden_owner", status: 403 };
  return { ok: true, job, assets: galleryAssets(sql, ownerId, jobId) };
}

// Assistant message reserve: free rolling first, then purchased.
// Caller must check provider availability BEFORE reserving.
export function reserveAssistant(sql, { ownerId, idempotencyKey, now = Date.now() }) {
  const existing = one(sql, `SELECT * FROM pub_rolling_events WHERE owner_user_id=? AND idempotency_key=?`, ownerId, `asst:${idempotencyKey}`);
  if (existing) return { ok: true, cached: true, source: "free_rolling", eventId: existing.id };
  const paidExisting = one(sql, `SELECT * FROM pub_ledger WHERE idempotency_key=?`, `asst-reserve:${idempotencyKey}`);
  if (paidExisting) return { ok: true, cached: true, source: "paid", eventId: idempotencyKey };
  const free = rollingState(sql, ownerId, "free_assistant_message", FREE_ASSISTANT_LIMIT, now);
  if (free.available >= 1) {
    const id = uid("evt");
    sql.exec(`INSERT INTO pub_rolling_events (id, owner_user_id, resource_kind, related_type, related_id, status, reserved_at, idempotency_key, created_at)
      VALUES (?,?, 'free_assistant_message','assistant_message',?,'reserved',?,?,?)`, id, ownerId, id, now, `asst:${idempotencyKey}`, now);
    return { ok: true, source: "free_rolling", eventId: id };
  }
  if (balance(sql, ownerId, "assistant_messages").available >= 1) {
    sql.exec(`UPDATE pub_balances SET available=available-1, reserved=reserved+1, updated_at=? WHERE owner_user_id=? AND resource_kind='assistant_messages' AND available>0`, now, ownerId);
    sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at)
      VALUES (?,?,'assistant_messages','reserve',-1,'assistant_message',?,?,?)`, uid("led"), ownerId, idempotencyKey, `asst-reserve:${idempotencyKey}`, now);
    return { ok: true, source: "paid", eventId: idempotencyKey };
  }
  return { error: "insufficient_resource", status: 409, next_return_at: free.next_return_at };
}
export function settleAssistant(sql, { ownerId, source, eventId, success, provider = null, model = null, errorCode = null, now = Date.now() }) {
  // Journal which provider answered (or that all failed); a message is
  // consumed only on a delivered answer, released otherwise.
  try {
    sql.exec(`INSERT INTO pub_assistant_log (id, owner_user_id, source, event_id, provider, model, outcome, error_code, created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
      uid("asstlog"), ownerId, source || null, eventId || null, provider, model, success ? 'success' : 'failure', errorCode, now);
  } catch { /* journal must not break settlement on pre-v25 stores */ }
  if (source === "free_rolling") {
    if (success) sql.exec(`UPDATE pub_rolling_events SET status='consumed', consumed_at=?, returns_at=? WHERE id=? AND status='reserved'`, now, now + ROLLING_WINDOW_MS, eventId);
    else sql.exec(`UPDATE pub_rolling_events SET status='released', released_at=? WHERE id=? AND status='reserved'`, now, eventId);
  } else if (source === "paid") {
    const settled = one(sql, `SELECT * FROM pub_ledger WHERE idempotency_key=?`, `asst-settle:${eventId}`);
    if (settled) return { ok: true, cached: true, balances: getBalances(sql, ownerId, now) };
    sql.exec(`INSERT INTO pub_ledger (id, owner_user_id, resource_kind, operation, amount, related_type, related_id, idempotency_key, created_at) VALUES (?,?,'assistant_messages',?,?,'assistant_message',?,?,?)`, uid("led"), ownerId, success ? 'consume' : 'release', success ? 0 : 1, eventId, `asst-settle:${eventId}`, now);
    if (success) {
      sql.exec(`UPDATE pub_balances SET reserved=reserved-1, updated_at=? WHERE owner_user_id=? AND resource_kind='assistant_messages' AND reserved>0`, now, ownerId);
    } else {
      sql.exec(`UPDATE pub_balances SET available=available+1, reserved=reserved-1, updated_at=? WHERE owner_user_id=? AND resource_kind='assistant_messages' AND reserved>0`, now, ownerId);
    }
  }
  return { ok: true, balances: getBalances(sql, ownerId, now) };
}

// Delete one visible asset; returns object keys for R2 cleanup by caller.
export function deleteAsset(sql, { ownerId, assetId, now = Date.now() }) {
  const asset = one(sql, `SELECT * FROM pub_photo_assets WHERE id=?`, assetId);
  if (!asset || asset.owner_user_id !== ownerId || asset.status === "deleted") return { error: "forbidden_owner", status: 403 };
  const siblings = all(sql, `SELECT * FROM pub_photo_assets WHERE generation_job_id=? AND owner_user_id=?`, asset.generation_job_id, ownerId);
  sql.exec(`UPDATE pub_photo_assets SET status='deleted', object_key=NULL, signed_object_key=NULL WHERE generation_job_id=? AND owner_user_id=?`, asset.generation_job_id, ownerId);
  return { ok: true, deleted: siblings.length, objectKeys: siblings.flatMap(a => [a.object_key, a.signed_object_key]).filter(k => k && !k.startsWith("http")) };
}

// Delete account: wipe public data. Payment rows are retained as-is for
// accounting/chargeback evidence (retention policy); orders and referrals
// are deleted, user is tombstoned, assets/balances/ledger removed.
export function deleteAccount(sql, { ownerId, now = Date.now() }) {
  const user = one(sql, `SELECT * FROM pub_users WHERE id=?`, ownerId);
  if (!user) return { error: "not_found", status: 404 };
  const assets = all(sql, `SELECT object_key, signed_object_key FROM pub_photo_assets WHERE owner_user_id=?`, ownerId);
  for (const table of ["pub_photo_assets", "pub_generation_jobs", "pub_rolling_events", "pub_balances", "pub_ledger", "pub_hd_unlocks", "pub_rate_events", "pub_provider_attempts", "pub_orders"]) {
    sql.exec(`DELETE FROM ${table} WHERE owner_user_id=?`, ownerId);
  }
  sql.exec(`DELETE FROM pub_referrals WHERE inviter_user_id=? OR invited_user_id=?`, ownerId, ownerId);
  sql.exec(`UPDATE pub_users SET status='deleted', deleted_at=?, age_confirmed_at=NULL, referral_code=? WHERE id=?`, now, `deleted-${ownerId}`, ownerId);
  return { ok: true, objectKeys: assets.flatMap(a => [a.object_key, a.signed_object_key]).filter(k => k && !k.startsWith("http")) };
}

export function markWebhookUpdate(sql, { updateId, now = Date.now() }) {
  if (!Number.isInteger(updateId)) return { duplicate: false };
  const existing = one(sql, `SELECT * FROM pub_webhook_updates WHERE update_id=?`, updateId);
  if (existing && existing.status === 'completed') return { duplicate: true };
  if (existing && existing.claimed_at && existing.claimed_at > now - 60000) return { duplicate: true, processing: true };
  const claimToken = crypto.randomUUID();
  if (!existing) sql.exec(`INSERT INTO pub_webhook_updates (update_id, created_at, status, claimed_at, claim_token) VALUES (?,?, 'processing', ?, ?)`, updateId, now, now, claimToken);
  else sql.exec(`UPDATE pub_webhook_updates SET claimed_at=?, claim_token=? WHERE update_id=?`, now, claimToken, updateId);
  return { duplicate: false, claimToken };
}
export function completeWebhookUpdate(sql, { updateId, claimToken = null, now = Date.now() }) {
  sql.exec(`UPDATE pub_webhook_updates SET status='completed', completed_at=? WHERE update_id=? AND claim_token=?`, now, updateId, claimToken);
  const changed = one(sql, `SELECT changes() AS c`);
  return { ok: Boolean(changed && changed.c === 1) };
}

export function verifyWebhookClaim(sql, { updateId, claimToken }) {
  const row = one(sql, `SELECT claim_token, status FROM pub_webhook_updates WHERE update_id=?`, updateId);
  return { ok: Boolean(row && row.status === 'processing' && row.claim_token === claimToken) };
}

export function publicStats(sql, { now = Date.now(), globalFreeDailyLimit = FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT } = {}) {
  const c = (q, ...a) => one(sql, q, ...a)?.n ?? 0;
  const dayStart = utcDayStart(now);
  const globalFree = globalFreeState(sql, now, globalFreeDailyLimit);
  // Approximate provider spend today: every launched new-model job that
  // was not definitely failed/moderated costs about $0.01. Legacy
  // free_signed/quality jobs are excluded from this estimate.
  const launchedToday = c(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE kind='paid_clean' AND COALESCE(paid_level,'max')='max' AND created_at>=? AND status NOT IN ('failed_definite','moderated')`, dayStart);
  return {
    users: c(`SELECT COUNT(*) AS n FROM pub_users`),
    generations_ready: c(`SELECT COUNT(*) AS n FROM pub_generation_jobs WHERE status='ready'`),
    payments: c(`SELECT COUNT(*) AS n FROM pub_payments`),
    free_today: globalFree.used_today,
    free_daily_limit: globalFree.limit,
    free_spend_usd_today: globalFree.spend_usd_today,
    generations_launched_today: launchedToday,
    generation_spend_usd_today: Math.round(launchedToday * GENERATION_COST_USD * 100) / 100,
  };
}
