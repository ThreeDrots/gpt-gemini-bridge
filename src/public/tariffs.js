// Tariffs: paid balance is star-credits (1 credit = 1 Star of package
// value). New generations use only Muse Image 2: two ordinary photos
// per rolling 24 hours are free, then a single photo costs 10 credits
// and a pair made from two input photos costs 12 credits.
export const FREE_GENERATIONS_LIMIT = 2;
// Global free-flow guard: at most this many non-boss free generations
// per UTC day across all users (about $0.01 each). Override with env
// FREE_GENERATIONS_GLOBAL_DAILY_LIMIT; paid generations keep working.
export const FREE_GENERATIONS_GLOBAL_DAILY_LIMIT_DEFAULT = 50;
export const GENERATION_COST_USD = 0.01;
export const FREE_ASSISTANT_LIMIT = 10;
export const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Legacy Cloudflare Workers AI free pool constants are retained only so
// already-created free_signed jobs can release/consume their old pool
// reservation. New free Muse generations do not use this pool.
export const FREE_POOL_NEURONS_PER_DAY = 10000;
export const FREE_GENERATION_NEURONS = 31;
export const BOSS_PAID_DAILY_LIMIT_DEFAULT = 50;
export const SINGLE_PHOTO_CREDITS = 10;
export const PAIR_PHOTO_CREDITS = 12;
export const REFERRAL_PAID_REWARD_CREDITS = 5;
// Opening a signed legacy frame clean (same 512x512, no regeneration).
export const HD_UNLOCK_CREDITS = 7;
// Migration v22 conversion for balances bought under the old tariff
// (1 photo credit = 1 clean HD photo). Keep the historical conversion;
// it is not the current single-photo price.
export const LEGACY_PHOTO_CREDIT_VALUE = 13;
export const PACKAGES = {
  stars_10: { code: "stars_10", stars: 10, credits: 10, assistantMessages: 0 },
  stars_12: { code: "stars_12", stars: 12, credits: 12, assistantMessages: 0 },
  stars_100: { code: "stars_100", stars: 100, credits: 100, assistantMessages: 100 },
};
export const MODELS = {
  // Legacy free tier, retained only for already-created jobs.
  free: { provider: "cloudflare", model: "@cf/black-forest-labs/flux-2-klein-4b", costUsd: 0 },
};
// The model level is fixed server-side; the exact credit price also is
// fixed server-side from the validated input count, never from client.
export const PAID_LEVELS = {
  max: { level: "max", provider: "meta", model: "muse-image-2.0", credits: SINGLE_PHOTO_CREDITS, pairCredits: PAIR_PHOTO_CREDITS, costUsd: 0.01, width: 1216, height: 1632 },
};
export function generationCredits(inputCount) {
  return inputCount === 2 ? PAIR_PHOTO_CREDITS : SINGLE_PHOTO_CREDITS;
}
export function resolvePaidLevel(level) {
  if (level === undefined || level === null || level === "") return PAID_LEVELS.max;
  return PAID_LEVELS[level] || null;
}
