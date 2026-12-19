// One-time public bot setup: webhook + menu button. Protected by the
// public webhook secret, which only the owner knows.
export function setupHtml() {
  return `<!DOCTYPE html><html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Настройка бота</title><style>body{background:#14100c;color:#f5ead6;font-family:system-ui,sans-serif;padding:24px}input{width:100%;padding:14px;border-radius:12px;border:1px solid #8a6d2f;background:#221a10;color:#fff;font-size:16px;box-sizing:border-box}button{margin-top:14px;width:100%;padding:14px;border:0;border-radius:12px;background:#e8c476;color:#14100c;font-size:17px;font-weight:700}pre{white-space:pre-wrap}</style></head><body><h2>Настройка @PhotoDrotsBot</h2><p>Вставь секрет вебхука (PUBLIC_TELEGRAM_WEBHOOK_SECRET) из Tiny Notes.</p><input id="s" type="password" autocomplete="off" placeholder="Секрет вебхука"><button id="b">Настроить вебхук и кнопку меню</button><pre id="o"></pre><script>document.getElementById('b').onclick=async()=>{const o=document.getElementById('o');o.textContent='Настраиваю...';const r=await fetch('/public/setup',{method:'POST',headers:{'X-Setup-Secret':document.getElementById('s').value}});o.textContent=await r.text();};</script></body></html>`;
}

export async function handlePublicSetup(request, env, url, fetchImpl = fetch) {
  const secret = env.PUBLIC_TELEGRAM_WEBHOOK_SECRET;
  const given = request.headers.get("X-Setup-Secret");
  if (!secret || typeof given !== "string" || given.length !== secret.length) {
    return { status: 403, body: { ok: false, error: "UNAUTHORIZED" } };
  }
  let diff = 0;
  for (let i = 0; i < secret.length; i++) diff |= given.charCodeAt(i) ^ secret.charCodeAt(i);
  if (diff !== 0) return { status: 403, body: { ok: false, error: "UNAUTHORIZED" } };
  if (!env.PUBLIC_TELEGRAM_BOT_TOKEN) return { status: 500, body: { ok: false, error: "BOT_TOKEN_MISSING" } };
  const api = `https://api.telegram.org/bot${env.PUBLIC_TELEGRAM_BOT_TOKEN}`;
  const call = async (method, payload) => {
    const r = await fetchImpl(`${api}/${method}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    return r.json().catch(() => null);
  };
  const webhook = await call("setWebhook", {
    url: `${url.origin}/public/webhook`,
    secret_token: secret,
    allowed_updates: ["message", "pre_checkout_query"],
  });
  const menu = await call("setChatMenuButton", {
    menu_button: { type: "web_app", text: "Фото генератор", web_app: { url: `${url.origin}/public/app` } },
  });
  const commands = await call("setMyCommands", {
    commands: [{ command: "start", description: "Открыть Фото генератор &Dr" }],
  });
  const ok = Boolean(webhook?.ok && menu?.ok);
  return { status: ok ? 200 : 502, body: { ok, webhook: webhook?.ok === true, menu: menu?.ok === true, commands: commands?.ok === true } };
}
