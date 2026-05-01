import crypto from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

const tokenResponseSchema = z
  .object({
    access_token: z.string().min(1),
    refresh_token: z.string().min(1).optional(),
    expires_in: z.number().int().positive().optional(),
    token_type: z.string().min(1).optional(),
    scope: z.string().optional()
  })
  .passthrough();

export interface FanvueStoredToken {
  owner_id: string;
  access_token: string;
  refresh_token_encrypted: string;
  expires_at: string | null;
  scope: string | null;
  token_type: string;
  created_at: string;
  updated_at: string;
}

interface OAuthConfig {
  authorizationUrl: string;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  scopes: string;
  ownerId: string;
}

interface StoreTokensInput {
  ownerId?: string;
  accessToken: string;
  refreshToken?: string;
  expiresIn?: number;
  tokenType?: string;
  scope?: string;
  existingRefreshToken?: string;
}

let supabaseClient: SupabaseClient | null = null;
const inMemoryTokenStore = new Map<string, FanvueStoredToken>();

export function getFanvueOAuthConfig(): OAuthConfig {
  const issuerBaseUrl = process.env.OAUTH_ISSUER_BASE_URL || "https://auth.fanvue.com";
  const authorizationUrl = process.env.OAUTH_AUTHORIZATION_URL || new URL("/oauth2/auth", issuerBaseUrl).toString();
  const tokenUrl = process.env.OAUTH_TOKEN_URL || new URL("/oauth2/token", issuerBaseUrl).toString();
  const clientId = requireEnv("OAUTH_CLIENT_ID");
  const clientSecret = requireEnv("OAUTH_CLIENT_SECRET");
  const redirectUri = requireEnv("OAUTH_REDIRECT_URI");
  const scopes = process.env.OAUTH_SCOPES || "openid offline_access offline read:self read:chat write:chat";
  const ownerId = process.env.FANVUE_OAUTH_OWNER_ID || "primary";

  return {
    authorizationUrl,
    tokenUrl,
    clientId,
    clientSecret,
    redirectUri,
    scopes,
    ownerId
  };
}

export function generatePkcePair(): { codeVerifier: string; codeChallenge: string } {
  const codeVerifier = base64UrlEncode(crypto.randomBytes(32));
  const codeChallenge = base64UrlEncode(crypto.createHash("sha256").update(codeVerifier).digest());
  return { codeVerifier, codeChallenge };
}

export function generateOAuthState(): string {
  return base64UrlEncode(crypto.randomBytes(24));
}

export function buildFanvueAuthorizationUrl(input: {
  state: string;
  codeChallenge: string;
  config?: OAuthConfig;
}): string {
  const config = input.config ?? getFanvueOAuthConfig();
  const authUrl = new URL(config.authorizationUrl);

  authUrl.searchParams.set("client_id", config.clientId);
  authUrl.searchParams.set("redirect_uri", config.redirectUri);
  authUrl.searchParams.set("response_type", "code");
  authUrl.searchParams.set("scope", config.scopes);
  authUrl.searchParams.set("state", input.state);
  authUrl.searchParams.set("code_challenge", input.codeChallenge);
  authUrl.searchParams.set("code_challenge_method", "S256");

  return authUrl.toString();
}

export async function exchangeFanvueAuthorizationCode(input: {
  code: string;
  codeVerifier: string;
  config?: OAuthConfig;
}): Promise<FanvueStoredToken> {
  const config = input.config ?? getFanvueOAuthConfig();
  const tokens = await requestFanvueTokens(config, {
    grant_type: "authorization_code",
    client_id: config.clientId,
    code: input.code,
    redirect_uri: config.redirectUri,
    code_verifier: input.codeVerifier
  });

  return storeFanvueTokens({
    ownerId: config.ownerId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresIn: tokens.expires_in,
    tokenType: tokens.token_type,
    scope: tokens.scope
  });
}

export async function getValidFanvueAccessToken(ownerId = process.env.FANVUE_OAUTH_OWNER_ID || "primary"): Promise<string | null> {
  const staticToken = process.env.FANVUE_ACCESS_TOKEN || process.env.FANVUE_API_KEY;

  if (staticToken) {
    return staticToken;
  }

  const storedToken = await getStoredFanvueToken(ownerId);

  if (!storedToken) {
    return null;
  }

  if (!isExpiringSoon(storedToken.expires_at)) {
    return storedToken.access_token;
  }

  const refreshed = await refreshStoredFanvueAccessToken(ownerId);
  return refreshed.access_token;
}

export async function refreshStoredFanvueAccessToken(ownerId = process.env.FANVUE_OAUTH_OWNER_ID || "primary"): Promise<FanvueStoredToken> {
  const config = getFanvueOAuthConfig();
  const storedToken = await getStoredFanvueToken(ownerId);

  if (!storedToken) {
    throw new Error("No stored Fanvue OAuth token found to refresh");
  }

  const refreshToken = decryptRefreshToken(storedToken.refresh_token_encrypted);
  const tokens = await requestFanvueTokens(config, {
    grant_type: "refresh_token",
    client_id: config.clientId,
    refresh_token: refreshToken
  });

  return storeFanvueTokens({
    ownerId,
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    existingRefreshToken: refreshToken,
    expiresIn: tokens.expires_in,
    tokenType: tokens.token_type,
    scope: tokens.scope ?? storedToken.scope ?? undefined
  });
}

export async function getStoredFanvueToken(ownerId = process.env.FANVUE_OAUTH_OWNER_ID || "primary"): Promise<FanvueStoredToken | null> {
  const supabase = getSupabaseClient();

  if (!supabase) {
    const storedToken = inMemoryTokenStore.get(ownerId);
    return storedToken ? normalizeTokenRow(storedToken) : null;
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_get_oauth_token", {
      p_backend_secret: getBackendRpcSecret(),
      p_owner_id: ownerId
    });

    if (error) {
      throw new Error(`Failed to fetch Fanvue OAuth token through RPC: ${error.message}`);
    }

    const storedToken = firstRow<FanvueStoredToken>(data);
    return hasStoredToken(storedToken) ? normalizeTokenRow(storedToken) : null;
  }

  const { data, error } = await supabase
    .from("fanvue_oauth_tokens")
    .select("*")
    .eq("owner_id", ownerId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to fetch Fanvue OAuth token: ${error.message}`);
  }

  return data ? normalizeTokenRow(data as FanvueStoredToken) : null;
}

async function storeFanvueTokens(input: StoreTokensInput): Promise<FanvueStoredToken> {
  const now = new Date().toISOString();
  const ownerId = input.ownerId || process.env.FANVUE_OAUTH_OWNER_ID || "primary";
  const existingToken = await getStoredFanvueToken(ownerId);
  const refreshToken = input.refreshToken || input.existingRefreshToken;

  if (!refreshToken) {
    throw new Error("Fanvue token response did not include a refresh token and no existing refresh token is available");
  }

  const tokenRecord: FanvueStoredToken = {
    owner_id: ownerId,
    access_token: encryptTokenValue(input.accessToken),
    refresh_token_encrypted: encryptRefreshToken(refreshToken),
    expires_at: input.expiresIn ? new Date(Date.now() + input.expiresIn * 1000).toISOString() : null,
    scope: input.scope ?? existingToken?.scope ?? null,
    token_type: input.tokenType ?? existingToken?.token_type ?? "Bearer",
    created_at: existingToken?.created_at ?? now,
    updated_at: now
  };

  const supabase = getSupabaseClient();

  if (!supabase) {
    inMemoryTokenStore.set(ownerId, tokenRecord);
    return normalizeTokenRow(tokenRecord);
  }

  if (usesBackendRpcSecret()) {
    const { data, error } = await supabase.rpc("fanvue_upsert_oauth_token", {
      p_backend_secret: getBackendRpcSecret(),
      p_token: tokenRecord
    });

    if (error) {
      throw new Error(`Failed to store Fanvue OAuth token through RPC: ${error.message}`);
    }

    const storedToken = firstRow<FanvueStoredToken>(data);

    if (!storedToken) {
      throw new Error("Fanvue OAuth token RPC did not return an updated row");
    }

    return normalizeTokenRow(storedToken);
  }

  const { data, error } = await supabase
    .from("fanvue_oauth_tokens")
    .upsert(tokenRecord, { onConflict: "owner_id" })
    .select("*")
    .single();

  if (error) {
    throw new Error(`Failed to store Fanvue OAuth token: ${error.message}`);
  }

  return normalizeTokenRow(data as FanvueStoredToken);
}

async function requestFanvueTokens(
  config: OAuthConfig,
  params: Record<string, string>
): Promise<z.infer<typeof tokenResponseSchema>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/x-www-form-urlencoded"
  };
  const tokenAuthMethod = process.env.OAUTH_TOKEN_AUTH_METHOD || "client_secret_basic";

  if (tokenAuthMethod === "client_secret_basic") {
    headers.Authorization = `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`;
  } else if (tokenAuthMethod === "client_secret_post") {
    params.client_secret = config.clientSecret;
  } else {
    throw new Error(`Unsupported OAUTH_TOKEN_AUTH_METHOD "${tokenAuthMethod}"`);
  }

  const response = await fetch(config.tokenUrl, {
    method: "POST",
    headers,
    body: new URLSearchParams(params)
  });

  const responseText = await response.text();
  const responseJson = parseJsonResponse(responseText);

  if (!response.ok) {
    throw new Error(`Fanvue OAuth token request failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }

  return tokenResponseSchema.parse(responseJson);
}

function parseJsonResponse(responseText: string): unknown {
  if (!responseText) {
    return {};
  }

  try {
    return JSON.parse(responseText);
  } catch {
    throw new Error(`Fanvue OAuth token response was not valid JSON: ${responseText.slice(0, 500)}`);
  }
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

function normalizeTokenRow(token: FanvueStoredToken): FanvueStoredToken {
  return {
    owner_id: token.owner_id,
    access_token: decryptTokenValue(token.access_token),
    refresh_token_encrypted: token.refresh_token_encrypted,
    expires_at: token.expires_at,
    scope: token.scope,
    token_type: token.token_type ?? "Bearer",
    created_at: token.created_at,
    updated_at: token.updated_at
  };
}

function hasStoredToken(token: FanvueStoredToken | null): token is FanvueStoredToken {
  return Boolean(token?.owner_id && token.access_token && token.refresh_token_encrypted);
}

function isExpiringSoon(expiresAt: string | null): boolean {
  if (!expiresAt) {
    return false;
  }

  return new Date(expiresAt).getTime() - Date.now() < 60_000;
}

function encryptRefreshToken(refreshToken: string): string {
  return encryptTokenValue(refreshToken);
}

function decryptRefreshToken(encryptedRefreshToken: string): string {
  return decryptTokenValue(encryptedRefreshToken);
}

function encryptTokenValue(token: string): string {
  const secret = process.env.FANVUE_TOKEN_ENCRYPTION_KEY;

  if (!secret) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("FANVUE_TOKEN_ENCRYPTION_KEY is required for production OAuth token storage");
    }

    return `plain:v1:${token}`;
  }

  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", deriveEncryptionKey(secret), iv);
  const ciphertext = Buffer.concat([cipher.update(token, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return `enc:v1:${base64UrlEncode(iv)}:${base64UrlEncode(tag)}:${base64UrlEncode(ciphertext)}`;
}

function decryptTokenValue(storedToken: string): string {
  if (storedToken.startsWith("plain:v1:")) {
    return storedToken.slice("plain:v1:".length);
  }

  if (!storedToken.startsWith("enc:v1:")) {
    return storedToken;
  }

  const secret = process.env.FANVUE_TOKEN_ENCRYPTION_KEY;

  if (!secret) {
    throw new Error("FANVUE_TOKEN_ENCRYPTION_KEY is required to decrypt stored Fanvue refresh tokens");
  }

  const [prefix, version, ivValue, tagValue, ciphertextValue] = storedToken.split(":");

  if (prefix !== "enc" || version !== "v1" || !ivValue || !tagValue || !ciphertextValue) {
    throw new Error("Unsupported Fanvue refresh token encryption format");
  }

  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveEncryptionKey(secret), base64UrlDecode(ivValue));
  decipher.setAuthTag(base64UrlDecode(tagValue));

  return Buffer.concat([
    decipher.update(base64UrlDecode(ciphertextValue)),
    decipher.final()
  ]).toString("utf8");
}

function deriveEncryptionKey(secret: string): Buffer {
  return crypto.createHash("sha256").update(secret).digest();
}

function base64UrlEncode(value: Buffer): string {
  return value.toString("base64url");
}

function base64UrlDecode(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

function requireEnv(name: string): string {
  const value = process.env[name];

  if (!value) {
    throw new Error(`${name} is required for Fanvue OAuth`);
  }

  return value;
}
