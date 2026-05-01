import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { planCustomRequestAction } from "../services/customRequests";
import { generateReply } from "../services/llm";
import { getFanMemory, updateFanMemoryAfterExchange, type FanIdentity } from "../services/memory";
import { buildMemorySummary, buildPersonaPrompt } from "../services/persona";
import { checkIncomingMessageSafety, checkOutgoingReplySafety, normalizeBotReply, type SafetyBlockReason } from "../services/safety";
import { getSocialHandoffReply } from "../services/socialHandoff";
import { sendWhatsAppMessage, verifyWhatsAppWebhookSignature } from "../services/whatsapp";

const whatsappWebhookSchema = z
  .object({
    object: z.literal("whatsapp_business_account").optional(),
    entry: z
      .array(
        z
          .object({
            changes: z
              .array(
                z
                  .object({
                    value: z
                      .object({
                        messages: z
                          .array(
                            z
                              .object({
                                from: z.string().trim().min(1),
                                id: z.string().trim().min(1),
                                timestamp: z.string().optional(),
                                type: z.string().trim().min(1),
                                text: z.object({ body: z.string().trim().min(1).max(4000) }).optional()
                              })
                              .passthrough()
                          )
                          .optional(),
                        contacts: z
                          .array(
                            z
                              .object({
                                wa_id: z.string().optional(),
                                profile: z.object({ name: z.string().optional() }).optional()
                              })
                              .passthrough()
                          )
                          .optional()
                      })
                      .passthrough()
                  })
                  .passthrough()
              )
              .optional()
          })
          .passthrough()
      )
      .optional()
  })
  .passthrough();

const localWhatsAppTestSchema = z.object({
  from: z.string().trim().min(1).default("15555550123"),
  displayName: z.string().trim().min(1).default("Alex"),
  text: z.string().trim().min(1).max(4000).default("hii")
});

interface NormalizedWhatsAppMessage {
  from: string;
  messageId: string;
  messageText: string;
  displayName?: string;
}

export const whatsappWebhookRouter = Router();

whatsappWebhookRouter.get("/webhooks/whatsapp", (req: Request, res: Response) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];

  if (mode === "subscribe" && token === process.env.WHATSAPP_VERIFY_TOKEN && typeof challenge === "string") {
    res.status(200).send(challenge);
    return;
  }

  res.status(403).json({
    ok: false,
    error: "invalid_whatsapp_verification"
  });
});

whatsappWebhookRouter.post("/webhooks/whatsapp", async (req: Request, res: Response, next) => {
  try {
    const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;

    if (!verifyWhatsAppWebhookSignature(rawBody, req.header("x-hub-signature-256"))) {
      res.status(401).json({ ok: false, error: "invalid_whatsapp_signature" });
      return;
    }

    const parsed = whatsappWebhookSchema.safeParse(req.body);

    if (!parsed.success) {
      res.json({ ok: true, ignored: true, reason: "invalid_or_unsupported_whatsapp_event" });
      return;
    }

    const messages = normalizeWhatsAppMessages(parsed.data);
    const results = [];

    for (const message of messages) {
      results.push(await handleIncomingWhatsAppMessage(message));
    }

    res.json({ ok: true, processed: results.length, results });
  } catch (error) {
    next(error);
  }
});

whatsappWebhookRouter.post("/test/whatsapp", async (req: Request, res: Response, next) => {
  try {
    const parsed = localWhatsAppTestSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ ok: false, error: "invalid_test_whatsapp_message", details: parsed.error.flatten() });
      return;
    }

    const result = await handleIncomingWhatsAppMessage({
      from: parsed.data.from,
      displayName: parsed.data.displayName,
      messageId: `wa_test_${Date.now()}`,
      messageText: parsed.data.text
    });

    res.json({ ok: true, mocked: true, ...result });
  } catch (error) {
    next(error);
  }
});

async function handleIncomingWhatsAppMessage(message: NormalizedWhatsAppMessage) {
  const fan: FanIdentity = {
    id: `whatsapp:${message.from}`,
    displayName: message.displayName
  };
  const memory = await getFanMemory(fan);
  const incomingSafety = checkIncomingMessageSafety(message.messageText);

  let reply: string;
  let blockedReason: SafetyBlockReason | undefined;

  if (incomingSafety.allowed === false) {
    blockedReason = incomingSafety.reason;
    reply = incomingSafety.boundaryMessage;
  } else {
    const socialHandoff = getSocialHandoffReply(message.messageText);

    if (socialHandoff) {
      reply = socialHandoff.text;
    } else {
      const memorySummary = buildMemorySummary(memory);
      const personaPrompt = buildPersonaPrompt({
        displayName: fan.displayName ?? "Fan",
        memorySummary
      });

      const draftReply = await generateReply({
        userMessage: message.messageText,
        personaPrompt,
        memorySummary
      });

      const normalizedReply = normalizeBotReply(draftReply);
      const outgoingSafety = checkOutgoingReplySafety(normalizedReply);
      reply = outgoingSafety.allowed === false ? outgoingSafety.boundaryMessage : normalizedReply;
      blockedReason = outgoingSafety.allowed === false ? outgoingSafety.reason : undefined;
    }
  }

  const customRequestAction =
    incomingSafety.allowed === false
      ? { type: "none" as const }
      : await planCustomRequestAction({
          fan,
          chatId: message.from,
          userMessage: message.messageText,
          memory
        });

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
    }
  }

  await sendWhatsAppMessage({
    to: message.from,
    text: reply
  });

  await updateFanMemoryAfterExchange({
    fan,
    previousMemory: memory,
    channelLabel: "whatsapp",
    userMessage: message.messageText,
    botReply:
      customRequestAction.type === "soft_custom_pitch"
        ? `${reply} [whatsapp soft custom request pitch]`
        : customRequestAction.type === "ask_custom_details"
          ? `${reply} [whatsapp asked for custom request details]`
          : customRequestAction.type === "submitted_custom_request"
            ? `${reply} [whatsapp submitted custom request to creator]`
            : customRequestAction.type === "quote_custom_price"
              ? `${reply} [whatsapp quoted custom price]`
              : customRequestAction.type === "counter_custom_price"
                ? `${reply} [whatsapp countered custom price]`
                : customRequestAction.type === "payment_followup"
                  ? `${reply} [whatsapp custom payment followup]`
                  : reply,
    blockedReason
  });

  return {
    channel: "whatsapp",
    whatsapp_user_id: message.from,
    incoming_message_id: message.messageId,
    blocked: Boolean(blockedReason),
    blocked_reason: blockedReason ?? null,
    custom_request_action: customRequestAction.type,
    reply
  };
}

function normalizeWhatsAppMessages(event: z.infer<typeof whatsappWebhookSchema>): NormalizedWhatsAppMessage[] {
  const messages: NormalizedWhatsAppMessage[] = [];

  for (const entry of event.entry ?? []) {
    for (const change of entry.changes ?? []) {
      const contactNameById = new Map<string, string | undefined>();

      for (const contact of change.value.contacts ?? []) {
        if (contact.wa_id) {
          contactNameById.set(contact.wa_id, contact.profile?.name);
        }
      }

      for (const message of change.value.messages ?? []) {
        if (message.type !== "text" || !message.text?.body) {
          continue;
        }

        messages.push({
          from: message.from,
          messageId: message.id,
          messageText: message.text.body,
          displayName: contactNameById.get(message.from)
        });
      }
    }
  }

  return messages;
}
