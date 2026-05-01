import crypto from "node:crypto";
import { getValidFanvueAccessToken } from "./fanvueAuth";

export interface SendFanvueMessageOptions {
  mediaUuids?: string[];
  priceCents?: number;
}

export interface SentFanvueMessage {
  messageUuid: string | null;
}

export async function sendFanvueMessage(
  chatId: string,
  text: string,
  options: SendFanvueMessageOptions = {}
): Promise<SentFanvueMessage> {
  const token = await getValidFanvueAccessToken();
  const payload = buildSendPayload(text, options);

  if (!token || process.env.FANVUE_DRY_RUN === "true") {
    console.log(
      JSON.stringify({
        level: "info",
        mode: token ? "fanvue_dry_run" : "mock_fanvue_send",
        chat_id: chatId,
        payload
      })
    );
    return { messageUuid: null };
  }

  const sendUrl = getFanvueSendUrl(chatId);

  const response = await fetch(sendUrl, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
      "X-Fanvue-API-Version": process.env.FANVUE_API_VERSION || "2025-06-26"
    },
    body: JSON.stringify(payload)
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(`Fanvue send failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }

  console.log(
    JSON.stringify({
      level: "info",
      message: "Sent Fanvue message",
      chat_id: chatId,
      paid: Boolean(payload.price),
      media_count: payload.mediaUuids?.length ?? 0
    })
  );

  const data = (await response.json().catch(() => ({}))) as { messageUuid?: string };
  return { messageUuid: data.messageUuid ?? null };
}

export function verifyFanvueWebhookSignature(
  rawBody: Buffer | undefined,
  signatureHeader: string | undefined
): boolean {
  if (process.env.FANVUE_SKIP_WEBHOOK_SIGNATURE === "true") {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Fanvue webhook signature verification is temporarily disabled"
      })
    );
    return true;
  }

  const secret = process.env.FANVUE_WEBHOOK_SECRET;

  if (!secret) {
    return true;
  }

  if (!rawBody || !signatureHeader) {
    return false;
  }

  const fanvueSignature = parseFanvueSignatureHeader(signatureHeader);

  if (fanvueSignature) {
    const toleranceSeconds = Number(process.env.FANVUE_WEBHOOK_TOLERANCE_SECONDS ?? 300);
    const signedAtSeconds = Number(fanvueSignature.timestamp);
    const nowSeconds = Math.floor(Date.now() / 1000);

    if (!Number.isFinite(signedAtSeconds) || Math.abs(nowSeconds - signedAtSeconds) > toleranceSeconds) {
      return false;
    }

    const signedPayload = `${fanvueSignature.timestamp}.${rawBody.toString("utf8")}`;
    const expected = crypto.createHmac("sha256", secret).update(signedPayload).digest("hex");
    return timingSafeHexCompare(expected, fanvueSignature.signature);
  }

  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const provided = signatureHeader.replace(/^sha256=/i, "").trim();
  return timingSafeHexCompare(expected, provided);
}

function timingSafeHexCompare(expected: string, provided: string): boolean {
  if (!/^[a-f0-9]{64}$/i.test(provided)) {
    return false;
  }

  const expectedBuffer = Buffer.from(expected, "hex");
  const providedBuffer = Buffer.from(provided, "hex");

  return expectedBuffer.length === providedBuffer.length && crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}

function parseFanvueSignatureHeader(signatureHeader: string): { timestamp: string; signature: string } | null {
  const parts = signatureHeader.split(",");
  let timestamp: string | undefined;
  let signature: string | undefined;

  for (const part of parts) {
    const [key, value] = part.split("=");

    if (key?.trim() === "t") {
      timestamp = value?.trim();
    }

    if (key?.trim() === "v0") {
      signature = value?.trim();
    }
  }

  if (!timestamp || !signature) {
    return null;
  }

  return { timestamp, signature };
}

function getFanvueSendUrl(chatIdOrUserUuid: string): string {
  if (process.env.FANVUE_SEND_MESSAGE_URL) {
    return replaceTargetId(process.env.FANVUE_SEND_MESSAGE_URL, chatIdOrUserUuid);
  }

  const path = process.env.FANVUE_SEND_MESSAGE_PATH || "/chats/:userUuid/message";
  const baseUrl = process.env.API_BASE_URL || process.env.FANVUE_API_BASE_URL || "https://api.fanvue.com";
  return new URL(replaceTargetId(path, chatIdOrUserUuid), baseUrl).toString();
}

function replaceTargetId(template: string, chatIdOrUserUuid: string): string {
  const encoded = encodeURIComponent(chatIdOrUserUuid);
  return template
    .replaceAll(":userUuid", encoded)
    .replaceAll("{userUuid}", encoded)
    .replaceAll(":chatId", encoded)
    .replaceAll("{chatId}", encoded);
}

function buildSendPayload(text: string, options: SendFanvueMessageOptions): {
  text: string;
  mediaUuids?: string[];
  price?: number;
} {
  const mediaUuids = options.mediaUuids?.filter(Boolean) ?? [];
  const price = options.priceCents;

  if (price !== undefined && price < 300) {
    throw new Error("Fanvue paid media messages require priceCents to be at least 300");
  }

  if (price !== undefined && mediaUuids.length === 0) {
    throw new Error("Fanvue paid media messages require at least one media UUID");
  }

  return {
    text,
    ...(mediaUuids.length > 0 ? { mediaUuids: mediaUuids.slice(0, 4) } : {}),
    ...(price !== undefined ? { price } : {})
  };
}
