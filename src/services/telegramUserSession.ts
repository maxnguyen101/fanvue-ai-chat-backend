import fs from "node:fs/promises";
import path from "node:path";
import { TelegramClient } from "telegram";
import { StringSession } from "telegram/sessions";

export interface TelegramUserMessage {
  chatId: string;
  senderId: string;
  messageId: string;
  text: string;
  displayName?: string;
}

export function isTelegramUserEnabled(): boolean {
  return process.env.TELEGRAM_USER_ENABLED === "true";
}

export function getTelegramUserConfig(): {
  apiId: number;
  apiHash: string;
  session: string;
} {
  const apiId = Number(process.env.TELEGRAM_API_ID);
  const apiHash = process.env.TELEGRAM_API_HASH;
  const session = process.env.TELEGRAM_USER_SESSION || "";

  if (!Number.isInteger(apiId) || apiId <= 0) {
    throw new Error("TELEGRAM_API_ID is required for Telegram user mode");
  }

  if (!apiHash) {
    throw new Error("TELEGRAM_API_HASH is required for Telegram user mode");
  }

  return { apiId, apiHash, session };
}

export function createTelegramUserClient(): TelegramClient {
  const config = getTelegramUserConfig();
  return new TelegramClient(new StringSession(config.session), config.apiId, config.apiHash, {
    connectionRetries: 5
  });
}

export async function saveTelegramUserSession(session: string): Promise<void> {
  const envPath = path.join(process.cwd(), ".env");
  let envText = await fs.readFile(envPath, "utf8");
  const escapedSession = session.replace(/\n/g, "");

  if (/^TELEGRAM_USER_SESSION=.*$/m.test(envText)) {
    envText = envText.replace(/^TELEGRAM_USER_SESSION=.*$/m, `TELEGRAM_USER_SESSION=${escapedSession}`);
  } else {
    envText += `${envText.endsWith("\n") ? "" : "\n"}TELEGRAM_USER_SESSION=${escapedSession}\n`;
  }

  await fs.writeFile(envPath, envText);
}

export async function sendTelegramUserMessage(input: {
  client: TelegramClient;
  chatId: string;
  text: string;
}): Promise<void> {
  await input.client.sendMessage(input.chatId, {
    message: input.text
  });
}
