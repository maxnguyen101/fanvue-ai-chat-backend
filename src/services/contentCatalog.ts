import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export type ContentStatus = "active" | "paused";
export type SalesEventStatus = "soft_offer" | "paid_offer" | "purchased" | "tipped";

export interface ContentItem {
  id: string;
  title: string;
  description: string;
  teaser_text: string;
  media_uuids: string[];
  price_cents: number;
  tags: string[];
  status: ContentStatus;
  created_at: string;
  updated_at: string;
}

export interface CreateContentItemInput {
  title: string;
  description?: string;
  teaserText: string;
  mediaUuids: string[];
  priceCents: number;
  tags?: string[];
  status?: ContentStatus;
}

export interface SalesEventInput {
  fanvueUserId: string;
  chatId: string | null;
  contentItemId?: string | null;
  fanvueMessageUuid?: string | null;
  offerText?: string | null;
  priceCents?: number | null;
  status: SalesEventStatus;
  metadata?: Record<string, unknown>;
}

let supabaseClient: SupabaseClient | null = null;
const inMemoryContent = new Map<string, ContentItem>();
const inMemorySalesEvents: Array<SalesEventInput & { created_at: string }> = [];

export async function listActiveContentItems(): Promise<ContentItem[]> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    return [...inMemoryContent.values()].filter((item) => item.status === "active");
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_list_active_content", {
      p_backend_secret: getBackendRpcSecret()
    });

    if (error) {
      console.warn(JSON.stringify({ level: "warn", message: "Content catalog RPC unavailable", detail: error.message }));
      return readLocalContentItems();
    }

    return normalizeContentRows(data);
  }

  const { data, error } = await supabase
    .from("fanvue_content_items")
    .select("*")
    .eq("status", "active")
    .order("created_at", { ascending: false });

  if (error) {
    console.warn(JSON.stringify({ level: "warn", message: "Content catalog table unavailable", detail: error.message }));
    return readLocalContentItems();
  }

  return normalizeContentRows(data);
}

export async function createContentItem(input: CreateContentItemInput): Promise<ContentItem> {
  const now = new Date().toISOString();
  const item: ContentItem = {
    id: crypto.randomUUID(),
    title: input.title,
    description: input.description ?? "",
    teaser_text: input.teaserText,
    media_uuids: input.mediaUuids.slice(0, 4),
    price_cents: input.priceCents,
    tags: input.tags ?? [],
    status: input.status ?? "active",
    created_at: now,
    updated_at: now
  };

  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemoryContent.set(item.id, item);
    return item;
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_upsert_content_item", {
      p_backend_secret: getBackendRpcSecret(),
      p_item: item
    });

    if (error) {
      console.warn(JSON.stringify({ level: "warn", message: "Content catalog RPC unavailable; using local catalog file", detail: error.message }));
      await upsertLocalContentItem(item);
      return item;
    }

    const created = firstRow<ContentItem>(data);

    if (!created) {
      throw new Error("Content item RPC did not return a row");
    }

    return normalizeContentItem(created);
  }

  const { data, error } = await supabase.from("fanvue_content_items").insert(item).select("*").single();

  if (error) {
    console.warn(JSON.stringify({ level: "warn", message: "Content catalog table unavailable; using local catalog file", detail: error.message }));
    await upsertLocalContentItem(item);
    return item;
  }

  return normalizeContentItem(data as ContentItem);
}

export async function recordSalesEvent(input: SalesEventInput): Promise<void> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemorySalesEvents.push({ ...input, created_at: new Date().toISOString() });
    return;
  }

  const eventRow = {
    fanvue_user_id: input.fanvueUserId,
    chat_id: input.chatId,
    content_item_id: input.contentItemId ?? null,
    fanvue_message_uuid: input.fanvueMessageUuid ?? null,
    offer_text: input.offerText ?? null,
    price_cents: input.priceCents ?? null,
    status: input.status,
    metadata: input.metadata ?? {}
  };

  if (usesBackendRpcSecret()) {
    const { error } = await supabase.rpc("fanvue_insert_sales_event", {
      p_backend_secret: getBackendRpcSecret(),
      p_event: eventRow
    });

    if (error) {
      console.warn(JSON.stringify({ level: "warn", message: "Failed to record sales event through RPC", detail: error.message }));
      await appendLocalSalesEvent(input);
    }

    return;
  }

  const { error } = await supabase.from("fanvue_sales_events").insert(eventRow);

  if (error) {
    console.warn(JSON.stringify({ level: "warn", message: "Failed to record sales event", detail: error.message }));
    await appendLocalSalesEvent(input);
  }
}

export async function hasRecentSalesOffer(fanvueUserId: string, hours: number): Promise<boolean> {
  const since = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();
  const supabase = getSupabaseClient();

  if (!supabase) {
    return inMemorySalesEvents.some(
      (event) =>
        event.fanvueUserId === fanvueUserId &&
        ["soft_offer", "paid_offer"].includes(event.status) &&
        event.created_at >= since
    );
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_recent_offer_count", {
      p_backend_secret: getBackendRpcSecret(),
      p_fanvue_user_id: fanvueUserId,
      p_since: since
    });

    if (error) {
      console.warn(JSON.stringify({ level: "warn", message: "Recent offer RPC unavailable", detail: error.message }));
      return hasRecentLocalSalesOffer(fanvueUserId, since);
    }

    return Number(data ?? 0) > 0;
  }

  const { count, error } = await supabase
    .from("fanvue_sales_events")
    .select("id", { count: "exact", head: true })
    .eq("fanvue_user_id", fanvueUserId)
    .in("status", ["soft_offer", "paid_offer"])
    .gte("created_at", since);

  if (error) {
    console.warn(JSON.stringify({ level: "warn", message: "Recent offer query unavailable", detail: error.message }));
    return hasRecentLocalSalesOffer(fanvueUserId, since);
  }

  return Number(count ?? 0) > 0;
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

function normalizeContentRows(data: unknown): ContentItem[] {
  if (!Array.isArray(data)) {
    return [];
  }

  return data.map((row) => normalizeContentItem(row as ContentItem));
}

function normalizeContentItem(item: ContentItem): ContentItem {
  return {
    id: item.id,
    title: item.title,
    description: item.description ?? "",
    teaser_text: item.teaser_text,
    media_uuids: Array.isArray(item.media_uuids) ? item.media_uuids : [],
    price_cents: item.price_cents,
    tags: Array.isArray(item.tags) ? item.tags : [],
    status: item.status ?? "active",
    created_at: item.created_at,
    updated_at: item.updated_at
  };
}

async function readLocalContentItems(): Promise<ContentItem[]> {
  try {
    const file = await fs.readFile(getContentCatalogFile(), "utf8");
    const parsed = JSON.parse(file) as { items?: ContentItem[] };
    return (parsed.items ?? []).map(normalizeContentItem).filter((item) => item.status === "active");
  } catch (error) {
    if (isMissingFileError(error)) {
      return [];
    }

    console.warn(JSON.stringify({ level: "warn", message: "Failed to read local content catalog", detail: getErrorMessage(error) }));
    return [];
  }
}

async function upsertLocalContentItem(item: ContentItem): Promise<void> {
  await ensureDataDirectory();
  const items = await readAllLocalContentItems();
  const existingIndex = items.findIndex((existing) => existing.id === item.id);

  if (existingIndex >= 0) {
    items[existingIndex] = item;
  } else {
    items.unshift(item);
  }

  await fs.writeFile(getContentCatalogFile(), `${JSON.stringify({ items }, null, 2)}\n`);
}

async function readAllLocalContentItems(): Promise<ContentItem[]> {
  try {
    const file = await fs.readFile(getContentCatalogFile(), "utf8");
    const parsed = JSON.parse(file) as { items?: ContentItem[] };
    return (parsed.items ?? []).map(normalizeContentItem);
  } catch (error) {
    if (isMissingFileError(error)) {
      return [];
    }

    throw error;
  }
}

async function appendLocalSalesEvent(input: SalesEventInput): Promise<void> {
  await ensureDataDirectory();
  const events = await readLocalSalesEvents();
  events.unshift({ ...input, created_at: new Date().toISOString() });
  await fs.writeFile(getSalesEventsFile(), `${JSON.stringify({ events: events.slice(0, 500) }, null, 2)}\n`);
}

async function hasRecentLocalSalesOffer(fanvueUserId: string, since: string): Promise<boolean> {
  const events = await readLocalSalesEvents();
  return events.some(
    (event) =>
      event.fanvueUserId === fanvueUserId &&
      ["soft_offer", "paid_offer"].includes(event.status) &&
      event.created_at >= since
  );
}

async function readLocalSalesEvents(): Promise<Array<SalesEventInput & { created_at: string }>> {
  try {
    const file = await fs.readFile(getSalesEventsFile(), "utf8");
    const parsed = JSON.parse(file) as { events?: Array<SalesEventInput & { created_at: string }> };
    return parsed.events ?? [];
  } catch (error) {
    if (isMissingFileError(error)) {
      return [];
    }

    console.warn(JSON.stringify({ level: "warn", message: "Failed to read local sales events", detail: getErrorMessage(error) }));
    return [];
  }
}

async function ensureDataDirectory(): Promise<void> {
  await fs.mkdir(getDataDirectory(), { recursive: true });
}

function getDataDirectory(): string {
  return process.env.FANVUE_DATA_DIR || path.join(process.cwd(), "data");
}

function getContentCatalogFile(): string {
  return process.env.CONTENT_CATALOG_FILE || path.join(getDataDirectory(), "contentCatalog.json");
}

function getSalesEventsFile(): string {
  return process.env.SALES_EVENTS_FILE || path.join(getDataDirectory(), "salesEvents.json");
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

function getErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : "Unknown error";
}
