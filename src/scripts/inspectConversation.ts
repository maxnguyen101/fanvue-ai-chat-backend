import fs from "node:fs/promises";
import dotenv from "dotenv";
import { getConversationAuditPath } from "../services/conversationAudit";
import { getFanMemory } from "../services/memory";

dotenv.config();

const search = process.argv.slice(2).join(" ").trim();

if (!search) {
  console.error("Usage: npm run inspect:conversation -- <fan id or display name>");
  process.exit(1);
}

const auditPath = getConversationAuditPath();
const maxRows = Number(process.env.INSPECT_CONVERSATION_ROWS ?? 30);

async function main() {
  await printAuditRows();

  if (search.includes(":")) {
    const memory = await getFanMemory({ id: search });
    console.log("\nMemory:");
    console.log(JSON.stringify(memory, null, 2));
  }
}

async function printAuditRows(): Promise<void> {
  let text = "";

  try {
    text = await fs.readFile(auditPath, "utf8");
  } catch {
    console.log(`No audit log yet at ${auditPath}`);
    return;
  }

  const needle = search.toLowerCase();
  const rows = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      try {
        return JSON.parse(line) as Record<string, unknown>;
      } catch {
        return null;
      }
    })
    .filter((row): row is Record<string, unknown> => Boolean(row))
    .filter((row) => JSON.stringify(row).toLowerCase().includes(needle))
    .slice(-maxRows);

  if (rows.length === 0) {
    console.log(`No audit rows matched "${search}".`);
    return;
  }

  console.log(`Last ${rows.length} audit row(s) matching "${search}":`);
  for (const row of rows) {
    console.log("\n---");
    console.log(`${row.timestamp} ${row.channel} ${row.display_name ?? row.fan_id}`);
    console.log(`user: ${row.user_message}`);
    console.log(`bot: ${row.bot_reply}`);
    console.log(`route: ${row.route} | action: ${row.custom_request_action}`);
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
