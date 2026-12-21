// Tariffs 2026-12-21: paid balance is star-credits (1 credit = 1 Star
// of package value). Pruna quality costs 7 credits, max 13 credits.
export const FREE_GENERATIONS_LIMIT = 3;
export const FREE_ASSISTANT_LIMIT = 10;
export const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Cloudflare Workers AI free pool: 10,000 neurons/day (UTC), ~31 per 512px.
export const FREE_POOL_NEURONS_PER_DAY = 10000;
export const FREE_GENERATION_NEURONS = 31;
export const BOSS_PAID_DAILY_LIMIT_DEFAULT = 50;
// Opening a signed free frame clean (same 512x512, no regeneration).
export const HD_UNLOCK_CREDITS = 7;
// Migration v22 conversion for balances bought under the old tariff
// (1 photo credit = 1 clean HD photo): 13 credits keeps every old
// credit able to buy any paid level, as before.
export const LEGACY_PHOTO_CREDIT_VALUE = 13;
export const PACKAGES = {
  // TEMPORARY payment test 2026-12-21: smallest package at 2 Stars so
  // the boss can verify live Telegram Stars payment; revert to 7 after.
  stars_7: { code: "stars_7", stars: 2, credits: 7, assistantMessages: 0 },
  stars_13: { code: "stars_13", stars: 13, credits: 13, assistantMessages: 0 },
  stars_100: { code: "stars_100", stars: 100, credits: 100, assistantMessages: 100 },
};
export const MODELS = {
  // Free tier: Cloudflare Workers AI, 10,000 neurons/day free.
  free: { provider: "cloudflare", model: "@cf/black-forest-labs/flux-2-klein-4b", costUsd: 0 },
};
// Paid levels are priced server-side in star-credits; the client only
// picks the level and cannot substitute a price.
export const PAID_LEVELS = {
  quality: { level: "quality", provider: "replicate", model: "prunaai/p-image-2", mode: "quality", credits: 7, costUsd: 0.007, width: 1216, height: 1632, seconds: "3–4" },
  max: { level: "max", provider: "replicate", model: "prunaai/p-image-2", mode: "max", credits: 13, costUsd: 0.0225, width: 1216, height: 1632, seconds: "11–15" },
};
export function resolvePaidLevel(level) {
  if (level === undefined || level === null || level === "") return PAID_LEVELS.quality;
  return PAID_LEVELS[level] || null;
}
