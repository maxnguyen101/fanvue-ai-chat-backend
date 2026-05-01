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

app.listen(port, () => {
  console.log(
    JSON.stringify({
      level: "info",
      message: "Fanvue AI chat backend listening",
      port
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
