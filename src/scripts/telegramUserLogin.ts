import dotenv from "dotenv";
import input from "input";
import { createTelegramUserClient, saveTelegramUserSession } from "../services/telegramUserSession";

dotenv.config();

async function main() {
  const client = createTelegramUserClient();

  await client.start({
    phoneNumber: async () => input.text("Telegram phone number, with country code: "),
    password: async () => input.text("Telegram 2FA password, if enabled: "),
    phoneCode: async () => input.text("Telegram login code: "),
    onError: (error) => {
      console.error(error);
    }
  });

  const session = client.session.save() as string;
  await saveTelegramUserSession(session);
  await client.disconnect();
  console.log("Saved TELEGRAM_USER_SESSION to .env");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
