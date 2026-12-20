import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";
export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "./wrangler.test.jsonc" },
        singleWorker: true,
        isolatedStorage: false,
        miniflare: {
          bindings: {
            INTERNAL_SECRET: "test_secret",
            RECONCILE_SECRET: "test_reconcile_secret",
            TELEGRAM_BOT_TOKEN: "test_token",
            TELEGRAM_ALLOWED_USER_IDS: "123,123456",
            TELEGRAM_WEBHOOK_SECRET: "test_webhook_secret"
          }
        }
      },
    },
  },
});
