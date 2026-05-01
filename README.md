# Fanvue AI Chat Automation Backend

Express + TypeScript backend for a Fanvue online creator chat workflow. It uses mocked Fanvue webhook events locally, keeps per-fan memory in Supabase, generates persona-tuned replies through an LLM provider layer, runs safety checks, and sends through a Fanvue API adapter when real credentials/endpoints are available.

This project does not scrape Fanvue and does not use browser automation. The live integration point is the official Fanvue API/webhook layer only.

**Where the code lives:** the maintained backend folder is `war thunder` on your Desktop (`/Users/maxwellnguyen/Desktop/war thunder`). Older notes may say `AI_Girl_LoRA`—same project lineage; use this path for `cd`, `.env`, `screen`, and deploy roots.

## Architecture

Fanvue webhook event -> validate event -> fetch Supabase memory -> build Vanessa persona prompt -> generate LLM draft -> safety check -> send through Fanvue adapter -> update memory.

## Setup

```bash
npm install
cp .env.example .env
npm run ollama:pull
npm run dev
```

In another terminal:

```bash
npm run test:webhook
```

You can also send a custom mocked message:

```bash
npm run test:webhook -- "hii what are you doing"
```

## Environment

Set these in `.env` for local development and in your host for production:

```bash
PORT=3000
LLM_PROVIDER=ollama
OLLAMA_BASE_URL=http://localhost:11434
OLLAMA_MODEL=qwen3:14b
OLLAMA_KEEP_ALIVE=10m
LOCAL_MAX_OUTPUT_TOKENS=240
LOCAL_TEMPERATURE=0.75
BOT_REPLY_MAX_CHARS=1400
OLLAMA_REPEAT_PENALTY=1.12

# Optional cloud fallback.
OPENAI_API_KEY=
OPENAI_MODEL=gpt-5.2

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=your_backend_only_secret_key
SUPABASE_PUBLISHABLE_KEY=optional_publishable_or_anon_key
SUPABASE_BACKEND_RPC_SECRET=optional_backend_only_rpc_secret

API_BASE_URL=https://api.fanvue.com
FANVUE_API_VERSION=2025-06-26
OAUTH_ISSUER_BASE_URL=https://auth.fanvue.com
OAUTH_AUTHORIZATION_URL=https://auth.fanvue.com/oauth2/auth
OAUTH_TOKEN_URL=https://auth.fanvue.com/oauth2/token
OAUTH_CLIENT_ID=from_fanvue_developer_area
OAUTH_CLIENT_SECRET=from_fanvue_developer_area
OAUTH_SCOPES=openid offline_access offline read:self read:chat write:chat
OAUTH_REDIRECT_URI=https://your-domain.com/api/oauth/callback
FANVUE_OAUTH_OWNER_ID=primary
FANVUE_TOKEN_ENCRYPTION_KEY=random_backend_only_secret_at_least_32_chars
OAUTH_ADMIN_TOKEN=random_optional_token_for_manual_refresh_endpoint
SESSION_SECRET=random_backend_only_secret_at_least_16_chars
SESSION_COOKIE_NAME=fanvue_oauth
```

For Fanvue sending, leave these blank during local mock mode:

```bash
FANVUE_API_KEY=
FANVUE_ACCESS_TOKEN=
FANVUE_DRY_RUN=false
FANVUE_SEND_MESSAGE_URL=
FANVUE_SEND_MESSAGE_PATH=/chats/:userUuid/message
FANVUE_WEBHOOK_SECRET=
FANVUE_WEBHOOK_TOLERANCE_SECONDS=300
```

The adapter lives in `src/services/fanvue.ts`. It defaults to Fanvue's documented `POST /chats/:userUuid/message` endpoint and sends `text` with the `X-Fanvue-API-Version` header. If a static `FANVUE_API_KEY` / `FANVUE_ACCESS_TOKEN` is set, it uses that. Otherwise it uses the stored OAuth access token and refreshes it when it is near expiry. If no token is available, it logs the reply instead of sending.

Never expose `SUPABASE_SECRET_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `FANVUE_API_KEY`, `FANVUE_ACCESS_TOKEN`, `FANVUE_TOKEN_ENCRYPTION_KEY`, `OAUTH_CLIENT_SECRET`, `OAUTH_ADMIN_TOKEN`, or `OPENAI_API_KEY` in browser code.

## Local Model Setup

The default local provider is Ollama with `qwen3:14b`. `gpt-oss:20b` was tested first on the Mac mini M4 16GB but timed out during startup, so this project now uses the strongest model that actually launched cleanly in local testing.

Install Ollama:

```bash
brew install ollama
```

Start Ollama:

```bash
ollama serve
```

In a second terminal, download the model:

```bash
npm run ollama:pull
```

If 14B is still too heavy, use the fast fallback:

```bash
npm run ollama:pull:fallback
```

Then set:

```bash
OLLAMA_MODEL=qwen3:8b
```

The 8B model is less capable, but it is much more comfortable on 16GB machines and still strong enough for short persona chat.

Only one main model needs to stay installed. Check local models with:

```bash
ollama list
```

Remove old models with:

```bash
ollama rm model-name:tag
```

## Supabase Table

Run this SQL in Supabase:

```sql
create table if not exists public.fan_memory (
  fanvue_user_id text primary key,
  display_name text,
  last_messages text not null default '',
  known_preferences text not null default '',
  tone_preference text not null default 'casual',
  spend_level text not null default 'unknown'
    check (spend_level in ('unknown', 'low', 'medium', 'high')),
  last_interaction_at timestamptz,
  notes text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  last_channel text,
  message_count bigint not null default 0
);

alter table public.fan_memory enable row level security;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists set_fan_memory_updated_at on public.fan_memory;

create trigger set_fan_memory_updated_at
before update on public.fan_memory
for each row
execute function public.set_updated_at();
```

**Existing projects:** run `supabase_memory_upgrade.sql` in the SQL editor to add `last_channel` / `message_count`, fix `set_updated_at` search path, and refresh RPCs (`fanvue_get_memory`, `fanvue_upsert_memory`, plus new `fanvue_delete_memory` for clearing rows when using publishable key + `SUPABASE_BACKEND_RPC_SECRET`).

This backend prefers a server-side Supabase secret/service-role key. If you only have a publishable/anon key, set `SUPABASE_PUBLISHABLE_KEY` and `SUPABASE_BACKEND_RPC_SECRET`; the installed Supabase RPC functions check that backend-only secret before reading or writing Fanvue data. Browser clients still should not receive `SUPABASE_BACKEND_RPC_SECRET`.

## Fanvue OAuth

Fanvue documents OAuth 2.0 with required PKCE. The local implementation follows the official authorization-code flow:

1. `GET /api/oauth/start` creates a PKCE verifier/challenge, stores the verifier in a signed HttpOnly cookie, and redirects to Fanvue.
2. Fanvue redirects back to `GET /api/oauth/callback?code=...&state=...`.
3. The backend validates `state`, exchanges the code at `OAUTH_TOKEN_URL`, stores the access token and encrypted refresh token, and returns non-secret connection metadata.
4. `src/services/fanvue.ts` uses the stored OAuth token for sends when no static `FANVUE_ACCESS_TOKEN` or `FANVUE_API_KEY` is configured.

The default endpoints match Fanvue's public docs:

- Authorization: `https://auth.fanvue.com/oauth2/auth`
- Token exchange / refresh: `https://auth.fanvue.com/oauth2/token`
- API base: `https://api.fanvue.com`

Keep `OAUTH_AUTHORIZATION_URL` and `OAUTH_TOKEN_URL` configurable until you confirm the exact endpoints shown in your Fanvue Developer Area app. Fanvue's docs also show refresh tokens requested with `openid offline_access offline read:self`; this backend adds `read:chat write:chat` for chat automation. The same scopes must be allowed on the Fanvue OAuth app.

Create the OAuth token table in Supabase:

```sql
create table if not exists public.fanvue_oauth_tokens (
  owner_id text primary key,
  access_token text not null,
  refresh_token_encrypted text not null,
  expires_at timestamptz,
  scope text,
  token_type text not null default 'Bearer',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.fanvue_oauth_tokens enable row level security;

drop trigger if exists set_fanvue_oauth_tokens_updated_at on public.fanvue_oauth_tokens;

create trigger set_fanvue_oauth_tokens_updated_at
before update on public.fanvue_oauth_tokens
for each row
execute function public.set_updated_at();
```

`FANVUE_TOKEN_ENCRYPTION_KEY` is required in production. Without Supabase credentials, tokens are kept in memory for local development only and are lost on restart.

## API Endpoints

`GET /health`

Returns service health.

`GET /api/oauth/start`

Starts Fanvue OAuth and redirects the browser to Fanvue.

`GET /api/oauth/callback`

Receives Fanvue's OAuth callback and stores the token set.

`GET /api/oauth/status`

Returns whether a Fanvue OAuth token is stored, without exposing token values.

`POST /api/oauth/refresh`

Manually refreshes the stored token. In production, set `OAUTH_ADMIN_TOKEN` and send it as `X-OAuth-Admin-Token`.

`GET /admin/content`

Lists active paid-content catalog items. Requires `X-OAuth-Admin-Token` when `OAUTH_ADMIN_TOKEN` is set.

`POST /admin/content`

Creates a paid-content catalog item with Fanvue media UUIDs, a short teaser, tags, and a price in cents. Requires `X-OAuth-Admin-Token` when `OAUTH_ADMIN_TOKEN` is set.

`POST /webhooks/fanvue`

Accepts both the local mocked event shape:

```json
{
  "type": "message.received",
  "chat_id": "chat_123",
  "fan": {
    "id": "fan_123",
    "display_name": "Alex"
  },
  "message": {
    "id": "msg_123",
    "text": "hey what are you doing"
  }
}
```

And Fanvue's documented Message Received webhook payload:

```json
{
  "message": {
    "uuid": "2f7c5e8a-6d36-4e3a-98d9-9f1b3b0a1a10",
    "text": "Hey! Is this still available?",
    "hasMedia": false,
    "createdAt": "2025-11-06T10:32:48.100Z"
  },
  "messageUuid": "2f7c5e8a-6d36-4e3a-98d9-9f1b3b0a1a10",
  "sender": {
    "uuid": "5939ae62-3eb5-4433-954f-f78c7b4282f3",
    "handle": "test-user",
    "displayName": "Test User",
    "avatarUrl": "https://via.placeholder.com/150"
  },
  "recipientUuid": "f4b2a184-2b4a-4a04-9b70-3c0e0a1caa12",
  "timestamp": "2025-11-06T10:32:49.880Z"
}
```

`POST /test/message`

Convenience local endpoint used by `npm run test:webhook`.

## Safety

The safety layer runs before generation and before sending. It blocks minors/underage content, real-person impersonation, non-consensual/deepfake-style requests, illegal requests, and generated replies that claim Vanessa is a real unassisted human. Blocked messages receive a short boundary reply and unsafe text is redacted from the rolling memory summary.

## LLM Providers

`src/services/llm.ts` exposes:

```ts
generateReply(input: {
  userMessage: string;
  personaPrompt: string;
  memorySummary: string;
}): Promise<string>
```

Implemented:

- `ollama` / `local`: local Ollama chat API. Default model: `qwen3:14b`.
- `openai`: OpenAI SDK with the Responses API.
- `mock`: local fallback for development without secrets.

Placeholders:

- `hermes`: currently aliases the local Ollama provider. Point `OLLAMA_MODEL` at your Hermes model if you serve one through Ollama.
- `openrouter`: intended for an OpenRouter-compatible provider.

## Fanvue Integration Notes

The pasted Fanvue starter uses OAuth variables such as `OAUTH_CLIENT_ID`, `OAUTH_CLIENT_SECRET`, `OAUTH_SCOPES`, `OAUTH_REDIRECT_URI`, and `API_BASE_URL=https://api.fanvue.com`. Fanvue API calls use OAuth bearer tokens. Keep using official Fanvue Developer Area credentials and official webhook/API docs. Do not add scraping or browser automation.

## Tailscale Funnel (public HTTPS → localhost)

Vendor webhooks (Telegram Bot API, WhatsApp Cloud API, Fanvue) need a **stable HTTPS URL** that reaches this Mac. [Tailscale Funnel](https://tailscale.com/kb/1247/funnel-serve-use-cases) proxies `https://<your-node>.<tailnet>.ts.net` to a local port (default **3000**).

1. In the [Tailscale admin console](https://login.tailscale.com/admin/acls), ensure your tailnet allows **Funnel** for this node (see [Funnel requirements](https://tailscale.com/docs/features/tailscale-funnel)).
2. Start the backend so `/health` responds on `PORT` (from `.env`, default `3000`).
3. From the project root:

```bash
npm run tailscale:funnel
npm run tailscale:status
```

Set `PUBLIC_BASE_URL` (and OAuth redirect, webhook URLs in third-party dashboards) to your Funnel hostname, for example `https://fanvue-ai-mac.tailf8c0af.ts.net`. To clear Funnel routing: `npm run tailscale:funnel:reset`.

On **macOS**, if you see **`tailscaled.socket: no such file or directory`**:

1. **Do not mix** the Homebrew **`tailscale`** CLI with a **GUI Tailscale** (App Store or Standalone) unless you know what you’re doing — they often talk to **different daemons**. Prefer the app’s CLI: the npm scripts use Spotlight to find **`io.tailscale.ipn.macsys`** (Standalone) or **`io.tailscale.ipn.macos`** (App Store) and run **`…/Tailscale.app/Contents/MacOS/Tailscale`**. You can force it: **`TAILSCALE_BIN=/path/to/Contents/MacOS/Tailscale`**.
2. **Find your app** if it is not under `/Applications`:  
   `mdfind "kMDItemCFBundleIdentifier == 'io.tailscale.ipn.macsys' || kMDItemCFBundleIdentifier == 'io.tailscale.ipn.macos'"`  
   then set **`TAILSCALE_BIN`** to that bundle’s **`Contents/MacOS/Tailscale`**.
3. **Funnel needs the backend listening** before it is useful: **`curl -sS http://127.0.0.1:3000/health`** should return JSON.
4. If you only use **Telegram user-account (MTProto) mode**, you **do not need Funnel** for those DMs.

### Telegram: random photos (`final_dataset`) and a “public” bot

Bot replies and **user-account (GramJS)** replies can send a **random local image** per message, with the reply text as the **photo caption**. Set `TELEGRAM_REPLY_WITH_PHOTO=true` (default in `.env.example`) and keep images under `final_dataset/` next to the app, or set `TELEGRAM_PHOTO_DATASET_DIR` to an absolute path. That folder stays **gitignored**; copy it onto any server that runs the backend.

**Share the bot:** send people `https://t.me/<your_bot_username>` (from BotFather → your bot). **Groups:** in BotFather → *Bot Settings* → *Group Privacy*, **disable** privacy if you want the bot to read ordinary group messages (not only `/commands`). **GitHub:** make the repository public under *Settings → General → Danger zone*, or run `gh repo edit --visibility public`.

For a long-lived session you can run the same `tailscale funnel --bg 3000` line inside `screen` (for example a session named `tailscale-fanvue`).

## WhatsApp Integration

This backend also supports the official Meta WhatsApp Cloud API. It does not use WhatsApp Web, scraping, browser automation, or unofficial WhatsApp clients.

Live webhook callback URL:

```text
https://fanvue-ai-mac.tailf8c0af.ts.net/webhooks/whatsapp
```

Current verify token is in `.env` as `WHATSAPP_VERIFY_TOKEN`.

Set these values after creating a Meta app and WhatsApp Cloud API phone number:

```bash
WHATSAPP_ACCESS_TOKEN=your_meta_whatsapp_token
WHATSAPP_PHONE_NUMBER_ID=your_meta_phone_number_id
WHATSAPP_APP_SECRET=your_meta_app_secret
WHATSAPP_GRAPH_VERSION=v25.0
WHATSAPP_DRY_RUN=false
WHATSAPP_SKIP_WEBHOOK_SIGNATURE=false
```

Meta setup path:

1. Open [Meta for Developers](https://developers.facebook.com/apps/).
2. Create or open an app.
3. Add the **WhatsApp** product.
4. In WhatsApp API Setup, copy the **Phone number ID** into `WHATSAPP_PHONE_NUMBER_ID`.
5. Generate/copy a system user or temporary access token into `WHATSAPP_ACCESS_TOKEN`.
6. In App Settings, copy the app secret into `WHATSAPP_APP_SECRET`.
7. In Webhooks, subscribe to the WhatsApp Business Account `messages` field.
8. Use the callback URL above and the `.env` verify token.

Local test:

```bash
curl -X POST http://localhost:3000/test/whatsapp \
  -H "Content-Type: application/json" \
  -d '{"from":"15555550123","displayName":"Alex","text":"hii we talked on instagram"}'
```

## Telegram User Account Mode

**Use this when you want fans to see messages from your real Telegram account** (your personal profile / “you” in the chat), **not** from a `@SomethingBot`. Outbound DMs are sent with the same logged-in user you authorize in the login script below. Telegram does not expose your raw phone number in the chat UI to the other person; they see your Telegram name and @username like any normal DM.

This uses Telegram’s official **MTProto user API** (GramJS). It is separate from the **Bot API** (`TELEGRAM_BOT_TOKEN` + webhooks). Fans must write to **your user** (private chat with your account). Messages sent to a bot will still be handled by the bot path, not this mode.

Keep it conservative: the code only responds to inbound **private** messages, ignores groups/channels, and waits before replying (`TELEGRAM_USER_REPLY_DELAY_MS`).

Get your API credentials:

1. Open [my.telegram.org](https://my.telegram.org).
2. Log in with your Telegram phone number.
3. Click **API development tools**.
4. Create an app.
5. Copy `api_id` into `TELEGRAM_API_ID`.
6. Copy `api_hash` into `TELEGRAM_API_HASH`.

Then run:

```bash
npm run telegram:user:login
```

Enter your Telegram phone number, login code, and 2FA password if Telegram asks. The script saves `TELEGRAM_USER_SESSION` to `.env`.

Finally set:

```bash
TELEGRAM_USER_ENABLED=true
```

Restart the backend. The user account responder will start alongside Fanvue and Telegram Bot mode.

Exact Fanvue setup:

1. Open the Fanvue Developer Area and create an app.
2. Copy the app's Client ID into `OAUTH_CLIENT_ID`.
3. Copy the app's Client Secret into `OAUTH_CLIENT_SECRET`.
4. Configure the redirect URI exactly as `https://YOUR_DOMAIN/api/oauth/callback`. For local development, use an HTTPS local proxy/tunnel and set that exact HTTPS callback URL.
5. Configure scopes to include `read:self`, `read:chat`, and `write:chat`. The backend requests `openid offline_access offline read:self read:chat write:chat`.
6. Configure the Message Received webhook pointing to `https://YOUR_DOMAIN/webhooks/fanvue`.
7. Copy the webhook signing secret into `FANVUE_WEBHOOK_SECRET` if Fanvue gives one.
8. Deploy/start the backend, then visit `https://YOUR_DOMAIN/api/oauth/start` once to authorize your Fanvue creator account.

For auto-replies, your Fanvue app needs `read:chat` for message webhooks and `write:chat` for replies. If Fanvue enables purchase/tip scopes in your app later, the webhook handlers are already in code, but do not add unsupported scopes or OAuth will return `invalid_scope`.

For a quick local test, `FANVUE_ACCESS_TOKEN` can be pasted into `.env`. For production, leave the static token empty, visit `/api/oauth/start`, complete the Fanvue consent flow, and let the backend refresh the stored token automatically.

## Paid Content Offers

The default monetization flow is now custom-request first:

1. Normal chat runs first.
2. After a few warm exchanges, Vanessa may casually ask whether the fan wants something custom.
3. If the fan asks for something special/custom, Vanessa asks for the vibe/details.
4. Once details are collected, the backend emails/logs the request for the creator to fulfill manually.
5. You can then make/send the custom content yourself through Fanvue.

Premade paid catalog sends are disabled by default with `PAID_CATALOG_ENABLED=false`. If you later want automated premade locked-media sends, Fanvue's chat message endpoint supports `text`, `mediaUuids`, and `price` on `POST /chats/:userUuid/message`.

Custom requests are stored in `data/customRequests.json`. Configure SMTP to receive real emails:

```bash
CREATOR_EMAIL_TO=you@example.com
CREATOR_EMAIL_FROM=Vanessa Bot <bot@example.com>
SMTP_HOST=smtp.example.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=bot@example.com
SMTP_PASS=your_smtp_password
```

If SMTP is not configured, the backend logs the email payload locally so the bot keeps running.

Optional premade catalog item, only if `PAID_CATALOG_ENABLED=true`:

```bash
curl -X POST https://fanvue-ai-mac.tailf8c0af.ts.net/admin/content \
  -H "Content-Type: application/json" \
  -H "X-OAuth-Admin-Token: $OAUTH_ADMIN_TOKEN" \
  -d '{
    "title": "starter locked set",
    "description": "A short exclusive photo set for warm chats.",
    "teaserText": "omg yes, I picked a cute locked set for you lol. unlock it and tell me which one you liked best?",
    "mediaUuids": ["PASTE_FANVUE_MEDIA_UUID_HERE"],
    "priceCents": 500,
    "tags": ["exclusive"],
    "status": "active"
  }'
```

List active catalog items:

```bash
curl https://fanvue-ai-mac.tailf8c0af.ts.net/admin/content \
  -H "X-OAuth-Admin-Token: $OAUTH_ADMIN_TOKEN"
```

Use `FANVUE_DRY_RUN=true` when testing catalog behavior without sending real Fanvue messages. Keep all catalog media creator-owned, adult, consensual, and compliant with Fanvue rules.

## Production

Railway, Render, or Fly.io are the simplest fits for this long-running Express server. Vercel can work if you adapt the Express app into serverless route handlers and Fanvue webhook timeouts are compatible.

Before production, set real environment variables, configure the official Fanvue webhook URL as `https://YOUR_DOMAIN/webhooks/fanvue`, enable Fanvue webhook signature verification if provided, and run:

```bash
npm run build
npm start
```
