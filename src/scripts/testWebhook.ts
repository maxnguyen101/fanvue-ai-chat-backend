import dotenv from "dotenv";

dotenv.config();

const testUrl = process.env.TEST_SERVER_URL || `http://localhost:${process.env.PORT ?? 3000}/test/message`;
const text = process.argv.slice(2).join(" ") || "hey what are you doing";

/** Fanvue send URL expects a real user UUID shape; random test strings return 400 Invalid user UUID. */
const defaultMockFanvueUuid = "00000000-0000-4000-8000-00000000f001";

async function main() {
  try {
    const response = await fetch(testUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        chatId: process.env.TEST_FANVUE_CHAT_UUID ?? defaultMockFanvueUuid,
        fanId: process.env.TEST_FANVUE_FAN_UUID ?? defaultMockFanvueUuid,
        displayName: "Alex",
        text
      })
    });

    const body = await response.text();

    console.log(`POST ${testUrl}`);
    console.log(`Status: ${response.status}`);
    console.log(body);

    if (!response.ok) {
      process.exitCode = 1;
    }
  } catch (error) {
    console.error("Could not reach the local server. Start it with npm run dev first.");
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

void main();
