import dotenv from "dotenv";
import { getTelegramWebhookInfo, setTelegramWebhook } from "../services/telegram";

dotenv.config();

async function main() {
  const set = await setTelegramWebhook();
  console.log("setWebhook:", JSON.stringify(set, null, 2));
  const info = await getTelegramWebhookInfo();
  console.log("getWebhookInfo:", JSON.stringify(info, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
