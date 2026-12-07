function json(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

async function handleTelegramUpdate(request, env) {
  if (request.method !== "POST") {
    return json({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
  }

  const receivedSecret = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (
    !env.TELEGRAM_WEBHOOK_SECRET ||
    !receivedSecret ||
    receivedSecret !== env.TELEGRAM_WEBHOOK_SECRET
  ) {
    return json({ ok: false, error: "UNAUTHORIZED" }, 401);
  }

  if (!env.TELEGRAM_BOT_TOKEN) {
    return json({ ok: false, error: "CONFIG_MISSING" }, 500);
  }

  let update;
  try {
    update = await request.json();
  } catch {
    return json({ ok: false, error: "INVALID_JSON" }, 400);
  }

  const message = update?.message;
  if (!message?.text || !message?.chat?.id) {
    return json({ ok: true, ignored: true });
  }

  const command = message.text.trim().split(/\s+/)[0];
  const isStart = /^\/start(?:@\w+)?$/i.test(command);
  if (!isStart) {
    return json({ ok: true, ignored: true });
  }

  const telegramResponse = await fetch(
    `https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: message.chat.id,
        text: "Привет, я каркас Three Drots!"
      })
    }
  );

  let telegramResult;
  try {
    telegramResult = await telegramResponse.json();
  } catch {
    return json({ ok: false, error: "TELEGRAM_INVALID_RESPONSE" }, 502);
  }

  if (!telegramResponse.ok || telegramResult?.ok !== true) {
    return json({ ok: false, error: "TELEGRAM_SEND_FAILED" }, 502);
  }

  return json({ ok: true, sent: true });
}

export default {
  async fetch(request, env) {
    try {
      return await handleTelegramUpdate(request, env);
    } catch {
      return json({ ok: false, error: "INTERNAL_ERROR" }, 500);
    }
  }
};
