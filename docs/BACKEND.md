# Ask Ankit AI backend (Phase 4A): Apps Script + Google Sheets

Cost: ₹0. Status: code and tests complete locally. **Nothing is deployed, no Google/Cloudflare resource exists yet, AI is off.**

## 1. What I need from you (manual setup, about 15 minutes)

I never need your Google password, the shared secret, the Sheet ID or any API key. You paste those into Google's own settings screens. I only need the final web-app URL later (Phase 4B).

| # | You do | Why |
|---|---|---|
| 1 | Sign in to the Google account that will own the data (your call which one). | The Sheet and the script both live there. |
| 2 | Create an **empty** Google Sheet at https://sheets.new named `Ask Ankit AI DB`. Leave sharing as **Restricted**. Copy the ID from the URL (`/d/<ID>/edit`). | Private database. The script creates the 4 tabs and headers itself (step 6). |
| 3 | Go to https://script.google.com, **New project**, name it `Ask Ankit AI`. Create one file per `.gs` in [backend/apps-script/](../backend/apps-script/) (Code, Database, AIProvider, GeminiProvider, OpenAIProvider, ClaudeProvider, Security, Setup) and paste the contents. Delete the default `Code.gs` content first. | The backend. |
| 4 | Project Settings → tick **Show "appsscript.json" manifest file**, then replace its contents with [appsscript.json](../backend/apps-script/appsscript.json). | UTC timezone, V8, minimal permissions (Sheets and triggers only; no Drive, no external requests). |
| 5 | Project Settings → **Script Properties** → add: `SPREADSHEET_ID` = the ID from step 2, and `WORKER_SHARED_SECRET` = a random value of at least 32 characters (for example run `openssl rand -hex 32` in a terminal). Keep a copy for the Worker in Phase 4B. **Do not add** `GEMINI_API_KEY` or `ACTIVE_AI_PROVIDER` yet. | Secrets stay server-side. Unset provider means AI is off. |
| 6 | In the editor run, in order: `checkConfig` (authorize when Google asks), `setupSheets`, `selfTest`, `installRetentionTrigger`. Open **Execution log** and tell me whether `SELF TEST PASSED` appears. | Verifies the real Sheet end to end and installs the 90/180/365-day cleanup. |
| 7 | **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone**. Copy the `/exec` URL and send it to me when we reach Phase 4B. | "Anyone" is required so the Worker can call it; the shared secret is what protects it. |

I will not do any of this for you or touch your Google account, the Sheets connector, or Cloudflare without a separate approval. You can stop after step 6 and I can review the log before you deploy.

## 2. API contract

One endpoint: `POST <web-app-url>` with `Content-Type: application/json` (the Worker sends `text/plain` or JSON; the body is parsed either way). Apps Script cannot read headers or IP addresses, so the secret is a body field added only by the Cloudflare Worker.

Every response is HTTP 200 JSON. Success: `{"ok":true, ...}`. Failure: `{"ok":false,"fallback":<bool>,"error":{"code","message"}}`. **`fallback:true` means the browser should answer with its local FAQ engine.**

| action | body (besides `secret`) | success response |
|---|---|---|
| `ping` | none | `{ok, version}` (also verifies the Sheet) |
| `message` | `sessionId`, `message` (1 to 500 chars), optional `conversationId` | `{ok, conversationId, fallback, reason}` or with AI `{..., reply, provider, persisted}` |
| `record` | `sessionId`, `conversationId`, `message` (up to 2000): stores an answer the browser made with the FAQ engine | `{ok}` |
| `history` | `sessionId`, optional `conversationId` | `{ok, conversationId, messages:[{role,message,provider,timestamp}]}` (last 50; empty if none) |
| `clear` | `sessionId`, `conversationId` | `{ok, done}`: hides the conversation; data stays until retention or `delete` |
| `delete` | `sessionId`, optional `conversationId` (omit = all of this visitor's conversations) | `{ok, done, deletedMessages}` (erases content and unlinks the session id) |
| `feedback` | `sessionId`, `conversationId`, `rating` (1 or -1), optional `comment` (up to 300) | `{ok}` |

`sessionId` and `conversationId` match `[A-Za-z0-9_-]{8,64}`. The browser generates the anonymous `sessionId`; the server issues `conv_<uuid>`.

Error codes: `UNAUTHORIZED`, `NOT_CONFIGURED`, `BAD_REQUEST`, `PAYLOAD_TOO_LARGE` (over 8 KB), `MESSAGE_TOO_LONG`, `NOT_FOUND` (also returned for someone else's conversation), `CONVERSATION_CLOSED`, `CONVERSATION_FULL` (200 messages), `RATE_LIMITED` (has `retryAfterSec`), `LOCK_TIMEOUT`, `SHEETS_UNAVAILABLE`, `SCHEMA_MISMATCH`, `METHOD_NOT_ALLOWED`, `INTERNAL`.

## 3. Behaviour that matters

- **Context:** the AI is given at most the last **6** earlier messages of the same conversation.
- **AI:** `ACTIVE_AI_PROVIDER` unset or `none` means every `message` returns `fallback:true, reason:"ai_disabled"` after saving the visitor's message. Gemini, OpenAI and Claude adapters are inert placeholders in 4A (no network code, no external-request permission). Paid providers also need `ALLOW_PAID_PROVIDERS=true`. There is never an automatic switch between providers.
- **Writes:** all inside `LockService`; one batched write per row set; the lock is not held during an AI call. If the Sheet or lock fails the browser gets `fallback:true`.
- **Analytics** (`total_messages`, `ai_requests`, `faq_requests`, `errors`) never blocks a chat if it fails.
- **Rate limits (per session / global):** 40 per 10 min, 300 per day per session, 3000 per day overall. Best effort: `CacheService` is not atomic. Per-origin and per-client limits belong to the Worker (Phase 4B).
- **Privacy:** no IP, user agent or identity is available to or stored by the script. The log never contains message text. Text beginning `= + - @` is stored with a leading quote so a spreadsheet or CSV export cannot run it; history returns the original text.
- **Retention (approved):** daily trigger removes Messages and Conversations older than 90 days, Feedback 180, Analytics 365. `delete` removes the messages immediately, blanks any feedback comment (the rating stays, anonymous) and blanks the `session_id` of the leftover conversation row (a tombstone with only id, timestamps and status `deleted` until retention removes it), so nothing links it to a visitor. Deleted conversations are then unreachable (`NOT_FOUND`) for their former owner too. Google Sheets version history may still hold earlier revisions; see docs/DEPLOYMENT.md §8.

## 4. Known limits

- The `/exec` URL is publicly reachable. Without the secret nothing is read or written, but junk requests still consume Apps Script's free execution quota, so the Worker must be the only thing that knows the URL. If the URL leaks, redeploy to get a new one and rotate the secret.
- Apps Script and Sheets have free-tier quotas and concurrency limits that Google can change; check current numbers before launch.
- `SCHEMA` and retention constants are duplicated from `backend/schema.json` (Apps Script cannot read repo files); `tests/backend.test.js` fails if they drift.
- GitHub Pages publishes this repository, so `backend/` is public source. It contains no secrets and must never gain any.
