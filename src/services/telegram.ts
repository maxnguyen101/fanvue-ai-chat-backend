import crypto from "node:crypto";

export interface SendTelegramMessageInput {
  chatId: number | string;
  text: string;
}

export async function sendTelegramMessage(input: SendTelegramMessageInput): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token || process.env.TELEGRAM_DRY_RUN === "true") {
    console.log(
      JSON.stringify({
        level: "info",
        mode: token ? "telegram_dry_run" : "mock_telegram_send",
        chat_id: input.chatId,
        text: input.text
      })
    );
    return;
  }

  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      chat_id: input.chatId,
      text: input.text,
      disable_web_page_preview: true
    })
  });

  if (!response.ok) {
    const responseText = await response.text();
    if (response.status === 403 && /blocked by the user|user is deactivated|bot was blocked/i.test(responseText)) {
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "Telegram user is not reachable; skipping send",
          chat_id: input.chatId,
          status: response.status
        })
      );
      return;
    }

    throw new Error(`Telegram send failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }

  console.log(
    JSON.stringify({
      level: "info",
      message: "Sent Telegram message",
      chat_id: input.chatId
    })
  );
}

export function getTelegramWebhookSecret(): string {
  if (process.env.TELEGRAM_WEBHOOK_SECRET) {
    return process.env.TELEGRAM_WEBHOOK_SECRET;
  }

  if (process.env.SESSION_SECRET) {
    return crypto.createHash("sha256").update(`telegram:${process.env.SESSION_SECRET}`).digest("hex");
  }

  return "replace-this-telegram-webhook-secret";
}

export function verifyTelegramWebhookSecret(secretHeader: string | undefined): boolean {
  if (process.env.TELEGRAM_SKIP_WEBHOOK_SECRET === "true") {
    console.warn(JSON.stringify({ level: "warn", message: "Telegram webhook secret verification is disabled" }));
    return true;
  }

  const expected = getTelegramWebhookSecret();
  return Boolean(secretHeader) && secretHeader === expected;
}

export async function setTelegramWebhook(): Promise<unknown> {
  const token = requireTelegramBotToken();
  const publicBaseUrl = process.env.PUBLIC_BASE_URL || "https://fanvue-ai-mac.tailf8c0af.ts.net";
  const webhookUrl = new URL("/webhooks/telegram", publicBaseUrl).toString();
  const response = await fetch(`https://api.telegram.org/bot${token}/setWebhook`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: getTelegramWebhookSecret(),
      allowed_updates: ["message"]
    })
  });

  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(`Telegram setWebhook failed with ${response.status}: ${JSON.stringify(data).slice(0, 500)}`);
  }

  return data;
}

export async function getTelegramWebhookInfo(): Promise<unknown> {
  const token = requireTelegramBotToken();
  const response = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  const data = await response.json().catch(() => ({}));

  if (!response.ok) {
    throw new Error(`Telegram getWebhookInfo failed with ${response.status}: ${JSON.stringify(data).slice(0, 500)}`);
  }

  return data;
}

function requireTelegramBotToken(): string {
  const token = process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    throw new Error("TELEGRAM_BOT_TOKEN is required");
  }

  return token;
}
