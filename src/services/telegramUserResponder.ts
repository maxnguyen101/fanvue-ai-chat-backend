import { NewMessage, type NewMessageEvent } from "telegram/events";
import type { TelegramClient } from "telegram";
import { generateChatPipelineReply } from "./chatPipeline";
import {
  createTelegramUserClient,
  isTelegramUserEnabled,
  sendTelegramUserMessage,
  type TelegramUserMessage
} from "./telegramUserSession";
import { pickTelegramDatasetPhotoPath } from "./telegramPhotoDataset";

const processedMessageIds = new Set<string>();
const pendingMessageBursts = new Map<string, TelegramMessageBurst>();
let started = false;

interface TelegramMessageBurst {
  chatId: string;
  senderId: string;
  displayName?: string;
  texts: string[];
  timer: NodeJS.Timeout;
}

export async function startTelegramUserResponder(): Promise<void> {
  if (started || !isTelegramUserEnabled()) {
    return;
  }

  const client = createTelegramUserClient();

  try {
    await client.connect();
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "Telegram user client connect failed",
        detail: error instanceof Error ? error.message : "Unknown error"
      })
    );
    return;
  }

  if (!(await client.checkAuthorization())) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Telegram user mode is enabled but no authorized session exists. Run npm run telegram:user:login first."
      })
    );

    try {
      await client.disconnect();
    } catch {
      // ignore
    }

    return;
  }

  started = true;

  client.addEventHandler(async (event: NewMessageEvent) => {
    try {
      const normalized = await normalizeTelegramUserEvent(event);

      if (!normalized) {
        return;
      }

      if (isTelegramCommand(normalized.text)) {
        console.log(
          JSON.stringify({
            level: "info",
            message: "Ignored Telegram user command",
            sender_id: normalized.senderId
          })
        );
        return;
      }

      if (processedMessageIds.has(normalized.messageId)) {
        return;
      }

      processedMessageIds.add(normalized.messageId);
      bufferTelegramUserMessage(client, normalized);
    } catch (error) {
      console.error(
        JSON.stringify({
          level: "error",
          message: "Telegram user responder failed",
          detail: error instanceof Error ? error.message : "Unknown error"
        })
      );
    }
  }, new NewMessage({ incoming: true }));

  console.log(JSON.stringify({ level: "info", message: "Telegram user responder started" }));
}

function bufferTelegramUserMessage(client: TelegramClient, message: TelegramUserMessage): void {
  const existing = pendingMessageBursts.get(message.senderId);

  if (existing) {
    clearTimeout(existing.timer);
    existing.texts.push(message.text);
    existing.displayName = message.displayName ?? existing.displayName;
    existing.timer = setTimeout(() => flushTelegramUserBurst(client, message.senderId), getReplyDelayMs());
    return;
  }

  pendingMessageBursts.set(message.senderId, {
    chatId: message.chatId,
    senderId: message.senderId,
    displayName: message.displayName,
    texts: [message.text],
    timer: setTimeout(() => flushTelegramUserBurst(client, message.senderId), getReplyDelayMs())
  });
}

async function flushTelegramUserBurst(client: TelegramClient, senderId: string): Promise<void> {
  const burst = pendingMessageBursts.get(senderId);

  if (!burst) {
    return;
  }

  pendingMessageBursts.delete(senderId);

  try {
    const userMessage = burst.texts.join("\n");
    const result = await generateChatPipelineReply({
      fan: {
        id: `telegram-user:${burst.senderId}`,
        displayName: burst.displayName
      },
      chatId: burst.chatId,
      userMessage,
      channelLabel: "telegram-user"
    });

    const photoPath = await pickTelegramDatasetPhotoPath();

    await sendTelegramUserMessage({
      client,
      chatId: burst.chatId,
      text: result.reply,
      photoPath
    });

    console.log(
      JSON.stringify({
        level: "info",
        message: "Telegram user account reply sent",
        channel: "telegram-user",
        route: result.route
      })
    );
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "Telegram user burst responder failed",
        detail: error instanceof Error ? error.message : "Unknown error"
      })
    );
  }
}

async function normalizeTelegramUserEvent(event: NewMessageEvent): Promise<TelegramUserMessage | null> {
  const message = event.message;

  if (!message || message.out || !message.message?.trim()) {
    return null;
  }

  const peer = message.peerId;
  // User-account DMs are PeerUser; rely on peer (isPrivate alone can miss some client builds).
  if (!peer || peer.className !== "PeerUser") {
    return null;
  }

  const senderId = String(peer.userId);
  let displayName: string | undefined;

  try {
    const sender = await message.getSender();

    if (sender && "firstName" in sender) {
      displayName = [sender.firstName, sender.lastName].filter(Boolean).join(" ") || undefined;
    }
  } catch {
    // still reply using numeric id
  }

  return {
    chatId: senderId,
    senderId,
    messageId: `${senderId}:${message.id}`,
    text: message.message.trim(),
    displayName
  };
}

function getReplyDelayMs(): number {
  const configured = Number(process.env.TELEGRAM_USER_REPLY_DELAY_MS ?? 3500);
  return Number.isFinite(configured) ? Math.max(1000, configured) : 3500;
}

function isTelegramCommand(text: string): boolean {
  return /^\/[a-z0-9_]+(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text.trim());
}
