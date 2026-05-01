import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { generateChatPipelineReply } from "../services/chatPipeline";
import {
  getTelegramWebhookInfo,
  sendTelegramMessage,
  setTelegramWebhook,
  verifyTelegramWebhookSecret
} from "../services/telegram";
import { pickTelegramDatasetPhotoPath } from "../services/telegramPhotoDataset";

const telegramUpdateSchema = z
  .object({
    update_id: z.number().int(),
    message: z
      .object({
        message_id: z.number().int(),
        text: z.string().trim().min(1).max(4000).optional(),
        chat: z.object({
          id: z.union([z.number().int(), z.string()]),
          type: z.string().optional()
        }),
        from: z
          .object({
            id: z.number().int(),
            first_name: z.string().optional(),
            last_name: z.string().optional(),
            username: z.string().optional()
          })
          .optional()
      })
      .passthrough()
      .optional()
  })
  .passthrough();

const localTelegramTestSchema = z.object({
  chatId: z.union([z.number().int(), z.string()]).default("telegram_test_chat"),
  userId: z.number().int().default(123456),
  displayName: z.string().trim().min(1).default("Alex"),
  text: z.string().trim().min(1).max(4000).default("hii")
});

interface NormalizedTelegramMessage {
  chatId: number | string;
  userId: number;
  displayName?: string;
  messageId: number | string;
  messageText: string;
}

export const telegramWebhookRouter = Router();

/** Telegram closes the HTTP connection if the handler does not respond quickly; LLM work runs in the background. */
const processedTelegramUpdateIds = new Set<number>();
const MAX_TELEGRAM_UPDATE_DEDUP = 5000;

function rememberTelegramUpdateId(updateId: number): boolean {
  if (processedTelegramUpdateIds.has(updateId)) {
    return false;
  }

  processedTelegramUpdateIds.add(updateId);

  if (processedTelegramUpdateIds.size > MAX_TELEGRAM_UPDATE_DEDUP) {
    const toDrop = processedTelegramUpdateIds.size - Math.floor(MAX_TELEGRAM_UPDATE_DEDUP * 0.75);

    for (let i = 0; i < toDrop; i++) {
      const first = processedTelegramUpdateIds.values().next().value;

      if (first === undefined) {
        break;
      }

      processedTelegramUpdateIds.delete(first);
    }
  }

  return true;
}

telegramWebhookRouter.get("/webhooks/telegram", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: "telegram_webhook",
    message: "Telegram webhook endpoint is live. Telegram should call this URL with POST."
  });
});

telegramWebhookRouter.post("/webhooks/telegram", async (req: Request, res: Response, next) => {
  try {
    if (!verifyTelegramWebhookSecret(req.header("x-telegram-bot-api-secret-token"))) {
      res.status(401).json({ ok: false, error: "invalid_telegram_webhook_secret" });
      return;
    }

    const parsed = telegramUpdateSchema.safeParse(req.body);

    if (!parsed.success || !parsed.data.message?.text) {
      res.json({ ok: true, ignored: true, reason: "unsupported_telegram_update" });
      return;
    }

    const message = parsed.data.message;

    if (isTelegramCommand(message.text)) {
      res.json({ ok: true, ignored: true, reason: "telegram_command" });
      return;
    }

    const updateId = parsed.data.update_id;

    if (!rememberTelegramUpdateId(updateId)) {
      res.json({ ok: true, duplicate: true, update_id: updateId });
      return;
    }

    const payload = {
      chatId: message.chat.id,
      userId: message.from?.id ?? Number(message.chat.id),
      displayName: buildDisplayName(message.from),
      messageId: message.message_id,
      messageText: message.text
    };

    void handleIncomingTelegramMessage(payload).catch((error) => {
      console.error(
        JSON.stringify({
          level: "error",
          message: "Telegram webhook background handler failed",
          update_id: updateId,
          detail: error instanceof Error ? error.message : "Unknown error"
        })
      );
    });

    res.json({ ok: true, accepted: true, update_id: updateId });
  } catch (error) {
    next(error);
  }
});

telegramWebhookRouter.post("/test/telegram", async (req: Request, res: Response, next) => {
  try {
    const parsed = localTelegramTestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ ok: false, error: "invalid_test_telegram_message", details: parsed.error.flatten() });
      return;
    }

    const result = await handleIncomingTelegramMessage({
      chatId: parsed.data.chatId,
      userId: parsed.data.userId,
      displayName: parsed.data.displayName,
      messageId: `tg_test_${Date.now()}`,
      messageText: parsed.data.text
    });

    res.json({ ok: true, mocked: true, ...result });
  } catch (error) {
    next(error);
  }
});

telegramWebhookRouter.post("/api/telegram/set-webhook", async (req: Request, res: Response, next) => {
  try {
    if (!isAuthorizedAdminRequest(req)) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }

    const result = await setTelegramWebhook();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

telegramWebhookRouter.get("/api/telegram/webhook-info", async (req: Request, res: Response, next) => {
  try {
    if (!isAuthorizedAdminRequest(req)) {
      res.status(401).json({ ok: false, error: "unauthorized" });
      return;
    }

    const result = await getTelegramWebhookInfo();
    res.json({ ok: true, result });
  } catch (error) {
    next(error);
  }
});

async function handleIncomingTelegramMessage(message: NormalizedTelegramMessage) {
  console.log(
    JSON.stringify({
      level: "info",
      message: "Telegram bot pipeline started",
      telegram_user_id: message.userId
    })
  );

  const result = await generateChatPipelineReply({
    fan: {
      id: `telegram:${message.userId}`,
      displayName: message.displayName
    },
    chatId: String(message.chatId),
    userMessage: message.messageText,
    channelLabel: "telegram"
  });

  const photoPath = await pickTelegramDatasetPhotoPath();

  await sendTelegramMessage({
    chatId: message.chatId,
    text: result.reply,
    photoPath
  });

  console.log(
    JSON.stringify({
      level: "info",
      message: "Telegram bot reply sent",
      channel: "telegram",
      route: result.route,
      blocked: result.blocked
    })
  );

  return {
    channel: "telegram",
    telegram_user_id: message.userId,
    chat_id: message.chatId,
    incoming_message_id: message.messageId,
    blocked: result.blocked,
    blocked_reason: result.blockedReason,
    custom_request_action: result.customRequestAction,
    route: result.route,
    reply: result.reply
  };
}

function isTelegramCommand(text: string): boolean {
  return /^\/[a-z0-9_]+(?:@[a-z0-9_]+)?(?:\s|$)/i.test(text.trim());
}

function buildDisplayName(from: z.infer<typeof telegramUpdateSchema>["message"]["from"]): string | undefined {
  if (!from) {
    return undefined;
  }

  return [from.first_name, from.last_name].filter(Boolean).join(" ") || from.username;
}

function isAuthorizedAdminRequest(req: Request): boolean {
  const adminToken = process.env.OAUTH_ADMIN_TOKEN || process.env.ADMIN_API_TOKEN;

  if (!adminToken) {
    return process.env.NODE_ENV !== "production";
  }

  return req.header("x-oauth-admin-token") === adminToken || req.header("x-admin-api-token") === adminToken;
}
