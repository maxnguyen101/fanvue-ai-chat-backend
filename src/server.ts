import dotenv from "dotenv";
import express, { type NextFunction, type Request, type Response } from "express";
import { contentAdminRouter } from "./routes/contentAdmin";
import { fanvueOAuthRouter } from "./routes/fanvueOAuth";
import { fanvueWebhookRouter } from "./routes/fanvueWebhook";
import { localChatRouter } from "./routes/localChat";
import { telegramWebhookRouter } from "./routes/telegramWebhook";
import { whatsappWebhookRouter } from "./routes/whatsappWebhook";
import { startTelegramUserResponder } from "./services/telegramUserResponder";

dotenv.config();

const app = express();
const port = Number(process.env.PORT ?? 3000);

app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buffer) => {
      (req as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    }
  })
);

app.use((req, res, next) => {
  const startedAt = Date.now();

  res.on("finish", () => {
    console.log(
      JSON.stringify({
        level: "info",
        method: req.method,
        path: req.path,
        status: res.statusCode,
        duration_ms: Date.now() - startedAt
      })
    );
  });

  next();
});

app.get("/health", (_req: Request, res: Response) => {
  res.json({
    ok: true,
    service: "fanvue-ai-chat-backend",
    timestamp: new Date().toISOString()
  });
});

app.get("/health/deps", async (_req: Request, res: Response) => {
  const base = (process.env.OLLAMA_BASE_URL || "http://127.0.0.1:11434").replace(/\/$/, "");
  let ollamaReachable = false;

  try {
    const controller = new AbortController();
    const t = setTimeout(() => controller.abort(), 2500);
    const r = await fetch(`${base}/api/tags`, { signal: controller.signal });
    clearTimeout(t);
    ollamaReachable = r.ok;
  } catch {
    ollamaReachable = false;
  }

  res.json({
    ok: true,
    llm_provider: process.env.LLM_PROVIDER || "ollama",
    ollama_base_url: base,
    ollama_reachable: ollamaReachable,
    telegram_bot_token_configured: Boolean(process.env.TELEGRAM_BOT_TOKEN),
    telegram_user_enabled: process.env.TELEGRAM_USER_ENABLED === "true",
    telegram_dry_run: process.env.TELEGRAM_DRY_RUN === "true"
  });
});

app.use(fanvueOAuthRouter);
app.use(contentAdminRouter);
app.use(localChatRouter);
app.use(fanvueWebhookRouter);
app.use(whatsappWebhookRouter);
app.use(telegramWebhookRouter);

app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
  const message = err instanceof Error ? err.message : "Unknown server error";

  console.error(
    JSON.stringify({
      level: "error",
      message
    })
  );

  res.status(500).json({
    ok: false,
    error: "internal_server_error",
    message
  });
});

app.listen(port, "0.0.0.0", () => {
  console.log(
    JSON.stringify({
      level: "info",
      message: "Fanvue AI chat backend listening",
      port,
      host: "0.0.0.0"
    })
  );
});

startTelegramUserResponder().catch((error) => {
  console.error(
    JSON.stringify({
      level: "error",
      message: "Failed to start Telegram user responder",
      detail: error instanceof Error ? error.message : "Unknown error"
    })
  );
});
