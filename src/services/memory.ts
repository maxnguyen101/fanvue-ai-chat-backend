import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { SafetyBlockReason } from "./safety";

export type SpendLevel = "unknown" | "low" | "medium" | "high";

export interface FanIdentity {
  id: string;
  displayName?: string;
}

export interface FanMemory {
  fanvue_user_id: string;
  display_name: string | null;
  last_messages: string;
  known_preferences: string;
  tone_preference: string;
  spend_level: SpendLevel;
  last_interaction_at: string | null;
  notes: string;
  created_at: string;
  updated_at: string;
  /** e.g. fanvue, telegram, telegram-user, whatsapp, local */
  last_channel: string | null;
  /** Completed exchanges (incremented each turn) */
  message_count: number;
}

interface UpdateMemoryInput {
  fan: FanIdentity;
  previousMemory: FanMemory | null;
  userMessage: string;
  botReply: string;
  blockedReason?: SafetyBlockReason;
  /** When set, stored on the row for persona / analytics */
  channelLabel?: string;
}

let supabaseClient: SupabaseClient | null = null;
const inMemoryStore = new Map<string, FanMemory>();

export async function getFanMemory(fan: FanIdentity): Promise<FanMemory | null> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    return inMemoryStore.get(fan.id) ?? createEmptyMemory(fan);
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_get_memory", {
      p_backend_secret: getBackendRpcSecret(),
      p_fanvue_user_id: fan.id
    });

    if (error) {
      throw new Error(`Failed to fetch fan memory through RPC: ${error.message}`);
    }

    const memory = firstRow<FanMemory>(data);
    return memory ? normalizeMemoryRow(memory) : createEmptyMemory(fan);
  }

  const { data, error } = await supabase
    .from("fan_memory")
    .select("*")
    .eq("fanvue_user_id", fan.id)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch fan memory: ${error.message}`);
  }

  return data ? normalizeMemoryRow(data as FanMemory) : createEmptyMemory(fan);
}

export async function updateFanMemoryAfterExchange(input: UpdateMemoryInput): Promise<FanMemory> {
  const now = new Date().toISOString();
  const base = input.previousMemory ?? createEmptyMemory(input.fan);
  const extractedFacts = input.blockedReason ? [] : extractImportantFacts(input.userMessage, input.botReply);
  const channel = input.channelLabel?.trim() || base.last_channel;
  const updatedMemory: FanMemory = {
    ...base,
    fanvue_user_id: input.fan.id,
    display_name: input.fan.displayName ?? base.display_name,
    last_channel: channel ?? null,
    message_count: (base.message_count ?? 0) + 1,
    last_messages: buildRollingSummary({
      existingSummary: base.last_messages,
      displayName: input.fan.displayName ?? base.display_name ?? "Fan",
      userMessage: input.userMessage,
      botReply: input.botReply,
      blockedReason: input.blockedReason
    }),
    known_preferences: input.blockedReason
      ? base.known_preferences
      : updateKnownPreferences(base.known_preferences, input.userMessage, extractedFacts),
    tone_preference: input.blockedReason
      ? base.tone_preference
      : updateTonePreference(base.tone_preference, input.userMessage),
    last_interaction_at: now,
    notes: input.blockedReason ? base.notes : updateImportantNotes(base.notes, extractedFacts, now),
    created_at: base.created_at || now,
    updated_at: now
  };

  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemoryStore.set(input.fan.id, updatedMemory);
    return updatedMemory;
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_upsert_memory", {
      p_backend_secret: getBackendRpcSecret(),
      p_memory: updatedMemory
    });

    if (error) {
      throw new Error(`Failed to update fan memory through RPC: ${error.message}`);
    }

    const memory = firstRow<FanMemory>(data);

    if (!memory) {
      throw new Error("Fan memory RPC did not return an updated row");
    }

    return normalizeMemoryRow(memory);
  }

  const { data, error } = await supabase
    .from("fan_memory")
    .upsert(updatedMemory, { onConflict: "fanvue_user_id" })
    .select("*")
    .single();

  if (error) {
    throw new Error(`Failed to update fan memory: ${error.message}`);
  }

  return normalizeMemoryRow(data as FanMemory);
}

export async function recordFanMonetizationEvent(input: {
  fan: FanIdentity;
  amountCents: number;
  kind: "purchase" | "tip";
}): Promise<FanMemory> {
  const existing = await getFanMemory(input.fan);
  const now = new Date().toISOString();
  const base = existing ?? createEmptyMemory(input.fan);
  const updatedMemory: FanMemory = {
    ...base,
    fanvue_user_id: input.fan.id,
    display_name: input.fan.displayName ?? base.display_name,
    last_channel: base.last_channel,
    message_count: base.message_count ?? 0,
    spend_level: getSpendLevel(input.amountCents, base.spend_level),
    notes: truncate(
      [
        base.notes,
        `${now}: Fan ${input.kind === "purchase" ? "purchased paid content" : "sent a tip"} for ${input.amountCents} cents.`
      ]
        .filter(Boolean)
        .join("\n"),
      1200
    ),
    last_interaction_at: now,
    created_at: base.created_at || now,
    updated_at: now
  };

  return saveFanMemory(updatedMemory);
}

export async function clearFanMemory(fanvueUserId: string): Promise<void> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemoryStore.delete(fanvueUserId);
    return;
  }

  if (usesBackendRpcSecret()) {
    const { error } = await supabase.rpc("fanvue_delete_memory", {
      p_backend_secret: getBackendRpcSecret(),
      p_fanvue_user_id: fanvueUserId
    });

    if (error) {
      console.warn(
        JSON.stringify({
          level: "warn",
          message: "Failed to clear fan memory through RPC",
          detail: error.message
        })
      );
    }
    return;
  }

  const { error } = await supabase.from("fan_memory").delete().eq("fanvue_user_id", fanvueUserId);

  if (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Failed to clear fan memory",
        detail: error.message
      })
    );
  }
}

async function saveFanMemory(memory: FanMemory): Promise<FanMemory> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemoryStore.set(memory.fanvue_user_id, memory);
    return memory;
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_upsert_memory", {
      p_backend_secret: getBackendRpcSecret(),
      p_memory: memory
    });

    if (error) {
      throw new Error(`Failed to update fan memory through RPC: ${error.message}`);
    }

    const updated = firstRow<FanMemory>(data);

    if (!updated) {
      throw new Error("Fan memory RPC did not return an updated row");
    }

    return normalizeMemoryRow(updated);
  }

  const { data, error } = await supabase
    .from("fan_memory")
    .upsert(memory, { onConflict: "fanvue_user_id" })
    .select("*")
    .single();

  if (error) {
    throw new Error(`Failed to update fan memory: ${error.message}`);
  }

  return normalizeMemoryRow(data as FanMemory);
}

function getSupabaseClient(): SupabaseClient | null {
  const url = process.env.SUPABASE_URL;
  const key =
    getServerSupabaseKey() ||
    process.env.SUPABASE_PUBLISHABLE_KEY ||
    process.env.SUPABASE_ANON_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY;

  if (!url || !key) {
    return null;
  }

  if (!supabaseClient) {
    supabaseClient = createClient(url, key, {
      auth: {
        persistSession: false,
        autoRefreshToken: false
      }
    });
  }

  return supabaseClient;
}

function getServerSupabaseKey(): string | undefined {
  return process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY;
}

function getBackendRpcSecret(): string {
  const secret = process.env.SUPABASE_BACKEND_RPC_SECRET;

  if (!secret) {
    throw new Error("SUPABASE_BACKEND_RPC_SECRET is required when using a publishable Supabase key");
  }

  return secret;
}

function usesBackendRpcSecret(): boolean {
  return !getServerSupabaseKey() && Boolean(process.env.SUPABASE_BACKEND_RPC_SECRET);
}

function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) {
    return (data[0] as T | undefined) ?? null;
  }

  return (data as T | null) ?? null;
}

export function createEmptyMemory(fan: FanIdentity): FanMemory {
  const now = new Date().toISOString();

  return {
    fanvue_user_id: fan.id,
    display_name: fan.displayName ?? null,
    last_messages: "",
    known_preferences: "",
    tone_preference: "casual",
    spend_level: "unknown",
    last_interaction_at: null,
    notes: "",
    created_at: now,
    updated_at: now,
    last_channel: null,
    message_count: 0
  };
}

function normalizeMemoryRow(memory: FanMemory): FanMemory {
  return {
    fanvue_user_id: memory.fanvue_user_id,
    display_name: memory.display_name,
    last_messages: memory.last_messages ?? "",
    known_preferences: memory.known_preferences ?? "",
    tone_preference: memory.tone_preference ?? "casual",
    spend_level: memory.spend_level ?? "unknown",
    last_interaction_at: memory.last_interaction_at,
    notes: memory.notes ?? "",
    created_at: memory.created_at,
    updated_at: memory.updated_at,
    last_channel: memory.last_channel ?? null,
    message_count: typeof memory.message_count === "number" ? memory.message_count : Number(memory.message_count ?? 0) || 0
  };
}

function buildRollingSummary(input: {
  existingSummary: string;
  displayName: string;
  userMessage: string;
  botReply: string;
  blockedReason?: SafetyBlockReason;
}): string {
  const exchange = input.blockedReason
    ? `${new Date().toISOString()}: ${input.displayName} sent a message blocked by safety; Vanessa sent a boundary.`
    : `${new Date().toISOString()}: ${input.displayName}: "${truncate(input.userMessage, 180)}" | Vanessa: "${truncate(input.botReply, 180)}"`;

  const lines = [input.existingSummary, exchange]
    .filter(Boolean)
    .join("\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-12);

  return truncate(lines.join("\n"), 2200);
}

interface ImportantFact {
  key: string;
  text: string;
  preference?: true;
}

function updateKnownPreferences(existing: string, userMessage: string, facts: ImportantFact[]): string {
  const preferenceMatch = userMessage.match(/\b(?:i like|i love|i'm into|im into|my favorite is|my fave is)\s+(.{2,80})/i);
  const preferenceFacts = facts.filter((fact) => fact.preference).map((fact) => fact.text);

  if (preferenceMatch?.[1]) {
    const preference = cleanupPreference(preferenceMatch[1]);

    if (preference) {
      preferenceFacts.push(`Fan mentioned liking ${preference}.`);
    }
  }

  let updated = existing;

  for (const preference of preferenceFacts) {
    if (preference && !updated.toLowerCase().includes(preference.toLowerCase())) {
      updated = [updated, preference].filter(Boolean).join(" ");
    }
  }

  return truncate(updated, 1200);
}

function updateTonePreference(existing: string, userMessage: string): string {
  const normalized = userMessage.toLowerCase();

  if (normalized.includes("be sweet") || normalized.includes("be gentle")) {
    return "sweet";
  }

  if (normalized.includes("tease me") || normalized.includes("be playful")) {
    return "playful";
  }

  if (normalized.includes("be funny") || normalized.includes("make me laugh")) {
    return "funny";
  }

  return existing || "casual";
}

function getSpendLevel(amountCents: number, existing: SpendLevel): SpendLevel {
  const newLevel: SpendLevel = amountCents >= 2000 ? "high" : amountCents >= 800 ? "medium" : "low";
  const rank: Record<SpendLevel, number> = {
    unknown: 0,
    low: 1,
    medium: 2,
    high: 3
  };

  return rank[newLevel] > rank[existing] ? newLevel : existing;
}

function extractImportantFacts(userMessage: string, botReply: string): ImportantFact[] {
  const facts: ImportantFact[] = [];
  const message = userMessage.trim();
  const lower = message.toLowerCase();

  addNicknameFacts(facts, message);
  addSourceFacts(facts, lower);
  addLanguagePreferenceFacts(facts, message, lower);
  addOutfitAndVibeFacts(facts, lower);
  addCustomRequestFacts(facts, message, botReply);
  addBuyerIntentFacts(facts, lower);

  return dedupeFacts(facts);
}

function addNicknameFacts(facts: ImportantFact[], message: string): void {
  const nicknamePatterns = [
    /\b(?:my name is|i'm|im|i am)\s+([a-z][a-z0-9_-]{1,24})\b/i,
    /\b(?:call me|you can call me)\s+([a-z][a-z0-9_-]{1,24})\b/i
  ];

  for (const pattern of nicknamePatterns) {
    const match = message.match(pattern);
    const rawName = match?.[1];

    if (rawName && !isGenericName(rawName)) {
      const name = cleanupPreference(rawName);
      facts.push({
        key: `nickname:${name.toLowerCase()}`,
        text: `Fan says to call him ${name}.`
      });
      return;
    }
  }
}

function addLanguagePreferenceFacts(facts: ImportantFact[], message: string, lower: string): void {
  if (/[áéíóúñü¿¡]/.test(message) || /\b(hola|buenos|gracias|amor|qué|que tal|cómo estas|como estas)\b/i.test(lower)) {
    facts.push({
      key: "language:spanish",
      text: "Fan often writes in Spanish.",
      preference: true
    });
  }
}

function addSourceFacts(facts: ImportantFact[], lower: string): void {
  const sourceMap: Array<[RegExp, string]> = [
    [/\b(insta|instagram|ig)\b/i, "Instagram"],
    [/\bfanvue\b/i, "Fanvue"],
    [/\btiktok\b/i, "TikTok"],
    [/\btwitter|x\.com\b/i, "Twitter/X"],
    [/\blinktree|link in bio\b/i, "Linktree"],
    [/\btelegram\b/i, "Telegram"]
  ];

  for (const [pattern, source] of sourceMap) {
    if (pattern.test(lower)) {
      facts.push({
        key: `source:${source.toLowerCase()}`,
        text: `Fan came from ${source}.`
      });
    }
  }
}

function addOutfitAndVibeFacts(facts: ImportantFact[], lower: string): void {
  const preferenceMap: Array<[RegExp, string]> = [
    [/\bcorset\b/i, "Fan likes Vanessa's corset photos."],
    [/\bdenim shorts?\b|\bshorts?\b/i, "Fan likes Vanessa's denim shorts photos."],
    [/\bcleavage\b/i, "Fan likes cleavage-focused teasing."],
    [/\bass\b|\bbooty\b/i, "Fan likes ass/shorts teasing."],
    [/\blegs?\b/i, "Fan likes leg-focused teasing."],
    [/\blingerie\b/i, "Fan likes lingerie vibes."],
    [/\bmirror pics?\b|\bselfies?\b/i, "Fan likes mirror selfie vibes."],
    [/\bcute\b|\bsweet\b/i, "Fan responds to cute/sweet energy."],
    [/\bbratty\b|\btease\b|\bteasing\b/i, "Fan responds to bratty teasing."],
    [/\bspicy\b|\bnaughty\b|\bdirty\b/i, "Fan wants spicier teasing."]
  ];

  for (const [pattern, text] of preferenceMap) {
    if (pattern.test(lower)) {
      facts.push({
        key: `preference:${text.toLowerCase()}`,
        text,
        preference: true
      });
    }
  }
}

function addCustomRequestFacts(facts: ImportantFact[], userMessage: string, botReply: string): void {
  const combined = `${userMessage} ${botReply}`.toLowerCase();

  if (combined.includes("[submitted custom request to creator]") || combined.includes("[telegram user submitted custom request to creator]")) {
    facts.push({
      key: `custom:${Date.now()}`,
      text: `Fan submitted custom request details: "${truncate(userMessage.trim(), 180)}".`
    });
    return;
  }

  if (/\b(custom|special|specific|just for me|make me|something for me)\b/i.test(userMessage)) {
    facts.push({
      key: "custom-interest",
      text: "Fan showed interest in custom content."
    });
  }
}

function addBuyerIntentFacts(facts: ImportantFact[], lower: string): void {
  if (/\b(price|how much|pay|tip|buy|unlock|ppv|fanvue)\b/i.test(lower)) {
    facts.push({
      key: "buyer-intent",
      text: "Fan has shown buyer/content-unlock intent."
    });
  }

  if (/\b(spoil|spoiling|gift|gifts|nails|outfit|coffee|rent|date night|date-night)\b/i.test(lower)) {
    facts.push({
      key: "gfe-spoil-intent",
      text: "Fan is receptive to online-girlfriend style spoiling/gift prompts."
    });
  }

  if (/\b(good morning|goodnight|good night|miss me|missed you|miss you|boyfriend|girlfriend|be mine|my girl|my baby|babe|baby)\b/i.test(lower)) {
    facts.push({
      key: "gfe-attachment",
      text: "Fan responds to online-girlfriend style affection and check-ins."
    });
  }

  if (/\b(jealous|other guys|only me|exclusive|mine|talking to anyone else)\b/i.test(lower)) {
    facts.push({
      key: "gfe-boundary-risk",
      text: "Fan may get jealous or possessive; keep warm boundaries and avoid exclusivity promises."
    });
  }
}

function updateImportantNotes(existing: string, facts: ImportantFact[], now: string): string {
  if (facts.length === 0) {
    return existing;
  }

  const existingLower = existing.toLowerCase();
  const newLines = facts
    .filter((fact) => !existingLower.includes(fact.text.toLowerCase()))
    .map((fact) => `${now}: ${fact.text}`);

  if (newLines.length === 0) {
    return existing;
  }

  return truncate([existing, ...newLines].filter(Boolean).join("\n"), 3200);
}

function dedupeFacts(facts: ImportantFact[]): ImportantFact[] {
  const seen = new Set<string>();
  const deduped: ImportantFact[] = [];

  for (const fact of facts) {
    if (seen.has(fact.key)) {
      continue;
    }

    seen.add(fact.key);
    deduped.push(fact);
  }

  return deduped;
}

function isGenericName(value: string): boolean {
  return /^(real|from|into|here|good|fine|horny|wet|hard|cute|hot|back|the|that|this|luna|vanessa)$/i.test(value);
}

function cleanupPreference(value: string): string {
  return value.replace(/[^\w\s,.'-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function truncate(value: string, maxLength: number): string {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength - 3).trim()}...`;
}
