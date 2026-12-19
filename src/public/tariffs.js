// Tariffs v19 (2026-12-19), supersede contract v2 package composition.
export const FREE_GENERATIONS_LIMIT = 2;
export const FREE_ASSISTANT_LIMIT = 10;
export const ROLLING_WINDOW_MS = 24 * 60 * 60 * 1000;
export const PACKAGES = {
  stars_10: { code: "stars_10", stars: 10, photoCredits: 1, assistantMessages: 0 },
  stars_100: { code: "stars_100", stars: 100, photoCredits: 12, assistantMessages: 100 },
};
export const MODELS = {
  primary: { provider: "replicate", model: "bytedance/seedream-4", costUsd: 0.03 },
  fallback: { provider: "replicate", model: "google/nano-banana-2-lite", costUsd: 0.034 },
};
