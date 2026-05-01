import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { recordSalesEvent } from "../services/contentCatalog";
import { planCustomRequestAction } from "../services/customRequests";
import { sendFanvueMessage, verifyFanvueWebhookSignature } from "../services/fanvue";
import { generateReply } from "../services/llm";
import {
  getFanMemory,
  recordFanMonetizationEvent,
  updateFanMemoryAfterExchange,
  type FanIdentity
} from "../services/memory";
import { buildMemorySummary, buildPersonaPrompt } from "../services/persona";
import { planSalesAction } from "../services/sales";
import { getSocialHandoffReply } from "../services/socialHandoff";
import {
  checkIncomingMessageSafety,
  checkOutgoingReplySafety,
  normalizeBotReply,
  type SafetyBlockReason
} from "../services/safety";

const mockedIncomingMessageEventSchema = z
  .object({
    type: z.literal("message.received"),
    chat_id: z.string().trim().min(1),
    fan: z.object({
      id: z.string().trim().min(1),
      display_name: z.string().trim().min(1).default("Fan")
    }),
    message: z.object({
      id: z.string().trim().min(1),
      text: z.string().trim().min(1).max(4000)
    })
  })
  .passthrough();

const documentedMessageReceivedWebhookSchema = z
  .object({
    message: z.object({
      uuid: z.string().trim().min(1),
      text: z.string().trim().min(1).max(5000),
      hasMedia: z.boolean().optional(),
      createdAt: z.string().optional()
    }),
    messageUuid: z.string().trim().min(1),
    sender: z.object({
      uuid: z.string().trim().min(1),
      handle: z.string().optional(),
      displayName: z.string().trim().min(1).default("Fan"),
      avatarUrl: z.string().nullable().optional()
    }),
    recipientUuid: z.string().trim().min(1),
    timestamp: z.string().optional()
  })
  .passthrough();

const fanvueIncomingMessageEventSchema = z.union([
  mockedIncomingMessageEventSchema,
  documentedMessageReceivedWebhookSchema
]);

const fanvuePurchaseReceivedWebhookSchema = z
  .object({
    postUuid: z.string().optional(),
    routeUuid: z.string().optional(),
    price: z.number().int().nonnegative(),
    recipientUuid: z.string().trim().min(1),
    sender: z.object({
      uuid: z.string().trim().min(1),
      handle: z.string().optional(),
      displayName: z.string().trim().min(1).default("Fan"),
      avatarUrl: z.string().nullable().optional()
    }),
    timestamp: z.string().optional()
  })
  .passthrough();

const fanvueTipReceivedWebhookSchema = z
  .object({
    context: z.enum(["post", "message"]),
    postUuid: z.string().optional(),
    messageUuid: z.string().optional(),
    recipientUuid: z.string().trim().min(1),
    senderUuid: z.string().trim().min(1),
    price: z.number().int().nonnegative(),
    sender: z.object({
      uuid: z.string().trim().min(1),
      handle: z.string().optional(),
      displayName: z.string().trim().min(1).default("Fan"),
      avatarUrl: z.string().nullable().optional()
    }),
    timestamp: z.string().optional()
  })
  .passthrough();

const fanvueWebhookEventSchema = z.union([
  fanvueIncomingMessageEventSchema,
  fanvuePurchaseReceivedWebhookSchema,
  fanvueTipReceivedWebhookSchema
]);

const defaultMockFanvueUuid = "00000000-0000-4000-8000-00000000f001";

const localTestMessageSchema = z.object({
  chatId: z.string().trim().min(1).default(defaultMockFanvueUuid),
  fanId: z.string().trim().min(1).default(defaultMockFanvueUuid),
  displayName: z.string().trim().min(1).default("Alex"),
  text: z.string().trim().min(1).max(4000).default("hey what are you doing")
});

export type FanvueIncomingMessageEvent = z.infer<typeof fanvueIncomingMessageEventSchema>;
type FanvuePurchaseReceivedWebhook = z.infer<typeof fanvuePurchaseReceivedWebhookSchema>;
type FanvueTipReceivedWebhook = z.infer<typeof fanvueTipReceivedWebhookSchema>;
type FanvueWebhookEvent = z.infer<typeof fanvueWebhookEventSchema>;
type MockedIncomingMessageEvent = z.infer<typeof mockedIncomingMessageEventSchema>;

interface NormalizedIncomingMessage {
  chatIdOrUserUuid: string;
  fan: FanIdentity;
  messageId: string;
  messageText: string;
}

export const fanvueWebhookRouter = Router();

fanvueWebhookRouter.get("/webhooks/fanvue", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    endpoint: "fanvue_webhook",
    message: "Webhook endpoint is live. Fanvue should call this URL with POST, not GET."
  });
});

fanvueWebhookRouter.post("/webhooks/fanvue", async (req: Request, res: Response, next) => {
  try {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

    if (!verifyFanvueWebhookSignature(rawBody, req.header("x-fanvue-signature"))) {
      res.status(401).json({
        ok: false,
        error: "invalid_webhook_signature"
      });
      return;
    }

    const parsed = fanvueWebhookEventSchema.safeParse(req.body);

    if (!parsed.success) {
      console.log({
        level: "info",
        message: "Ignored unsupported Fanvue webhook event",
        body_keys: req.body && typeof req.body === "object" ? Object.keys(req.body) : []
      });

      res.json({
        ok: true,
        ignored: true,
        reason: "unsupported_or_empty_event"
      });
      return;
    }

    const result = await handleFanvueWebhookEvent(parsed.data);
    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

fanvueWebhookRouter.post("/test/message", async (req: Request, res: Response, next) => {
  try {
    const parsed = localTestMessageSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: "invalid_test_message",
        details: parsed.error.flatten()
      });
      return;
    }

    const event: FanvueIncomingMessageEvent = {
      type: "message.received",
      chat_id: parsed.data.chatId,
      fan: {
        id: parsed.data.fanId,
        display_name: parsed.data.displayName
      },
      message: {
        id: `msg_test_${Date.now()}`,
        text: parsed.data.text
      }
    };

    const result = await handleIncomingFanvueMessage(event);
    res.json({ ok: true, mocked: true, ...result });
  } catch (error) {
    next(error);
  }
});

export async function handleIncomingFanvueMessage(event: FanvueIncomingMessageEvent) {
  const normalizedEvent = normalizeIncomingMessageEvent(event);
  const fan = normalizedEvent.fan;

  const memory = await getFanMemory(fan);
  const incomingSafety = checkIncomingMessageSafety(normalizedEvent.messageText);

  let reply: string;
  let blockedReason: SafetyBlockReason | undefined;

  if (incomingSafety.allowed === false) {
    blockedReason = incomingSafety.reason;
    reply = incomingSafety.boundaryMessage;
  } else {
    const socialHandoff = getSocialHandoffReply(normalizedEvent.messageText);

    if (socialHandoff) {
      reply = socialHandoff.text;
    } else {
      const memorySummary = buildMemorySummary(memory);
      const personaPrompt = buildPersonaPrompt({
        displayName: fan.displayName ?? "Fan",
        memorySummary
      });

      const draftReply = await generateReply({
        userMessage: normalizedEvent.messageText,
        personaPrompt,
        memorySummary
      });

      const normalizedReply = normalizeBotReply(draftReply);
      const outgoingSafety = checkOutgoingReplySafety(normalizedReply);

      if (outgoingSafety.allowed === false) {
        blockedReason = outgoingSafety.reason;
        reply = outgoingSafety.boundaryMessage;
      } else {
        reply = normalizedReply;
      }
    }
  }

  const customRequestAction =
    incomingSafety.allowed === false
      ? { type: "none" as const }
      : await planCustomRequestAction({
          userMessage: normalizedEvent.messageText,
          memory,
          fan,
          chatId: normalizedEvent.chatIdOrUserUuid
        });

  const salesAction =
    incomingSafety.allowed === false || customRequestAction.type !== "none"
      ? { type: "none" as const }
      : await planSalesAction({
          userMessage: normalizedEvent.messageText,
          memory,
          fanvueUserId: fan.id
        });

  let sentMessageUuid: string | null = null;
  let salesEventStatus: "soft_offer" | "paid_offer" | null = null;
  let customRequestStatus:
    | "soft_custom_pitch"
    | "ask_custom_details"
    | "quote_custom_price"
    | "counter_custom_price"
    | "submitted_custom_request"
    | "payment_followup"
    | null = null;

  if (customRequestAction.type !== "none") {
    const combinedReply =
      customRequestAction.type === "submitted_custom_request" ||
      customRequestAction.type === "ask_custom_details" ||
      customRequestAction.type === "quote_custom_price" ||
      customRequestAction.type === "counter_custom_price" ||
      customRequestAction.type === "payment_followup"
        ? customRequestAction.text
        : normalizeBotReply(`${reply} ${customRequestAction.text}`);
    const outgoingSafety = checkOutgoingReplySafety(combinedReply);

    if (outgoingSafety.allowed === false) {
      blockedReason = outgoingSafety.reason;
      reply = outgoingSafety.boundaryMessage;
    } else {
      reply = combinedReply;
      customRequestStatus = customRequestAction.type;
    }

    const sent = await sendFanvueMessage(normalizedEvent.chatIdOrUserUuid, reply);
    sentMessageUuid = sent.messageUuid;
  } else if (salesAction.type === "paid_offer") {
    const outgoingSafety = checkOutgoingReplySafety(salesAction.text);

    if (outgoingSafety.allowed === false) {
      blockedReason = outgoingSafety.reason;
      reply = outgoingSafety.boundaryMessage;
      const sent = await sendFanvueMessage(normalizedEvent.chatIdOrUserUuid, reply);
      sentMessageUuid = sent.messageUuid;
    } else {
      reply = salesAction.text;
      const sent = await sendFanvueMessage(normalizedEvent.chatIdOrUserUuid, reply, {
        mediaUuids: salesAction.contentItem.media_uuids,
        priceCents: salesAction.contentItem.price_cents
      });
      sentMessageUuid = sent.messageUuid;
      salesEventStatus = "paid_offer";
    }
  } else {
    if (salesAction.type === "soft_offer") {
      const combinedReply = normalizeBotReply(`${reply} ${salesAction.text}`);
      const outgoingSafety = checkOutgoingReplySafety(combinedReply);

      if (outgoingSafety.allowed === false) {
        blockedReason = outgoingSafety.reason;
        reply = outgoingSafety.boundaryMessage;
      } else {
        reply = combinedReply;
        salesEventStatus = "soft_offer";
      }
    }

    const sent = await sendFanvueMessage(normalizedEvent.chatIdOrUserUuid, reply);
    sentMessageUuid = sent.messageUuid;
  }

  if (salesEventStatus && salesAction.type !== "none") {
    await recordSalesEvent({
      fanvueUserId: fan.id,
      chatId: normalizedEvent.chatIdOrUserUuid,
      contentItemId: salesAction.contentItem.id,
      fanvueMessageUuid: sentMessageUuid,
      offerText: reply,
      priceCents: salesAction.type === "paid_offer" ? salesAction.contentItem.price_cents : null,
      status: salesEventStatus,
      metadata: {
        trigger_message_id: normalizedEvent.messageId
      }
    });
  }

  await updateFanMemoryAfterExchange({
    fan,
    previousMemory: memory,
    channelLabel: "fanvue",
    userMessage: normalizedEvent.messageText,
    botReply:
      customRequestStatus === "soft_custom_pitch"
        ? `${reply} [soft custom request pitch]`
        : customRequestStatus === "ask_custom_details"
          ? `${reply} [asked for custom request details]`
          : customRequestStatus === "submitted_custom_request"
            ? `${reply} [submitted custom request to creator]`
            : customRequestStatus === "quote_custom_price"
              ? `${reply} [quoted custom price]`
              : customRequestStatus === "counter_custom_price"
                ? `${reply} [countered custom price]`
                : customRequestStatus === "payment_followup"
                  ? `${reply} [custom payment followup]`
                  : salesEventStatus === "soft_offer"
                    ? `${reply} [soft content offer]`
                    : reply,
    blockedReason
  });

  return {
    chat_id: normalizedEvent.chatIdOrUserUuid,
    fanvue_user_id: fan.id,
    incoming_message_id: normalizedEvent.messageId,
    blocked: Boolean(blockedReason),
    blocked_reason: blockedReason ?? null,
    reply,
    custom_request_action: customRequestAction.type,
    sales_action: salesAction.type,
    paid_offer_sent: salesEventStatus === "paid_offer"
  };
}

export async function handleFanvueWebhookEvent(event: FanvueWebhookEvent) {
  if (isFanvuePurchaseEvent(event)) {
    return handleFanvuePurchaseReceived(event);
  }

  if (isFanvueTipEvent(event)) {
    return handleFanvueTipReceived(event);
  }

  return handleIncomingFanvueMessage(event);
}

async function handleFanvuePurchaseReceived(event: FanvuePurchaseReceivedWebhook) {
  await recordFanMonetizationEvent({
    fan: {
      id: event.sender.uuid,
      displayName: event.sender.displayName
    },
    amountCents: event.price,
    kind: "purchase"
  });

  await recordSalesEvent({
    fanvueUserId: event.sender.uuid,
    chatId: null,
    fanvueMessageUuid: event.routeUuid ?? null,
    priceCents: event.price,
    status: "purchased",
    metadata: {
      postUuid: event.postUuid ?? null,
      routeUuid: event.routeUuid ?? null,
      timestamp: event.timestamp ?? null
    }
  });

  return {
    event: "purchase.received",
    fanvue_user_id: event.sender.uuid,
    price_cents: event.price
  };
}

async function handleFanvueTipReceived(event: FanvueTipReceivedWebhook) {
  await recordFanMonetizationEvent({
    fan: {
      id: event.sender.uuid,
      displayName: event.sender.displayName
    },
    amountCents: event.price,
    kind: "tip"
  });

  await recordSalesEvent({
    fanvueUserId: event.sender.uuid,
    chatId: null,
    fanvueMessageUuid: event.messageUuid ?? null,
    priceCents: event.price,
    status: "tipped",
    metadata: {
      context: event.context,
      postUuid: event.postUuid ?? null,
      messageUuid: event.messageUuid ?? null,
      timestamp: event.timestamp ?? null
    }
  });

  return {
    event: "tip.received",
    fanvue_user_id: event.sender.uuid,
    price_cents: event.price
  };
}

function normalizeIncomingMessageEvent(event: FanvueIncomingMessageEvent): NormalizedIncomingMessage {
  if (isMockedIncomingMessageEvent(event)) {
    return {
      chatIdOrUserUuid: event.chat_id,
      fan: {
        id: event.fan.id,
        displayName: event.fan.display_name
      },
      messageId: event.message.id,
      messageText: event.message.text
    };
  }

  return {
    // Fanvue's documented send-message endpoint uses the sender/user UUID.
    chatIdOrUserUuid: event.sender.uuid,
    fan: {
      id: event.sender.uuid,
      displayName: event.sender.displayName
    },
    messageId: event.messageUuid || event.message.uuid,
    messageText: event.message.text
  };
}

function isMockedIncomingMessageEvent(event: FanvueIncomingMessageEvent): event is MockedIncomingMessageEvent {
  return "chat_id" in event;
}

function isFanvuePurchaseEvent(event: FanvueWebhookEvent): event is FanvuePurchaseReceivedWebhook {
  return "price" in event && "sender" in event && ("routeUuid" in event || "postUuid" in event) && !("context" in event);
}

function isFanvueTipEvent(event: FanvueWebhookEvent): event is FanvueTipReceivedWebhook {
  return "price" in event && "sender" in event && "context" in event;
}
