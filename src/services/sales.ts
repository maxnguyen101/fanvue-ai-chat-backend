import {
  hasRecentSalesOffer,
  listActiveContentItems,
  type ContentItem
} from "./contentCatalog";
import type { FanMemory } from "./memory";

export type SalesAction =
  | { type: "none" }
  | { type: "soft_offer"; text: string; contentItem: ContentItem }
  | { type: "paid_offer"; text: string; contentItem: ContentItem };

interface SalesActionInput {
  userMessage: string;
  memory: FanMemory | null;
  fanvueUserId: string;
}

const recentOfferHours = 12;

export async function planSalesAction(input: SalesActionInput): Promise<SalesAction> {
  if (process.env.PAID_CATALOG_ENABLED !== "true") {
    return { type: "none" };
  }

  const contentItem = await pickContentItem();

  if (!contentItem) {
    return { type: "none" };
  }

  const normalizedMessage = input.userMessage.toLowerCase();
  const previousSummary = input.memory?.last_messages.toLowerCase() ?? "";
  const buyingIntent = hasBuyingIntent(normalizedMessage);
  const acceptsPreviousOffer = hasAffirmativeIntent(normalizedMessage) && previousSummary.includes("soft content offer");

  if (buyingIntent || acceptsPreviousOffer) {
    return {
      type: "paid_offer",
      text: contentItem.teaser_text,
      contentItem
    };
  }

  if (await hasRecentSalesOffer(input.fanvueUserId, recentOfferHours)) {
    return { type: "none" };
  }

  if (countRememberedExchanges(input.memory) >= 2 && hasWarmConversationCue(normalizedMessage)) {
    return {
      type: "soft_offer",
      text: buildSoftOfferText(contentItem),
      contentItem
    };
  }

  return { type: "none" };
}

function hasBuyingIntent(message: string): boolean {
  const contentNoun = /\b(pic|pics|photo|photos|picture|pictures|set|album|exclusive|locked|private|bonus|content)\b/i;
  const commerceVerb = /\b(send|show|see|buy|purchase|tip|unlock|price|how much)\b/i;
  return contentNoun.test(message) && commerceVerb.test(message);
}

function hasAffirmativeIntent(message: string): boolean {
  return /\b(yes|yeah|yep|sure|send it|show me|ok|okay|please|pls|i want|let me see)\b/i.test(message);
}

function hasWarmConversationCue(message: string): boolean {
  if (message.length < 3) {
    return false;
  }

  return !/\b(no|stop|don't|dont|later|not now)\b/i.test(message);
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

function buildSoftOfferText(contentItem: ContentItem): string {
  const tagHint = contentItem.tags[0] ? ` ${contentItem.tags[0]}` : "";
  return `wait I do have a cute${tagHint} locked set I think you'd like lol. want me to send it?`;
}

async function pickContentItem(): Promise<ContentItem | null> {
  const items = await listActiveContentItems();

  if (items.length === 0) {
    return null;
  }

  return items[0] ?? null;
}
