import dotenv from "dotenv";
import { appendFileSync, writeFileSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import input from "input";
import { createTelegramUserClient, saveTelegramUserSession } from "../services/telegramUserSession";

dotenv.config();

function logProgress(line: string): void {
  const logPath = path.join(process.cwd(), ".telegram-login-progress.log");
  appendFileSync(logPath, `${new Date().toISOString()} ${line}\n`);
}

const CODE_POLL_MS = 500;
const CODE_WAIT_MS = 10 * 60_000;

async function pollLoginCodeFromFile(filePath: string): Promise<string> {
  const absolute = path.resolve(filePath);
  const deadline = Date.now() + CODE_WAIT_MS;

  logProgress("waiting for login code file");

  console.error(
    [
      "Telegram sent a login code to your account.",
      `Write only the digits (5–6) to this file (first line), then save:`,
      absolute,
      `Or from another terminal: echo 12345 > "${absolute}"`,
      "(Cursor assistant can create that file when you paste the code in chat.)"
    ].join("\n")
  );

  while (Date.now() < deadline) {
    try {
      const raw = await fs.readFile(absolute, "utf8").catch(() => "");

      for (const line of raw.split(/\r?\n/)) {
        const trimmed = line.replace(/\s/g, "");

        if (/^\d{5,6}$/.test(trimmed)) {
          logProgress("read login code from file");
          await fs.unlink(absolute).catch(() => {});
          return trimmed;
        }
      }
    } catch {
      // ignore transient read errors
    }

    await new Promise((r) => setTimeout(r, CODE_POLL_MS));
  }

  throw new Error(`Timed out after ${CODE_WAIT_MS / 1000}s waiting for login code in TELEGRAM_LOGIN_CODE_FILE`);
}

async function main() {
  const progressPath = path.join(process.cwd(), ".telegram-login-progress.log");
  writeFileSync(progressPath, `${new Date().toISOString()} telegram:user:login started\n`);
  logProgress(`cwd=${process.cwd()}`);

  const codeFile = process.env.TELEGRAM_LOGIN_CODE_FILE?.trim();

  if (codeFile) {
    await fs.unlink(path.resolve(codeFile)).catch(() => {});
  }

  logProgress("creating Telegram client");
  const client = createTelegramUserClient();

  logProgress("client.start (requesting login code from Telegram)…");

  await client.start({
    phoneNumber: async () => {
      const p = process.env.TELEGRAM_LOGIN_PHONE?.trim();

      if (p) {
        logProgress(`using TELEGRAM_LOGIN_PHONE (length ${p.length})`);
        return p;
      }

      return input.text("Telegram phone number, with country code: ");
    },
    password: async () => {
      if (process.env.TELEGRAM_LOGIN_2FA !== undefined) {
        return process.env.TELEGRAM_LOGIN_2FA;
      }

      return input.text("Telegram 2FA password, if enabled (or press Enter to skip): ");
    },
    phoneCode: async () => {
      const inline = process.env.TELEGRAM_LOGIN_CODE?.trim();

      if (inline && /^\d{5,6}$/.test(inline)) {
        return inline;
      }

      if (codeFile) {
        return pollLoginCodeFromFile(codeFile);
      }

      return input.text("Telegram login code: ");
    },
    onError: (error) => {
      console.error(error);
    }
  });

  logProgress("login successful, saving session");
  const session = client.session.save() as string;
  await saveTelegramUserSession(session);
  await client.disconnect();
  logProgress("Saved TELEGRAM_USER_SESSION to .env — done");
  console.error("Saved TELEGRAM_USER_SESSION to .env");
}

main().catch((error) => {
  try {
    logProgress(`FAILED: ${error instanceof Error ? error.message : String(error)}`);
  } catch {
    // ignore
  }

  console.error(error);
  process.exit(1);
});
