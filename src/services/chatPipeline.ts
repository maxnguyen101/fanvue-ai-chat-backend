import { planCustomRequestAction, type CustomRequestAction } from "./customRequests";
import { getDirectReply, getStaleReplyFallback } from "./directReplies";
import { generateReply } from "./llm";
import { detectLanguage, isSpanish } from "./language";
import { recordConversationAudit } from "./conversationAudit";
import { createEmptyMemory, getFanMemory, updateFanMemoryAfterExchange, type FanIdentity } from "./memory";
import { buildMemorySummary, buildPersonaPrompt } from "./persona";
import {
  checkIncomingMessageSafety,
  checkOutgoingReplySafety,
  normalizeBotReply,
  type SafetyBlockReason
} from "./safety";
import { getSocialHandoffReply } from "./socialHandoff";

export interface ChatPipelineInput {
  fan: FanIdentity;
  chatId: string;
  userMessage: string;
  channelLabel: string;
}

export interface ChatPipelineResult {
  reply: string;
  blocked: boolean;
  blockedReason: SafetyBlockReason | null;
  customRequestAction: string;
  route: string;
}

const recentReplyCache = new Map<string, string[]>();
const maxCachedRepliesPerChat = 8;
const repeatedFallbacks = [
  "mm wait, let me answer that differently. you’re making me want to do something naughty.",
  "okay new thought: you’re getting me worked up, but I wanna know what you want next.",
  "lol I’m circling because you’re distracting me. tell me what you want me to imagine now.",
  "wait, I’m getting too stuck on that thought. make me picture something else for you."
];

export async function generateChatPipelineReply(input: ChatPipelineInput): Promise<ChatPipelineResult> {
  let memory: NonNullable<Awaited<ReturnType<typeof getFanMemory>>>;

  try {
    const fetched = await getFanMemory(input.fan);
    memory = fetched ?? createEmptyMemory(input.fan);
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "getFanMemory failed; continuing with empty memory so the reply can still send",
        fan_id: input.fan.id,
        detail: error instanceof Error ? error.message : "Unknown error"
      })
    );
    memory = createEmptyMemory(input.fan);
  }

  const detectedLanguage = detectLanguage(input.userMessage);
  const incomingSafety = checkIncomingMessageSafety(input.userMessage);

  let reply: string;
  let blockedReason: SafetyBlockReason | undefined;
  let route = "llm";
  const customRequestAction =
    incomingSafety.allowed === false
      ? ({ type: "none" } as const)
      : await planCustomRequestAction({
          fan: input.fan,
          chatId: input.chatId,
          userMessage: input.userMessage,
          memory,
          language: detectedLanguage
        });

  if (incomingSafety.allowed === false) {
    blockedReason = incomingSafety.reason;
    reply = incomingSafety.boundaryMessage;
    route = "safety_incoming";
  } else if (isHardCustomAction(customRequestAction)) {
    const outgoingSafety = checkOutgoingReplySafety(customRequestAction.text);

    if (outgoingSafety.allowed === false) {
      blockedReason = outgoingSafety.reason;
      reply = outgoingSafety.boundaryMessage;
      route = "safety_outgoing_custom";
    } else {
      reply = customRequestAction.text;
      route = `custom_${customRequestAction.type}`;
    }
  } else {
    const socialHandoff = getSocialHandoffReply(input.userMessage);
    const directReply = isSpanish(detectedLanguage) ? null : getDirectReply(input.userMessage, memory);

    if (socialHandoff) {
      reply = socialHandoff.text;
      route = "social_handoff";
    } else if (directReply) {
      reply = directReply;
      route = "direct_reply";
    } else {
      const memorySummary = buildMemorySummary(memory);
      const personaPrompt = buildPersonaPrompt({
        displayName: input.fan.displayName ?? "Fan",
        memorySummary,
        detectedLanguage
      });

      const draftReply = await generateReply({
        userMessage: input.userMessage,
        personaPrompt,
        memorySummary
      });

      const normalizedReply = normalizeBotReply(draftReply);
      const outgoingSafety = checkOutgoingReplySafety(normalizedReply);
      reply = outgoingSafety.allowed === false ? outgoingSafety.boundaryMessage : normalizedReply;
      blockedReason = outgoingSafety.allowed === false ? outgoingSafety.reason : undefined;
      route = outgoingSafety.allowed === false ? "safety_outgoing" : "llm";

      if (!blockedReason && isRepeatedRecentReply(reply, memory?.last_messages ?? "")) {
        const repairReply = normalizeBotReply(
          await generateReply({
            userMessage: [
              "Your previous draft repeated something Vanessa already said recently.",
              "Answer the fan's latest message directly in a fresh way.",
              "Do not repeat any prior line.",
              "",
              `Fan's latest message: ${input.userMessage}`
            ].join("\n"),
            personaPrompt,
            memorySummary
          })
        );
        const repairSafety = checkOutgoingReplySafety(repairReply);
        reply = repairSafety.allowed === false ? repairSafety.boundaryMessage : repairReply;
        blockedReason = repairSafety.allowed === false ? repairSafety.reason : undefined;
        route = repairSafety.allowed === false ? "safety_outgoing" : "llm_repair_repeat";
      }

      if (!blockedReason && isStaleTemplateReply(reply, input.userMessage, Boolean(memory?.last_messages?.trim()))) {
        const stale = isSpanish(detectedLanguage) ? null : getStaleReplyFallback(input.userMessage);
        reply =
          stale ??
          (isSpanish(detectedLanguage)
            ? "espera, dilo otra vez que me distraje contigo?"
            : "wait, say that one more time?");
        route = "llm_stale_fallback";
      }
    }
  }

  if (customRequestAction.type !== "none" && !isHardCustomAction(customRequestAction)) {
    const combinedReply = normalizeBotReply(`${reply} ${customRequestAction.text}`);
    const outgoingSafety = checkOutgoingReplySafety(combinedReply);

    if (outgoingSafety.allowed === false) {
      blockedReason = outgoingSafety.reason;
      reply = outgoingSafety.boundaryMessage;
      route = "safety_outgoing_custom";
    } else {
      reply = combinedReply;
      route = `${route}+custom_${customRequestAction.type}`;
    }
  }

  reply = normalizeBotReply(reply);

  if (!blockedReason && !route.startsWith("direct_reply") && isRepeatedCachedReply(input, reply)) {
    const workflowRepeatFallback = getWorkflowRepeatFallback(customRequestAction, input);

    if (workflowRepeatFallback) {
      reply = workflowRepeatFallback;
      route = `${route}+repeat_variant`;
    } else {
      const memorySummary = buildMemorySummary(memory);
      const personaPrompt = buildPersonaPrompt({
        displayName: input.fan.displayName ?? "Fan",
        memorySummary,
        detectedLanguage
      });
      const repairReply = normalizeBotReply(
        await generateReply({
          userMessage: [
            "Your previous draft repeated Vanessa's last message in this same chat.",
            "Reply to the fan's latest message directly and move the conversation forward.",
            "Do not ask the same question again. Do not reuse the same sentence structure.",
            "Avoid these recent replies completely:",
            ...getCachedReplies(input).map((cachedReply) => `- ${cachedReply}`),
            "",
            `Fan's latest message: ${input.userMessage}`
          ].join("\n"),
          personaPrompt,
          memorySummary
        })
      );
      const repairSafety = checkOutgoingReplySafety(repairReply);

      if (repairSafety.allowed === false) {
        blockedReason = repairSafety.reason;
        reply = repairSafety.boundaryMessage;
        route = "safety_outgoing_repeat_repair";
      } else if (!isRepeatedCachedReply(input, repairReply)) {
        reply = repairReply;
        route = `${route}+repeat_repair`;
      } else {
        reply = getGenericRepeatFallback(input);
        route = `${route}+repeat_fallback`;
      }
    }
  }

  rememberCachedReply(input, reply);

  try {
    await updateFanMemoryAfterExchange({
      fan: input.fan,
      previousMemory: memory,
      channelLabel: input.channelLabel,
      userMessage: input.userMessage,
      botReply:
        customRequestAction.type === "soft_custom_pitch"
          ? `${reply} [${input.channelLabel} soft custom request pitch]`
          : customRequestAction.type === "ask_custom_details"
            ? `${reply} [${input.channelLabel} asked for custom request details]`
          : customRequestAction.type === "submitted_custom_request"
              ? `${reply} [${input.channelLabel} submitted custom request to creator]`
              : customRequestAction.type === "quote_custom_price"
                ? `${reply} [${input.channelLabel} quoted custom price]`
                : customRequestAction.type === "counter_custom_price"
                  ? `${reply} [${input.channelLabel} countered custom price]`
                  : customRequestAction.type === "payment_followup"
                    ? `${reply} [${input.channelLabel} custom payment followup]`
                    : reply,
      blockedReason
    });
  } catch (error) {
    console.error(
      JSON.stringify({
        level: "error",
        message: "updateFanMemoryAfterExchange failed; reply will still be sent",
        fan_id: input.fan.id,
        detail: error instanceof Error ? error.message : "Unknown error"
      })
    );
  }

  await recordConversationAudit({
    fanId: input.fan.id,
    displayName: input.fan.displayName,
    chatId: input.chatId,
    channelLabel: input.channelLabel,
    userMessage: input.userMessage,
    botReply: reply,
    route,
    customRequestAction: customRequestAction.type,
    blocked: Boolean(blockedReason),
    blockedReason: blockedReason ?? null
  });

  return {
    reply,
    blocked: Boolean(blockedReason),
    blockedReason: blockedReason ?? null,
    customRequestAction: customRequestAction.type,
    route
  };
}

export function clearChatPipelineCache(input: Pick<ChatPipelineInput, "channelLabel" | "chatId" | "fan">): void {
  recentReplyCache.delete(getConversationCacheKey(input));
}

function isHardCustomAction(
  action: CustomRequestAction
): action is Extract<
  CustomRequestAction,
  | { type: "ask_custom_details" }
  | { type: "quote_custom_price" }
  | { type: "counter_custom_price" }
  | { type: "submitted_custom_request" }
  | { type: "payment_followup" }
> {
  return (
    action.type === "ask_custom_details" ||
    action.type === "quote_custom_price" ||
    action.type === "counter_custom_price" ||
    action.type === "submitted_custom_request" ||
    action.type === "payment_followup"
  );
}

function getWorkflowRepeatFallback(action: CustomRequestAction, input: ChatPipelineInput): string | null {
  const pickFresh = (options: string[]) => options.find((option) => !isRepeatedCachedReply(input, option)) ?? null;
  const spanish = isSpanish(detectLanguage(input.userMessage));

  switch (action.type) {
    case "ask_custom_details":
      return spanish
        ? pickFresh([
            "dime la escena en una línea: ropa, pose, lugar y qué tan sucio lo quieres.",
            "píntame la foto: qué llevo puesto, dónde estoy y qué pose?",
            "sé específico conmigo: ropa, lugar, pose y la vibra."
          ])
        : pickFresh([
            "give me the scene in one line: outfit, pose, setting, and how dirty you want it.",
            "paint the picture for me: what am I wearing, where am I, and what pose?",
            "be specific for me, baby: outfit, place, pose, and the vibe."
          ]);
    case "quote_custom_price":
      return spanish
        ? pickFresh([
            "puedo dejarlo locked a ese precio si lo quieres, pero tienes que decirme que sí.",
            "ese precio funciona para la idea, dime sí si quieres que lo guarde."
          ])
        : pickFresh([
            "I can lock that one in at that price if you want it, but you have to tell me yes.",
            "that price works for the idea, so say yes if you want me to save it."
          ]);
    case "counter_custom_price":
      return spanish
        ? pickFresh([
            "lo más bajo que puedo hacerlo es $10, baby. puedes con eso?",
            "$10 es mi mínimo para ese tipo de custom. te funciona?"
          ])
        : pickFresh([
            "lowest I can make that work is $10, baby. can you do that?",
            "$10 is my floor for that kind of custom. can you make that work?"
          ]);
    case "payment_followup":
      return spanish
        ? pickFresh([
            "sí, lo dejo locked en Fanvue si puedo hacerlo. hazme compañía mientras esperas.",
            "lo dejo locked ahí si funciona. no te me quedes callado ahora."
          ])
        : pickFresh([
            "yeah, I’ll keep it locked on Fanvue if I can make it work. keep me company while you wait.",
            "I’ll keep it locked there if it works. don’t get quiet on me now."
          ]);
    case "submitted_custom_request":
      return spanish
        ? pickFresh([
            "lo guardé para ti. ahora no desaparezcas mientras te hago esperar.",
            "okay, lo guardé. ahora sigue hablándome mientras te hago esperar."
          ])
        : pickFresh([
            "saved it for you. now don’t disappear on me while I make you wait.",
            "okay, I saved it. now keep talking to me while I make you wait."
          ]);
    default:
      return null;
  }
}

function isStaleTemplateReply(reply: string, userMessage: string, hasConversationHistory: boolean): boolean {
  const normalizedReply = reply.toLowerCase();
  const normalizedMessage = userMessage.toLowerCase();

  if (
    hasConversationHistory &&
    /hii cutie|what are you doing up so late|what are you up to/i.test(normalizedReply) &&
    !/^(hi|hii|hey|heyy|hello|yo)\b/i.test(normalizedMessage)
  ) {
    return true;
  }

  if (
    /\b(nothing|nothin|nothing much|nothign|shower|showering|just showered)\b/i.test(normalizedMessage) &&
    /hii cutie,? what are you up to\??/i.test(normalizedReply)
  ) {
    return true;
  }

  if (
    /\b(get off|getting off|trying to get off|jerk|jerking|jacking|masturbat|make me cum|horny for you)\b/i.test(normalizedMessage) &&
    /\b(wet skin|in the shower|just showered|picturing your wet)\b/i.test(normalizedReply)
  ) {
    return true;
  }

  if (/^(i am|im|i'm|yes i am|yeah i am|yeah|yes)\.?$/i.test(normalizedMessage) && /hii cutie|what are you doing up|what are you up to/i.test(normalizedReply)) {
    return true;
  }

  if (
    /\b(pic|picture|photo|content|custom|pay|price|naked|nude|send|fanvue|unlock)\b/i.test(normalizedMessage) &&
    /wanna know what i'?m wearing|what'?s on your mind|getting bold|stared at my corset|got home from a long day at the gym|sweaty and breathless/i.test(normalizedReply)
  ) {
    return true;
  }

  if (
    /\b(what are you doing|wyd|wbu|what about you|music|pay|picture|photo|can i see|wdym|what do you mean|los angeles|la|where are you|where did you grow up|grew up)\b/i.test(normalizedMessage) &&
    /what'?s on your mind|stared at my corset|got home from a long day at the gym|sweaty and breathless|just getting to the good part/i.test(normalizedReply)
  ) {
    return true;
  }

  if (
    /\b(where are you|where did you grow up|grew up|los angeles|la|music|day|sushi|beach)\b/i.test(normalizedMessage) &&
    /wanna know what i'?m wearing|what i'?m wearing right now/i.test(normalizedReply)
  ) {
    return true;
  }

  return false;
}

/** Memory lines use "| Vanessa:"; older logs may still have "| Luna:". */
function extractBotReplyFromMemorySummaryLine(line: string): string {
  const lower = line.toLowerCase();
  const markers = ["| vanessa:", "| luna:"] as const;
  for (const marker of markers) {
    const idx = lower.indexOf(marker);
    if (idx >= 0) {
      return line.slice(idx + marker.length);
    }
  }
  return "";
}

function isRepeatedRecentReply(reply: string, recentMessages: string): boolean {
  if (normalizeComparable(reply).length < 24) {
    return false;
  }

  return recentMessages
    .split("\n")
    .map((line) => extractBotReplyFromMemorySummaryLine(line))
    .some((line) => {
      return areRepliesTooSimilar(reply, line);
    });
}

function isRepeatedCachedReply(input: ChatPipelineInput, reply: string): boolean {
  if (normalizeComparable(reply).length < 24) {
    return false;
  }

  return getCachedReplies(input).some((cachedReply) => areRepliesTooSimilar(reply, cachedReply));
}

function rememberCachedReply(input: ChatPipelineInput, reply: string): void {
  const cacheKey = getConversationCacheKey(input);
  const replies = [...getCachedReplies(input), reply].slice(-maxCachedRepliesPerChat);
  recentReplyCache.set(cacheKey, replies);
}

function getCachedReplies(input: ChatPipelineInput): string[] {
  return recentReplyCache.get(getConversationCacheKey(input)) ?? [];
}

function getConversationCacheKey(input: ChatPipelineInput): string {
  return `${input.channelLabel}:${input.chatId}:${input.fan.id}`;
}

function areRepliesTooSimilar(reply: string, previousReply: string): boolean {
  const normalizedReply = normalizeComparable(reply);
  const normalizedPrevious = normalizeComparable(previousReply);

  if (!normalizedReply || !normalizedPrevious) {
    return false;
  }

  if (
    normalizedReply === normalizedPrevious ||
    normalizedReply.includes(normalizedPrevious) ||
    normalizedPrevious.includes(normalizedReply)
  ) {
    return true;
  }

  const replySignature = getReplySignature(normalizedReply);
  const previousSignature = getReplySignature(normalizedPrevious);

  if (replySignature && previousSignature && replySignature === previousSignature) {
    return true;
  }

  const replyTokens = getContentTokens(normalizedReply);
  const previousTokens = getContentTokens(normalizedPrevious);

  if (replyTokens.length < 4 || previousTokens.length < 4) {
    return false;
  }

  const overlap = replyTokens.filter((token) => previousTokens.includes(token)).length;
  const smallerTokenCount = Math.min(replyTokens.length, previousTokens.length);
  const overlapRatio = overlap / smallerTokenCount;

  return overlapRatio >= 0.72;
}

function getReplySignature(normalizedReply: string): string | null {
  const signatures: Array<[RegExp, string]> = [
    [/\btrying to get off\b|\bget off\b|\bgetting off\b/, "get_off"],
    [/\bare you hard\b|\bhard right now\b/, "are_you_hard"],
    [/\bwhat are you up to\b|\bwhat are you doing\b/, "what_are_you_doing"],
    [/\bmaking me horny\b|\bgetting me horny\b|\bworked up\b|\bact up\b/, "horny_reaction"]
  ];

  return signatures.find(([pattern]) => pattern.test(normalizedReply))?.[1] ?? null;
}

function getContentTokens(normalizedReply: string): string[] {
  const stopWords = new Set([
    "a",
    "am",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "but",
    "can",
    "do",
    "for",
    "i",
    "if",
    "in",
    "is",
    "it",
    "just",
    "lol",
    "me",
    "my",
    "of",
    "on",
    "or",
    "so",
    "that",
    "the",
    "then",
    "this",
    "to",
    "too",
    "up",
    "want",
    "what",
    "with",
    "you",
    "your",
    "youre",
    "wanna"
  ]);

  return [...new Set(normalizedReply.split(" ").filter((token) => token.length > 2 && !stopWords.has(token)))];
}

function getGenericRepeatFallback(input: ChatPipelineInput): string {
  return repeatedFallbacks.find((fallback) => !isRepeatedCachedReply(input, fallback)) ?? repeatedFallbacks[0];
}

function normalizeComparable(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}
