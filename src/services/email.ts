import { execFile } from "node:child_process";
import { promisify } from "node:util";
import nodemailer from "nodemailer";

const execFileAsync = promisify(execFile);

export interface CreatorEmailInput {
  subject: string;
  text: string;
}

export async function sendCreatorEmail(input: CreatorEmailInput): Promise<void> {
  await notifyMac(input);

  if (process.env.RESEND_API_KEY) {
    await sendWithResend(input);
    return;
  }

  const to = process.env.CREATOR_EMAIL_TO;
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;

  if (!to || !host || !user || !pass) {
    console.log(
      JSON.stringify({
        level: "info",
        mode: "mock_creator_email",
        to: to ?? null,
        subject: input.subject,
        text: input.text
      })
    );
    return;
  }

  const transporter = nodemailer.createTransport({
    host,
    port,
    secure: process.env.SMTP_SECURE === "true",
    auth: {
      user,
      pass
    }
  });

  await transporter.sendMail({
    from: process.env.CREATOR_EMAIL_FROM || user,
    to,
    subject: input.subject,
    text: input.text
  });
}

async function sendWithResend(input: CreatorEmailInput): Promise<void> {
  const to = process.env.CREATOR_EMAIL_TO;
  const from = process.env.CREATOR_EMAIL_FROM || "Fanvue Bot <onboarding@resend.dev>";

  if (!to) {
    console.log(
      JSON.stringify({
        level: "info",
        mode: "mock_resend_email_missing_to",
        subject: input.subject,
        text: input.text
      })
    );
    return;
  }

  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      from,
      to,
      subject: input.subject,
      text: input.text
    })
  });

  if (!response.ok) {
    const responseText = await response.text();
    throw new Error(`Resend email failed with ${response.status}: ${responseText.slice(0, 500)}`);
  }
}

async function notifyMac(input: CreatorEmailInput): Promise<void> {
  if (process.env.MAC_NOTIFICATIONS_ENABLED === "false") {
    return;
  }

  const notifierPath = process.env.TERMINAL_NOTIFIER_PATH || "/Users/maxwellnguyen/.local/share/mise/installs/ruby/3.3.6/bin/terminal-notifier";
  const message = input.text.split("\n").find((line) => line.trim().length > 0) ?? "Open the custom request file.";

  try {
    await execFileAsync(notifierPath, [
      "-title",
      "New Fanvue Custom Request",
      "-subtitle",
      input.subject,
      "-message",
      truncate(message, 180)
    ]);
    return;
  } catch {
    // Fall back to AppleScript notifications on macOS.
  }

  try {
    await execFileAsync("osascript", [
      "-e",
      `display notification ${JSON.stringify(truncate(message, 180))} with title "New Fanvue Custom Request" subtitle ${JSON.stringify(input.subject)}`
    ]);
  } catch (error) {
    console.warn(
      JSON.stringify({
        level: "warn",
        message: "Mac notification failed",
        detail: error instanceof Error ? error.message : "Unknown error"
      })
    );
  }
}

function truncate(value: string, maxLength: number): string {
  return value.length <= maxLength ? value : `${value.slice(0, maxLength - 3).trim()}...`;
}
