import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

export interface SendTelegramMessageInput {
  chatId: number | string;
  text: string;
  /** Local image file; sent with `sendPhoto` and caption = clamped text. */
  photoPath?: string;
}

/** Short DMs read better on phones; does not change Fanvue/WhatsApp copy. */
export function clampTelegramOutgoingText(text: string): string {
  const raw = Number(process.env.TELEGRAM_OUTGOING_MAX_CHARS ?? 420);
  const max = Number.isFinite(raw) ? Math.min(Math.max(Math.floor(raw), 120), 3500) : 420;
  const trimmed = text.trim();

  if (!trimmed || trimmed.length <= max) {
    return trimmed || "hii 😊";
  }

  let cut = trimmed.slice(0, max - 1).trimEnd();
  const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));

  if (sentenceEnd >= 80) {
    cut = cut.slice(0, sentenceEnd + 1).trimEnd();
  } else {
    const space = cut.lastIndexOf(" ");

    if (space > max * 0.35) {
      cut = cut.slice(0, space).trimEnd();
    }
  }

  return `${cut || trimmed.slice(0, max - 1)}…`;
}

/** Telegram photo captions max out at 1024 UTF-16 code units. */
export function clampTelegramPhotoCaption(text: string): string {
  const trimmed = text.trim();
  const max = 1024;

  if (trimmed.length <= max) {
    return trimmed || "hii 😊";
  }

  return `${trimmed.slice(0, max - 1)}…`;
}

async function sendTelegramPhotoMultipart(input: {
  token: string;
  chatId: number | string;
  caption: string;
  photoPath: string;
}): Promise<Response> {
  const buf = await fs.readFile(input.photoPath);
  const blob = new Blob([buf]);
  const form = new FormData();
  form.append("chat_id", String(input.chatId));
  form.append("caption", clampTelegramPhotoCaption(input.caption));
  form.append("photo", blob, path.basename(input.photoPath));

  return fetch(`https://api.telegram.org/bot${input.token}/sendPhoto`, {
    method: "POST",
    body: form
  });
}

export async function sendTelegramMessage(input: SendTelegramMessageInput): Promise<void> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  const text = clampTelegramOutgoingText(input.text);
  const photoPath = input.photoPath?.trim();

  if (!token || process.env.TELEGRAM_DRY_RUN === "true") {
    console.log(
      JSON.stringify({
        level: "info",
        mode: token ? "telegram_dry_run" : "mock_telegram_send",
        chat_id: input.chatId,
        text,
        photo_path: photoPath || null
      })
    );
    return;
  }

  if (photoPath) {
    let photoReadable = false;

    try {
      await fs.access(photoPath);
      photoReadable = true;
    } catch {
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "Telegram photo path missing; sending text only",
          photo_path: photoPath
        })
      );
    }

    if (photoReadable) {
      try {
        const photoResponse = await sendTelegramPhotoMultipart({
          token,
          chatId: input.chatId,
          caption: text,
          photoPath
        });

        if (photoResponse.ok) {
          console.log(
            JSON.stringify({
              level: "info",
              message: "Sent Telegram photo",
              chat_id: input.chatId,
              photo_path: photoPath
            })
          );
          return;
        }

        const photoErr = await photoResponse.text();

        console.warn(
          JSON.stringify({
            level: "warn",
            message: "Telegram sendPhoto failed; falling back to sendMessage",
            status: photoResponse.status,
            detail: photoErr.slice(0, 400)
          })
        );
      } catch (error) {
        console.warn(
          JSON.stringify({
            level: "warn",
            message: "Telegram sendPhoto threw; falling back to sendMessage",
            detail: error instanceof Error ? error.message : "Unknown error"
          })
        );
      }
    }
  }

  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      chat_id: input.chatId,
      text,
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
  const publicBaseUrl = process.env.PUBLIC_BASE_URL;

  if (!publicBaseUrl) {
    throw new Error("PUBLIC_BASE_URL is required to set the Telegram webhook");
  }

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
