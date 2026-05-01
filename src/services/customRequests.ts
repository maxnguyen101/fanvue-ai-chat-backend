import fs from "node:fs/promises";
import path from "node:path";
import type { FanIdentity, FanMemory } from "./memory";
import { sendCreatorEmail } from "./email";
import { generateClassifierText } from "./llm";
import { isSpanish, type DetectedLanguage } from "./language";

export type CustomRequestAction =
  | { type: "none" }
  | { type: "soft_custom_pitch"; text: string }
  | { type: "ask_custom_details"; text: string }
  | { type: "quote_custom_price"; text: string }
  | { type: "counter_custom_price"; text: string }
  | { type: "submitted_custom_request"; text: string }
  | { type: "payment_followup"; text: string };

interface CustomRequestInput {
  fan: FanIdentity;
  chatId: string;
  userMessage: string;
  memory: FanMemory | null;
  language?: DetectedLanguage;
}

type CustomIntent =
  | "normal_chat"
  | "cancel_custom"
  | "custom_request"
  | "custom_details"
  | "vague_custom"
  | "ask_price"
  | "accept_price"
  | "counter_offer";

export interface PendingCustomRequest {
  fanvue_user_id: string;
  chat_id: string;
  display_name: string | null;
  status: "collecting_details" | "quoted" | "submitted";
  prompt_message: string;
  request_details: string;
  quoted_price?: number | null;
  created_at: string;
  updated_at: string;
}

const recentPitchHours = 12;
const pendingCustomMinutes = 20;

export async function planCustomRequestAction(input: CustomRequestInput): Promise<CustomRequestAction> {
  // Girlfriend-chat default: paid custom / pricing workflow is OFF unless explicitly enabled.
  if (process.env.CUSTOM_REQUESTS_ENABLED !== "true") {
    return { type: "none" };
  }

  const message = input.userMessage.trim();
  const normalized = normalizeLoose(message.toLowerCase());
  const language = input.language ?? "english";
  const pending = await getPendingCustomRequest(input.fan.id);
  const intent = await classifyCustomIntent({
    message,
    normalized,
    pending,
    memory: input.memory
  });

  if (pending?.status === "quoted") {
    const offeredPrice = extractOfferedPrice(normalized);
    const quotedPrice = pending.quoted_price ?? getCustomBasePrice();

    if (intent === "cancel_custom") {
      await closePendingCustomRequest(input.fan.id);
      return { type: "none" };
    }

    if (intent === "normal_chat") {
      return { type: "none" };
    }

    if (intent === "ask_price") {
      return {
        type: "quote_custom_price",
        text: `I’d keep that one locked at $${quotedPrice}. still want me to save it for you?`
      };
    }

    if (intent === "accept_price" || hasPaymentIntent(normalized) || hasAcceptanceIntent(normalized)) {
      if (offeredPrice !== null && offeredPrice < getCustomMinPrice()) {
        return {
        type: "counter_custom_price",
          text: customText(language, "counterMin", getCustomMinPrice())
        };
      }

      const acceptedPrice = Math.max(offeredPrice ?? quotedPrice, getCustomMinPrice());
      await submitCustomRequest({
        ...pending,
        status: "submitted",
        quoted_price: acceptedPrice,
        updated_at: new Date().toISOString()
      });

      return {
        type: "submitted_custom_request",
        text: customText(language, "submitted", acceptedPrice)
      };
    }

    if (intent === "counter_offer" || offeredPrice !== null) {
      if (offeredPrice >= getCustomMinPrice()) {
        await submitCustomRequest({
          ...pending,
          status: "submitted",
          quoted_price: offeredPrice,
          updated_at: new Date().toISOString()
        });

        return {
          type: "submitted_custom_request",
          text: customText(language, "submittedCounter", offeredPrice)
        };
      }

      return {
        type: "counter_custom_price",
        text: customText(language, "counterOffer", offeredPrice, getCustomMinPrice())
      };
    }
  }

  if (hasPaymentIntent(normalized) && (await hasRecentSubmittedCustom(input.fan.id))) {
    return {
      type: "payment_followup",
      text: customText(language, "paymentFollowup")
    };
  }

  if (pending?.status === "collecting_details" && intent === "cancel_custom") {
    await closePendingCustomRequest(input.fan.id);
    return { type: "none" };
  }

  if (pending?.status === "collecting_details" && intent === "normal_chat") {
    return { type: "none" };
  }

  if (pending?.status === "collecting_details" && intent === "ask_price") {
    return {
      type: "ask_custom_details",
      text: customText(language, "askPrice", getCustomBasePrice(), getCustomDetailedPrice())
    };
  }

  if (pending?.status === "collecting_details" && isGoodCustomDetail(message)) {
    const quotedPrice = quoteCustomPrice(message);
    await savePendingCustomRequest({
      ...pending,
      request_details: message,
      status: "quoted",
      quoted_price: quotedPrice,
      updated_at: new Date().toISOString()
    });

    return {
      type: "quote_custom_price",
      text: customText(language, "quote", quotedPrice)
    };
  }

  if (pending?.status === "collecting_details") {
    return {
      type: "ask_custom_details",
      text: getCustomDetailNudge(normalized, language)
    };
  }

  if (intent === "custom_details" && isGoodCustomDetail(message)) {
    const quotedPrice = quoteCustomPrice(message);
    await savePendingCustomRequest({
      fanvue_user_id: input.fan.id,
      chat_id: input.chatId,
      display_name: input.fan.displayName ?? null,
      status: "quoted",
      prompt_message: message,
      request_details: message,
      quoted_price: quotedPrice,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

    return {
      type: "quote_custom_price",
      text: customText(language, "quote", quotedPrice)
    };
  }

  if (intent === "custom_request" || intent === "ask_price" || hasCustomIntent(normalized)) {
    await savePendingCustomRequest({
      fanvue_user_id: input.fan.id,
      chat_id: input.chatId,
      display_name: input.fan.displayName ?? null,
      status: "collecting_details",
      prompt_message: message,
      request_details: "",
      quoted_price: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

    return {
      type: "ask_custom_details",
      text: customText(language, "askDetails")
    };
  }

  if (await hasRecentCustomPitch(input.fan.id)) {
    return { type: "none" };
  }

  if (
    process.env.CUSTOM_REQUEST_AUTO_PITCH === "true" &&
    countRememberedExchanges(input.memory) >= 6 &&
    hasWarmCue(normalized) &&
    intent !== "normal_chat" &&
    intent !== "cancel_custom"
  ) {
    await savePendingCustomRequest({
      fanvue_user_id: input.fan.id,
      chat_id: input.chatId,
      display_name: input.fan.displayName ?? null,
      status: "collecting_details",
      prompt_message: message,
      request_details: "",
      quoted_price: null,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    });

    return {
      type: "soft_custom_pitch",
      text: customText(language, "softPitch")
    };
  }

  return { type: "none" };
}

async function classifyCustomIntent(input: {
  message: string;
  normalized: string;
  pending: PendingCustomRequest | null;
  memory: FanMemory | null;
}): Promise<CustomIntent> {
  const fallback = classifyCustomIntentFallback(input.normalized, input.pending);

  if (
    input.pending &&
    isPendingCustomExit(input.normalized) &&
    !hasPaymentIntent(input.normalized) &&
    extractOfferedPrice(input.normalized) === null &&
    !hasAcceptanceIntent(input.normalized)
  ) {
    return "cancel_custom";
  }

  if (process.env.CUSTOM_INTENT_CLASSIFIER === "false") {
    return fallback;
  }

  if (!input.pending && fallback === "normal_chat") {
    return fallback;
  }

  const state = input.pending ? input.pending.status : "none";
  const quotedPrice = input.pending?.quoted_price ?? null;
  const raw = await generateClassifierText({
    maxTokens: 80,
    systemPrompt: [
      "Classify a fan message for a paid custom-content workflow.",
      "Return ONLY compact JSON with one key: intent.",
      "Allowed intents: normal_chat, cancel_custom, custom_request, custom_details, vague_custom, ask_price, accept_price, counter_offer.",
      "normal_chat means the fan is changing topic, answering a normal question, or chatting casually.",
      "cancel_custom means they want to stop, move on, never mind, not now, change topic, or otherwise disengage from the custom.",
      "custom_request means they ask for a pic/video/content/custom/unlock/send/show but do not give enough details.",
      "custom_details means they describe the desired content scene/outfit/pose/setting/body/content enough to quote.",
      "vague_custom means they are still talking about custom/content but too vaguely.",
      "ask_price means they ask price/how much/pay without accepting.",
      "accept_price means they agree/deal/yes/pay after a quote.",
      "counter_offer means they offer a specific amount or negotiate price.",
      "Do not classify normal questions like location/music/day/girlfriend as custom just because a custom is pending.",
      "Messages may be English, Spanish, or Spanglish. Classify by meaning, not language."
    ].join("\n"),
    userPrompt: [
      `Pending workflow state: ${state}`,
      quotedPrice === null ? "Quoted price: none" : `Quoted price: $${quotedPrice}`,
      input.memory?.last_messages ? `Recent summary: ${input.memory.last_messages.slice(-800)}` : "Recent summary: none",
      `Fan message: ${input.message}`
    ].join("\n")
  });

  const parsed = parseIntent(raw);
  if (parsed === "normal_chat" && fallback !== "normal_chat" && input.pending && !isUnrelatedToPendingCustom(input.normalized)) {
    return fallback;
  }

  return parsed ?? fallback;
}

function classifyCustomIntentFallback(message: string, pending: PendingCustomRequest | null): CustomIntent {
  if (isPendingCustomExit(message)) {
    return "cancel_custom";
  }

  const offeredPrice = extractOfferedPrice(message);

  if (offeredPrice !== null) {
    return pending?.status === "quoted" ? "counter_offer" : "ask_price";
  }

  if (pending?.status === "quoted") {
    if (hasAcceptanceIntent(message) || hasPaymentIntent(message)) {
      return "accept_price";
    }

    return isPendingCustomContinuation(message) ? "vague_custom" : "normal_chat";
  }

  if (pending?.status === "collecting_details") {
    if (hasPaymentIntent(message)) {
      return "ask_price";
    }

    if (isGoodCustomDetail(message)) {
      return "custom_details";
    }

    return isPendingCustomContinuation(message) ? "vague_custom" : "normal_chat";
  }

  if (hasPaymentIntent(message) && hasCustomIntent(message)) {
    return "custom_request";
  }

  if (hasCustomIntent(message)) {
    return isGoodCustomDetail(message) ? "custom_details" : "custom_request";
  }

  return "normal_chat";
}

function parseIntent(value: string): CustomIntent | null {
  const cleaned = value.trim().replace(/^```(?:json)?/i, "").replace(/```$/i, "").trim();

  try {
    const parsed = JSON.parse(cleaned) as { intent?: unknown };
    return isCustomIntent(parsed.intent) ? parsed.intent : null;
  } catch {
    const match = cleaned.match(
      /\b(normal_chat|cancel_custom|custom_request|custom_details|vague_custom|ask_price|accept_price|counter_offer)\b/
    );
    return isCustomIntent(match?.[1]) ? match[1] : null;
  }
}

function isCustomIntent(value: unknown): value is CustomIntent {
  return (
    value === "normal_chat" ||
    value === "cancel_custom" ||
    value === "custom_request" ||
    value === "custom_details" ||
    value === "vague_custom" ||
    value === "ask_price" ||
    value === "accept_price" ||
    value === "counter_offer"
  );
}

function hasCustomIntent(message: string): boolean {
  return /\b(custom|special|specific|request|personal|just for me|for me|make me|something for me|pic|picture|photo|content|send me|can i see|show me|pay|price|unlock|fanvue|naked|nude|foto|fotos|contenido|mandame|mándame|envia|envía|puedo ver|quiero ver|enseñame|enséñame|pagar|precio|desnuda|desnudo|especial)\b/i.test(message);
}

function hasPaymentIntent(message: string): boolean {
  return /\b(pay|price|how much|tip|buy|unlock|fanvue|purchase|pagar|pago|precio|cuanto|cuánto|propina|comprar|desbloquear)\b/i.test(message);
}

function hasAcceptanceIntent(message: string): boolean {
  return /\b(yes|yeah|yep|okay|ok|sure|deal|do it|send it|works|i can do that|that works|i'?ll pay|si|sí|dale|va|esta bien|está bien|lo pago|puedo pagar|me sirve)\b/i.test(message);
}

function extractOfferedPrice(message: string): number | null {
  const hasCurrencyMarker = /(?:\$|usd|dollars?|bucks?)/i.test(message);
  const isBarePriceReply = /^(?:ok(?:ay)?|yeah|yes|yep|sure|deal|i can do|can do|puedo pagar|pago)?\s*\$?\s*\d{1,4}\s*(?:usd|dollars?|bucks?)?\s*$/i.test(
    message
  );
  const hasPaymentContext = /\b(pay|price|tip|buy|offer|unlock|counter|do|pagar|pago|precio|propina|comprar|oferta|desbloquear)\b/i.test(
    message
  );

  if (!hasCurrencyMarker && !isBarePriceReply && !hasPaymentContext) {
    return null;
  }

  const match = message.match(/(?:\$|usd\s*)?(\d{1,4})(?:\s*(?:dollars?|bucks?|usd))?/i);
  if (!match) {
    return null;
  }

  const price = Number(match[1]);
  return Number.isFinite(price) ? price : null;
}

function getCustomMinPrice(): number {
  return readPriceEnv("CUSTOM_MIN_PRICE", 10);
}

function getCustomBasePrice(): number {
  return readPriceEnv("CUSTOM_BASE_PRICE", 15);
}

function getCustomDetailedPrice(): number {
  return readPriceEnv("CUSTOM_DETAILED_PRICE", 20);
}

function readPriceEnv(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

function quoteCustomPrice(message: string): number {
  const normalized = normalizeLoose(message.toLowerCase());
  const detailSignals = [
    /\b(video|long|specific|custom|private|exclusive|privado|exclusivo|especifico|específico)\b/i,
    /\b(bed|bedroom|room|mirror|outfit|pose|setting|bent|bending|standing|laying|sitting|cama|cuarto|espejo|ropa|lugar|parada|sentada|acostada|doblada)\b/i,
    /\b(naked|nude|spicy|sexy|lingerie|desnuda|desnudo|caliente|lenceria|lencería)\b/i
  ].filter((pattern) => pattern.test(normalized)).length;

  return detailSignals >= 2 ? getCustomDetailedPrice() : getCustomBasePrice();
}

function isPendingCustomExit(message: string): boolean {
  return /\b(cancel|forget it|never mind|nevermind|not now|later|stop|move on|moving on|change topic|talk about something else|cancela|olvidalo|olvídalo|mejor no|ahora no|despues|después|para|cambia de tema|hablemos de otra cosa)\b/i.test(message);
}

function isUnrelatedToPendingCustom(message: string): boolean {
  if (/\b(pic|picture|photo|custom|special|specific|request|content|send|show|see|pay|price|unlock|fanvue|vibe|pose|outfit|wearing|setting|bed|room|mirror|selfie|video|naked|nude|sexy|spicy|bent|bending|foto|contenido|mandame|mándame|envia|envía|mostrar|ver|pagar|precio|desbloquear|pose|ropa|cama|cuarto|espejo|desnuda|desnudo|caliente|lenceria|lencería)\b/i.test(message)) {
    return false;
  }

  return /\b(where are you|where you from|where are you from|where do you live|what music|music do you like|how are you|what are you doing|wyd|wbu|hbu|what about you|are you real|remember me|what do you remember|donde estas|dónde estás|de donde eres|de dónde eres|donde vives|dónde vives|que musica|qué música|como estas|cómo estás|que haces|qué haces|eres real|recuerdas|te acuerdas)\b/i.test(message);
}

function isPendingCustomContinuation(message: string): boolean {
  if (/^(no+|nah|nope|wdym|what do you mean|what mean|what you mean|yes|yeah|yep|sure|ok|okay|deal|si|sí|dale|va|que|qué|como|cómo)$/i.test(message)) {
    return true;
  }

  return /\b(pic|picture|photo|custom|special|specific|request|content|send|show|see|pay|price|unlock|fanvue|vibe|pose|outfit|wearing|setting|bed|bedroom|room|mirror|selfie|video|naked|nude|sexy|spicy|dirty|nasty|filthy|lingerie|corset|shorts|ass|cleavage|legs|bent|bending|standing|laying|sitting|hard|horny|wet|foto|fotos|contenido|mandame|mándame|envia|envía|mostrar|ver|pagar|precio|desbloquear|ropa|cama|cuarto|espejo|desnuda|desnudo|caliente|sucia|sucio|lenceria|lencería|culo|piernas|tetas|pechos|duro|mojado|mojada)\b/i.test(message);
}

function getCustomDetailNudge(message: string, language: DetectedLanguage): string {
  const spanish = isSpanish(language);

  if (/^(no+|nah|nope)\b/i.test(message)) {
    return spanish
      ? "okay, entonces dime qué vibra quieres de verdad y veo si funciona."
      : "okay, then tell me what vibe you actually want and I’ll see if it works.";
  }

  if (/\b(what do you mean|wdym|what mean|what you mean|que|qué|como|cómo)\b/i.test(message)) {
    return spanish
      ? "digo descríbeme la vibra: ropa, pose, lugar y qué tan sucio lo quieres."
      : "i mean describe the vibe for me: outfit, pose, setting, and how dirty you want it.";
  }

  if (/\b(can i see|show me|send me|send it|picture|photo|pic|puedo ver|enseñame|enséñame|mandame|mándame|foto)\b/i.test(message)) {
    return spanish
      ? "maybeee, pero dime la vibra exacta de la foto primero para saber qué tienes en mente."
      : "maybe, but tell me the exact picture vibe you want first so I know what’s in your head.";
  }

  if (/\b(naked|nude|desnuda|desnudo)\b/i.test(message)) {
    return spanish
      ? "eso todavía está muy vago lol dime también la pose o el lugar."
      : "that’s still too vague lol tell me the pose or setting too.";
  }

  return spanish
    ? "dame un poquito más de detalle primero: ropa, vibra, pose, lugar y qué tan sucio lo quieres."
    : "give me a little more detail first: outfit, vibe, pose, setting, and how nasty you want it.";
}

function hasWarmCue(message: string): boolean {
  return message.length >= 3 && !/\b(no|stop|don't|dont|later|not now)\b/i.test(message);
}

function customText(
  language: DetectedLanguage,
  key:
    | "counterMin"
    | "submitted"
    | "submittedCounter"
    | "counterOffer"
    | "paymentFollowup"
    | "askPrice"
    | "quote"
    | "askDetails"
    | "softPitch",
  firstValue?: number,
  secondValue?: number
): string {
  const spanish = isSpanish(language);

  if (!spanish) {
    switch (key) {
      case "counterMin":
        return `mm for something that dirty and private I’d need at least $${firstValue} locked. can you do that?`;
      case "submitted":
        return `okay cute, I can try to make that $${firstValue} locked custom filthy enough for you. I’m still here while you think about it.`;
      case "submittedCounter":
        return `okay, $${firstValue} works if I can make it naughty enough. I’ll keep it locked for you, but keep talking to me while I make you wait.`;
      case "counterOffer":
        return `hehe I can’t do something that private and dirty for $${firstValue}. I’d need at least $${secondValue} for that.`;
      case "paymentFollowup":
        return "yeah, if I can make that custom work I’ll keep it locked on Fanvue for you. keep talking to me while I make you wait.";
      case "askPrice":
        return `customs are usually $${firstValue}-$${secondValue}, but tell me the dirty scene first so I can price it right.`;
      case "quote":
        return `mm that’s filthy, I can picture it already. I can make it a locked custom for $${firstValue} if you want me to save it.`;
      case "askDetails":
        return "maybeee, tell me the dirty little vibe or scene in your head and I’ll see if I can make it locked.";
      case "softPitch":
        return "hehe this is getting me kinda worked up. I could send something much dirtier locked if you want the private stuff.";
    }
  }

  switch (key) {
    case "counterMin":
      return `mm para algo así de privado necesito mínimo $${firstValue} locked. puedes hacer eso?`;
    case "submitted":
      return `okay lindo, puedo intentar hacer ese custom locked de $${firstValue} bien sucio para ti. igual sigo aquí mientras lo piensas.`;
    case "submittedCounter":
      return `okay, $${firstValue} funciona si puedo hacerlo lo bastante naughty. lo dejo locked para ti, pero sigue hablándome mientras te hago esperar.`;
    case "counterOffer":
      return `hehe no puedo hacer algo tan privado y sucio por $${firstValue}. necesito mínimo $${secondValue} para eso.`;
    case "paymentFollowup":
      return "sí, si puedo hacer ese custom lo dejo locked en Fanvue para ti. sigue hablándome mientras te hago esperar.";
    case "askPrice":
      return `los customs normalmente son $${firstValue}-$${secondValue}, pero dime la escena sucia primero para ponerle precio bien.`;
    case "quote":
      return `mm qué sucio, ya me lo imaginé. puedo hacerlo locked custom por $${firstValue} si quieres que lo guarde para ti.`;
    case "askDetails":
      return "maybeee, dime la vibra o escena sucia que tienes en mente y veo si la puedo hacer locked.";
    case "softPitch":
      return "hehe me estás calentando un poquito. podría mandarte algo mucho más sucio locked si quieres lo privado.";
  }
}

function isGoodCustomDetail(message: string): boolean {
  const normalized = normalizeLoose(message.toLowerCase().trim());

  if (message.length < 8) {
    return false;
  }

  if (/^(nothing|nothin|nothign|wbu|hbu|wyd|idk|lol|haha|sure|yes|yeah|ok|okay|stop|\/stop)$/i.test(normalized)) {
    return false;
  }

  const genericRequestOnly =
    /\b(can i|could you|would you|send|show|make|custom|special|pic|picture|photo|content|naked|nude)\b/i.test(
      normalized
    ) &&
    !/\b(corset|shorts|denim|lingerie|mirror|selfie|video|tease|outfit|wearing|bed|bedroom|room|ass|legs|cleavage|black|white|red|standing|laying|sitting|bent|bending|lenceria|lencería|espejo|ropa|cama|cuarto|culo|piernas|tetas|pechos|negro|negra|blanco|blanca|rojo|roja|parada|sentada|acostada|doblada)\b/i.test(
      normalized
    );

  if (genericRequestOnly) {
    return false;
  }

  const detailSignals = [
    /\b(corset|shorts|denim|lingerie|outfit|wearing|black|white|red|lenceria|lencería|ropa|negro|negra|blanco|blanca|rojo|roja)\b/i,
    /\b(mirror|selfie|bed|bedroom|room|setting|espejo|cama|cuarto|lugar)\b/i,
    /\b(standing|laying|sitting|bent|bending|pose|parada|sentada|acostada|doblada)\b/i,
    /\b(ass|legs|cleavage|naked|nude|culo|piernas|tetas|pechos|desnuda|desnudo)\b/i,
    /\b(video|tease|spicy|sexy|dirty|nasty|filthy|caliente|sucia|sucio)\b/i
  ].filter((pattern) => pattern.test(normalized)).length;

  return detailSignals >= 2;
}

function countRememberedExchanges(memory: FanMemory | null): number {
  if (!memory?.last_messages) {
    return 0;
  }

  return memory.last_messages
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean).length;
}

async function submitCustomRequest(request: PendingCustomRequest): Promise<void> {
  await savePendingCustomRequest(request);
  await sendCreatorEmail({
    subject: `New Fanvue custom request from ${request.display_name ?? request.fanvue_user_id}`,
    text: [
      "New custom content request",
      "",
      `Fanvue user ID: ${request.fanvue_user_id}`,
      `Display name: ${request.display_name ?? "unknown"}`,
      `Chat/user target: ${request.chat_id}`,
      `Requested at: ${request.updated_at}`,
      request.quoted_price ? `Quoted price: $${request.quoted_price}` : "Quoted price: unknown",
      "",
      "Fan said:",
      request.request_details,
      "",
      "Original trigger:",
      request.prompt_message
    ].join("\n")
  });
}

async function hasRecentCustomPitch(fanvueUserId: string): Promise<boolean> {
  const since = Date.now() - recentPitchHours * 60 * 60 * 1000;
  const requests = await readCustomRequests();
  return requests.some(
    (request) =>
      request.fanvue_user_id === fanvueUserId &&
      new Date(request.updated_at).getTime() >= since &&
      (request.status === "collecting_details" || request.status === "quoted")
  );
}

async function hasRecentSubmittedCustom(fanvueUserId: string): Promise<boolean> {
  const since = Date.now() - 2 * 60 * 60 * 1000;
  const requests = await readCustomRequests();
  return requests.some(
    (request) =>
      request.fanvue_user_id === fanvueUserId &&
      new Date(request.updated_at).getTime() >= since &&
      request.status === "submitted"
  );
}

async function getPendingCustomRequest(fanvueUserId: string): Promise<PendingCustomRequest | null> {
  const requests = await readCustomRequests();
  const cutoff = Date.now() - pendingCustomMinutes * 60 * 1000;
  return (
    requests.find(
      (request) =>
        request.fanvue_user_id === fanvueUserId &&
        (request.status === "collecting_details" || request.status === "quoted") &&
        new Date(request.updated_at).getTime() >= cutoff
    ) ?? null
  );
}

async function closePendingCustomRequest(fanvueUserId: string): Promise<void> {
  await ensureDataDirectory();
  const requests = await readCustomRequests();
  const updated = requests.filter(
    (request) =>
      !(request.fanvue_user_id === fanvueUserId && (request.status === "collecting_details" || request.status === "quoted"))
  );

  await fs.writeFile(getCustomRequestsFile(), `${JSON.stringify({ requests: updated.slice(0, 500) }, null, 2)}\n`);
}
async function savePendingCustomRequest(request: PendingCustomRequest): Promise<void> {
  await ensureDataDirectory();
  const requests = await readCustomRequests();
  const existingIndex = requests.findIndex(
    (existing) =>
      existing.fanvue_user_id === request.fanvue_user_id &&
      (existing.status === "collecting_details" || existing.status === "quoted")
  );

  if (existingIndex >= 0) {
    requests[existingIndex] = request;
  } else {
    requests.unshift(request);
  }

  await fs.writeFile(getCustomRequestsFile(), `${JSON.stringify({ requests: requests.slice(0, 500) }, null, 2)}\n`);
}

async function readCustomRequests(): Promise<PendingCustomRequest[]> {
  try {
    const file = await fs.readFile(getCustomRequestsFile(), "utf8");
    const parsed = JSON.parse(file) as { requests?: PendingCustomRequest[] };
    return parsed.requests ?? [];
  } catch (error) {
    if (isMissingFileError(error)) {
      return [];
    }

    throw error;
  }
}

export async function listCustomRequests(): Promise<PendingCustomRequest[]> {
  return readCustomRequests();
}

async function ensureDataDirectory(): Promise<void> {
  await fs.mkdir(getDataDirectory(), { recursive: true });
}

function getDataDirectory(): string {
  return process.env.FANVUE_DATA_DIR || path.join(process.cwd(), "data");
}

function getCustomRequestsFile(): string {
  return process.env.CUSTOM_REQUESTS_FILE || path.join(getDataDirectory(), "customRequests.json");
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function normalizeLoose(value: string): string {
  return value
    .replace(/\bwaht\b/g, "what")
    .replace(/\baboiut\b/g, "about")
    .replace(/\bdoign\b/g, "doing")
    .replace(/\bpcitre\b/g, "picture")
    .replace(/\bpictre\b/g, "picture")
    .replace(/\bbblack\b/g, "black")
    .replace(/\bnothign\b/g, "nothing")
    .replace(/\bnevermidn\b/g, "nevermind");
}
