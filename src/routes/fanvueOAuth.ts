import { Router, type Request, type Response } from "express";
import {
  buildFanvueAuthorizationUrl,
  exchangeFanvueAuthorizationCode,
  generateOAuthState,
  generatePkcePair,
  getStoredFanvueToken,
  refreshStoredFanvueAccessToken
} from "../services/fanvueAuth";
import crypto from "node:crypto";

const oauthCookieMaxAgeSeconds = 10 * 60;

interface OAuthCookiePayload {
  state: string;
  codeVerifier: string;
  createdAt: number;
}

export const fanvueOAuthRouter = Router();

fanvueOAuthRouter.get("/api/oauth/start", (_req: Request, res: Response, next) => {
  try {
    const state = generateOAuthState();
    const { codeVerifier, codeChallenge } = generatePkcePair();
    const authUrl = buildFanvueAuthorizationUrl({ state, codeChallenge });

    setOAuthCookie(res, {
      state,
      codeVerifier,
      createdAt: Date.now()
    });

    res.redirect(authUrl);
  } catch (error) {
    next(error);
  }
});

fanvueOAuthRouter.get("/api/oauth/callback", async (req: Request, res: Response, next) => {
  try {
    const code = typeof req.query.code === "string" ? req.query.code : "";
    const state = typeof req.query.state === "string" ? req.query.state : "";
    const error = typeof req.query.error === "string" ? req.query.error : "";

    if (error) {
      res.status(400).json({
        ok: false,
        error: "fanvue_oauth_error",
        message: error
      });
      return;
    }

    if (!code || !state) {
      res.status(400).json({
        ok: false,
        error: "missing_oauth_callback_params"
      });
      return;
    }

    const cookiePayload = readOAuthCookie(req);
    clearOAuthCookie(res);

    if (!cookiePayload || cookiePayload.state !== state || isExpired(cookiePayload.createdAt)) {
      res.status(400).json({
        ok: false,
        error: "invalid_oauth_state"
      });
      return;
    }

    const storedToken = await exchangeFanvueAuthorizationCode({
      code,
      codeVerifier: cookiePayload.codeVerifier
    });

    res.json({
      ok: true,
      connected: true,
      owner_id: storedToken.owner_id,
      token_type: storedToken.token_type,
      scope: storedToken.scope,
      expires_at: storedToken.expires_at
    });
  } catch (error) {
    next(error);
  }
});

fanvueOAuthRouter.get("/api/oauth/status", async (_req: Request, res: Response, next) => {
  try {
    const storedToken = await getStoredFanvueToken();

    res.json({
      ok: true,
      connected: Boolean(storedToken),
      owner_id: storedToken?.owner_id ?? null,
      token_type: storedToken?.token_type ?? null,
      scope: storedToken?.scope ?? null,
      expires_at: storedToken?.expires_at ?? null,
      updated_at: storedToken?.updated_at ?? null
    });
  } catch (error) {
    next(error);
  }
});

fanvueOAuthRouter.post("/api/oauth/refresh", async (req: Request, res: Response, next) => {
  try {
    if (!isAuthorizedAdminRequest(req)) {
      res.status(401).json({
        ok: false,
        error: "unauthorized"
      });
      return;
    }

    const storedToken = await refreshStoredFanvueAccessToken();

    res.json({
      ok: true,
      refreshed: true,
      owner_id: storedToken.owner_id,
      token_type: storedToken.token_type,
      scope: storedToken.scope,
      expires_at: storedToken.expires_at
    });
  } catch (error) {
    next(error);
  }
});

function setOAuthCookie(res: Response, payload: OAuthCookiePayload): void {
  res.setHeader("Set-Cookie", serializeCookie(getOAuthCookieName(), signCookiePayload(payload), {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/api/oauth",
    maxAge: oauthCookieMaxAgeSeconds
  }));
}

function clearOAuthCookie(res: Response): void {
  res.setHeader("Set-Cookie", serializeCookie(getOAuthCookieName(), "", {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "Lax",
    path: "/api/oauth",
    maxAge: 0
  }));
}

function readOAuthCookie(req: Request): OAuthCookiePayload | null {
  const cookieHeader = req.header("cookie");

  if (!cookieHeader) {
    return null;
  }

  const cookies = parseCookieHeader(cookieHeader);
  const signedCookie = cookies[getOAuthCookieName()];

  if (!signedCookie) {
    return null;
  }

  return verifyCookiePayload(signedCookie);
}

function signCookiePayload(payload: OAuthCookiePayload): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");

  return `${encodedPayload}.${signature}`;
}

function verifyCookiePayload(signedCookie: string): OAuthCookiePayload | null {
  const [encodedPayload, signature] = signedCookie.split(".");

  if (!encodedPayload || !signature) {
    return null;
  }

  const expectedSignature = crypto
    .createHmac("sha256", getSessionSecret())
    .update(encodedPayload)
    .digest("base64url");

  if (!timingSafeCompare(signature, expectedSignature)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8")) as OAuthCookiePayload;

    if (!parsed.state || !parsed.codeVerifier || typeof parsed.createdAt !== "number") {
      return null;
    }

    return parsed;
  } catch {
    return null;
  }
}

function parseCookieHeader(cookieHeader: string): Record<string, string> {
  const cookies: Record<string, string> = {};

  for (const part of cookieHeader.split(";")) {
    const [name, ...valueParts] = part.trim().split("=");

    if (name) {
      cookies[name] = decodeURIComponent(valueParts.join("="));
    }
  }

  return cookies;
}

function serializeCookie(
  name: string,
  value: string,
  options: { httpOnly: boolean; secure: boolean; sameSite: "Lax"; path: string; maxAge: number }
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    `Max-Age=${options.maxAge}`,
    `Path=${options.path}`,
    `SameSite=${options.sameSite}`
  ];

  if (options.httpOnly) {
    parts.push("HttpOnly");
  }

  if (options.secure) {
    parts.push("Secure");
  }

  return parts.join("; ");
}

function isExpired(createdAt: number): boolean {
  return Date.now() - createdAt > oauthCookieMaxAgeSeconds * 1000;
}

function isAuthorizedAdminRequest(req: Request): boolean {
  const adminToken = process.env.OAUTH_ADMIN_TOKEN;

  if (!adminToken && process.env.NODE_ENV !== "production") {
    return true;
  }

  return Boolean(adminToken) && req.header("x-oauth-admin-token") === adminToken;
}

function getOAuthCookieName(): string {
  return process.env.SESSION_COOKIE_NAME || "fanvue_oauth";
}

function timingSafeCompare(value: string, expected: string): boolean {
  const valueBuffer = Buffer.from(value);
  const expectedBuffer = Buffer.from(expected);

  return valueBuffer.length === expectedBuffer.length && crypto.timingSafeEqual(valueBuffer, expectedBuffer);
}

function getSessionSecret(): string {
  const secret = process.env.SESSION_SECRET;

  if (!secret || secret.length < 16) {
    throw new Error("SESSION_SECRET must be at least 16 characters for Fanvue OAuth");
  }

  return secret;
}
