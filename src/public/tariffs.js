// Tariffs v19 (2026-12-19), supersede contract v2 package composition.
export const FREE_GENERATIONS_LIMIT = 2;
export const FREE_ASSISTANT_LIMIT = 10;
export const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000;
// Cloudflare Workers AI free pool: 10,000 neurons/day (UTC), ~31 per 512px.
export const FREE_POOL_NEURONS_PER_DAY = 10000;
export const FREE_GENERATION_NEURONS = 31;
export const BOSS_PAID_DAILY_LIMIT_DEFAULT = 50;
export const PACKAGES = {
  stars_10: { code: "stars_10", stars: 10, photoCredits: 1, assistantMessages: 0 },
  stars_100: { code: "stars_100", stars: 100, photoCredits: 12, assistantMessages: 100 },
};
export const MODELS = {
  // Free tier: Cloudflare Workers AI, 10,000 neurons/day free.
  free: { provider: "cloudflare", model: "@cf/black-forest-labs/flux-2-klein-4b", costUsd: 0 },
};
// Paid levels share the existing photo-credit resource; Stars packages
// above are unchanged and do not price quality/max separately yet.
export const PAID_LEVELS = {
  quality: { level: "quality", provider: "replicate", model: "prunaai/p-image-2", mode: "quality", costUsd: 0.007, width: 1216, height: 1632, seconds: "3–4" },
  max: { level: "max", provider: "replicate", model: "prunaai/p-image-2", mode: "max", costUsd: 0.0225, width: 1216, height: 1632, seconds: "11–15" },
};
export function resolvePaidLevel(level) {
  if (level === undefined || level === null || level === "") return PAID_LEVELS.quality;
  return PAID_LEVELS[level] || null;
}
