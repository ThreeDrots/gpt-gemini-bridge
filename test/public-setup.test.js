import { describe, it, expect } from "vitest";
import { handlePublicSetup } from "../src/public/setup.js";
const env = { PUBLIC_TELEGRAM_WEBHOOK_SECRET: "s3cret-value", PUBLIC_TELEGRAM_BOT_TOKEN: "123:abc" };
const url = new URL("https://three-drots.example.workers.dev/public/setup");
describe("public setup", () => {
  it("rejects wrong secret", async () => {
    const r = await handlePublicSetup(new Request(url, { method: "POST", headers: { "X-Setup-Secret": "wrong-value!" } }), env, url, async () => { throw new Error("no call"); });
    expect(r.status).toBe(403);
  });
  it("sets webhook and menu", async () => {
    const calls = [];
    const fetchImpl = async (u, opts) => { calls.push([u, JSON.parse(opts.body)]); return { json: async () => ({ ok: true }) }; };
    const r = await handlePublicSetup(new Request(url, { method: "POST", headers: { "X-Setup-Secret": "s3cret-value" } }), env, url, fetchImpl);
    expect(r.body).toEqual({ ok: true, webhook: true, menu: true, commands: true });
    expect(calls[0][1].url).toBe("https://three-drots.example.workers.dev/public/webhook");
    expect(calls[0][1].allowed_updates).toContain("pre_checkout_query");
    expect(calls[1][1].menu_button.web_app.url).toBe("https://three-drots.example.workers.dev/public/app");
  });
});
