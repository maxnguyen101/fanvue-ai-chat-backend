import { Router, type Request, type Response } from "express";
import { z } from "zod";
import { clearChatPipelineCache, generateChatPipelineReply } from "../services/chatPipeline";
import { clearFanMemory } from "../services/memory";

const localChatMessageSchema = z.object({
  sessionId: z.string().trim().min(1).default("local_tester"),
  displayName: z.string().trim().min(1).default("Local Tester"),
  text: z.string().trim().min(1).max(4000)
});

export const localChatRouter = Router();

localChatRouter.get("/local-chat", (_req: Request, res: Response) => {
  res.type("html").send(renderLocalChatHtml());
});

localChatRouter.post("/local-chat/message", async (req: Request, res: Response, next) => {
  try {
    const parsed = localChatMessageSchema.safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({
        ok: false,
        error: "invalid_local_chat_message",
        details: parsed.error.flatten()
      });
      return;
    }

    const result = await generateChatPipelineReply({
      fan: {
        id: `local:${parsed.data.sessionId}`,
        displayName: parsed.data.displayName
      },
      chatId: parsed.data.sessionId,
      userMessage: parsed.data.text,
      channelLabel: "local"
    });

    res.json({ ok: true, ...result });
  } catch (error) {
    next(error);
  }
});

localChatRouter.post("/local-chat/reset", async (req: Request, res: Response, next) => {
  try {
    const parsed = z.object({ sessionId: z.string().trim().min(1) }).safeParse(req.body ?? {});

    if (!parsed.success) {
      res.status(400).json({ ok: false, error: "invalid_local_chat_session" });
      return;
    }

    await clearFanMemory(`local:${parsed.data.sessionId}`);
    clearChatPipelineCache({
      fan: {
        id: `local:${parsed.data.sessionId}`,
        displayName: "Local Tester"
      },
      chatId: parsed.data.sessionId,
      channelLabel: "local"
    });
    res.json({ ok: true });
  } catch (error) {
    next(error);
  }
});

function renderLocalChatHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Vanessa Local Chat</title>
  <style>
    :root {
      color-scheme: dark;
      font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background: #101014;
      color: #f5f1f1;
    }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      background:
        radial-gradient(circle at top left, rgba(255, 120, 160, .18), transparent 32rem),
        linear-gradient(135deg, #101014, #17131a 55%, #211820);
    }
    main {
      width: min(760px, calc(100vw - 28px));
      height: min(780px, calc(100vh - 28px));
      display: grid;
      grid-template-rows: auto 1fr auto;
      border: 1px solid rgba(255,255,255,.12);
      background: rgba(18, 18, 24, .88);
      box-shadow: 0 24px 80px rgba(0,0,0,.45);
      border-radius: 18px;
      overflow: hidden;
    }
    header {
      padding: 18px 20px;
      border-bottom: 1px solid rgba(255,255,255,.1);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    h1 {
      margin: 0;
      font-size: 17px;
      letter-spacing: 0;
    }
    .right {
      display: flex;
      align-items: center;
      gap: 10px;
    }
    .status {
      color: #c9bfc5;
      font-size: 13px;
    }
    #messages {
      overflow: auto;
      padding: 18px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .msg {
      max-width: 78%;
      padding: 11px 13px;
      border-radius: 15px;
      line-height: 1.36;
      white-space: pre-wrap;
      word-break: break-word;
      font-size: 15px;
    }
    .user {
      align-self: flex-end;
      background: #f05c93;
      color: white;
      border-bottom-right-radius: 5px;
    }
    .bot {
      align-self: flex-start;
      background: #28232b;
      color: #f6eff2;
      border-bottom-left-radius: 5px;
    }
    .meta {
      margin-top: 6px;
      color: #b8aeb5;
      font-size: 11px;
      line-height: 1.2;
    }
    form {
      display: grid;
      grid-template-columns: 1fr auto;
      gap: 10px;
      padding: 14px;
      border-top: 1px solid rgba(255,255,255,.1);
      background: rgba(16,16,20,.92);
    }
    input {
      min-width: 0;
      border: 1px solid rgba(255,255,255,.14);
      background: #1b181f;
      color: #fff;
      border-radius: 999px;
      padding: 13px 15px;
      font: inherit;
      outline: none;
    }
    button {
      border: 0;
      border-radius: 999px;
      background: #fff;
      color: #181017;
      font: inherit;
      font-weight: 700;
      padding: 0 18px;
      cursor: pointer;
    }
    .ghost {
      background: transparent;
      border: 1px solid rgba(255,255,255,.18);
      color: #f5f1f1;
      min-height: 34px;
      padding: 0 12px;
      font-size: 13px;
    }
    button:disabled {
      opacity: .55;
      cursor: wait;
    }
  </style>
</head>
<body>
  <main>
    <header>
      <h1>Vanessa Local Chat</h1>
      <div class="right">
        <div class="status" id="status">local test only</div>
        <button class="ghost" id="reset" type="button">Reset</button>
      </div>
    </header>
    <section id="messages">
      <div class="msg bot">hii, test me here first lol</div>
    </section>
    <form id="form">
      <input id="input" autocomplete="off" placeholder="message Vanessa..." />
      <button id="send" type="submit">Send</button>
    </form>
  </main>
  <script>
    const messages = document.getElementById("messages");
    const form = document.getElementById("form");
    const input = document.getElementById("input");
    const button = document.getElementById("send");
    const reset = document.getElementById("reset");
    const status = document.getElementById("status");
    let sessionId = localStorage.getItem("vanessaLocalSession") || crypto.randomUUID();
    localStorage.setItem("vanessaLocalSession", sessionId);

    function addMessage(text, kind, meta) {
      const el = document.createElement("div");
      el.className = "msg " + kind;
      const body = document.createElement("div");
      body.textContent = text;
      el.appendChild(body);
      if (meta) {
        const metaEl = document.createElement("div");
        metaEl.className = "meta";
        metaEl.textContent = meta;
        el.appendChild(metaEl);
      }
      messages.appendChild(el);
      messages.scrollTop = messages.scrollHeight;
    }

    reset.addEventListener("click", async () => {
      await fetch("/local-chat/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sessionId })
      }).catch(() => {});
      sessionId = crypto.randomUUID();
      localStorage.setItem("vanessaLocalSession", sessionId);
      messages.innerHTML = "";
      addMessage("hii, fresh start lol", "bot");
      input.focus();
    });

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const text = input.value.trim();
      if (!text) return;

      addMessage(text, "user");
      input.value = "";
      button.disabled = true;
      status.textContent = "Vanessa is typing...";

      try {
        const response = await fetch("/local-chat/message", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ sessionId, displayName: "Local Tester", text })
        });
        const data = await response.json();
        const meta = data.route ? "route: " + data.route : "";
        addMessage(data.reply || "hmm try that again?", "bot", meta);
      } catch (error) {
        addMessage("local test had a little error, check the server logs", "bot");
      } finally {
        button.disabled = false;
        status.textContent = "local test only";
        input.focus();
      }
    });
  </script>
</body>
</html>`;
}
