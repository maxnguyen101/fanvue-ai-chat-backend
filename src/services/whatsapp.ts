import crypto from "node:crypto";

export interface SendWhatsAppMessageInput {
  to: string;
  text: string;
}

export async function sendWhatsAppMessage(input: SendWhatsAppMessageInput): Promise<void> {
  const token = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;

  if (!token || !phoneNumberId || process.env.WHATSAPP_DRY_RUN === "true") {
    console.log(
      JSON.stringify({
        level: "info",
        mode: token && phoneNumberId ? "whatsapp_dry_run" : "mock_whatsapp_send",
        to: input.to,
        text: input.text
      })
    );
    return;
  }

  const graphVersion = process.env.WHATSAPP_GRAPH_VERSION || "v25.0";
  const response = await fetch(`https://graph.facebook.com/${graphVersion}/${phoneNumberId}/messages`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      recipient_type: "individual",
      to: input.to,
      type: "text",
      text: {
        preview_url: false,
        body: input.text
      }
    })
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(`WhatsApp send failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }

  console.log(
    JSON.stringify({
      level: "info",
      message: "Sent WhatsApp message",
      to: input.to
    })
  );
}

export function verifyWhatsAppWebhookSignature(rawBody: Buffer | undefined, signatureHeader: string | undefined): boolean {
  const appSecret = process.env.WHATSAPP_APP_SECRET;

  if (process.env.WHATSAPP_SKIP_WEBHOOK_SIGNATURE === "true") {
    console.warn(JSON.stringify({ level: "warn", message: "WhatsApp webhook signature verification is disabled" }));
    return true;
  }

  if (!appSecret) {
    return true;
  }

  if (!rawBody || !signatureHeader) {
    return false;
  }

  const provided = signatureHeader.replace(/^sha256=/i, "").trim();
  const expected = crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");

  if (!/^[a-f0-9]{64}$/i.test(provided)) {
    return false;
  }

  const expectedBuffer = Buffer.from(expected, "hex");
  const providedBuffer = Buffer.from(provided, "hex");
  return expectedBuffer.length === providedBuffer.length && crypto.timingSafeEqual(expectedBuffer, providedBuffer);
}
