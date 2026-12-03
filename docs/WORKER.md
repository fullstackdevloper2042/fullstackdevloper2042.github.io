# Ask Ankit AI gateway (Phase 4B): Cloudflare Worker + browser integration

Status: implemented and tested locally. **Not deployed.** The browser ships in local-only mode (`apiUrl` is empty), so the live site would behave exactly as before until you approve deployment and set the URL.

```
Browser (https://ankit-purohit.in)
  -> POST /api/chat            Cloudflare Worker (backend/worker/)
       origin allow-list, JSON-only, 4 KB limit, validation, rate limits, adds the shared secret
  -> POST <Apps Script /exec>  Apps Script Web App (backend/apps-script/)  -> private Google Sheet
```

## 1. Deployment steps

The exact, current checklist (account setup, secrets, verification commands, costs, rollback) is in **[docs/DEPLOYMENT.md](DEPLOYMENT.md)**; the summary below is superseded by it where they differ.

| # | You do | Notes |
|---|---|---|
| 1 | Create a free Cloudflare account (no card needed) and, in a terminal, `cd backend/worker && npm install` then `npx wrangler login` | Workers Free plan only. |
| 2 | `npx wrangler secret put APPS_SCRIPT_URL` and paste the Web App `/exec` URL | Stored encrypted at Cloudflare. Never in git. |
| 3 | `npx wrangler secret put WORKER_SHARED_SECRET` and paste the **same** value you put in the Apps Script property | Never share it in chat. |
| 4 | Ask me to proceed, then `npx wrangler deploy`, or run it yourself | Prints the `https://ask-ankit-ai.<account>.workers.dev` URL. |
| 5 | Check `https://ask-ankit-ai.<account>.workers.dev/health` returns `{"ok":true}` | No data involved. |
| 6 | Tell me the Worker URL; I set `apiUrl` in [chatbot/config.js](../chatbot/config.js) to `<url>/api/chat`, you review the diff, then commit and push | This is the step that turns server mode on for visitors. |

Rollback: set `apiUrl` back to `''` and push (visitors immediately return to local-only), or `npx wrangler delete`.

I will not run `wrangler login/deploy`, push, or edit the live site without your explicit go-ahead.

## 2. What the Worker enforces

- **Origin:** only `https://ankit-purohit.in` (exact match; `www`, `http`, look-alikes and a missing Origin are refused with 403). Change it only via the `ALLOWED_ORIGINS` variable. This is hygiene, not authentication: non-browser clients can fake headers, so the real controls are the secret, validation and rate limits.
- **Method and type:** POST (plus the CORS preflight) with `Content-Type: application/json`.
- **Size and shape:** body at most 4096 bytes; only whitelisted fields per action are forwarded (anything else, including a client-sent `secret`, `context`, `role` or `provider`, is dropped). Message 1 to 500 characters.
- **Secret:** added server-side from the `WORKER_SHARED_SECRET` secret. Never returned, never logged.
- **Upstream safety:** the Apps Script URL must be `https://script.google.com/...`; redirects are followed manually and only to `script.google.com` / `script.googleusercontent.com`; 12 s timeout; responses over 256 KB or non-JSON are rejected.
- **Responses:** rebuilt from known fields only; upstream error text is never forwarded; Apps Script authentication or configuration errors are reported as a generic 502.
- **Rate limits (no IP used):** 20 requests per minute per anonymous session and 120 per minute for the whole origin, in memory per Worker isolate (best effort). Cloudflare Rate Limiting bindings are **not enabled**: Cloudflare's documentation does not state plan availability (see docs/DEPLOYMENT.md §7). Apps Script adds its own per-session and global caps.
- **Privacy:** nothing is logged except short error codes; `[observability]` is disabled in `wrangler.toml`; IP address, user agent and request bodies are never read or stored by this code. (Cloudflare itself necessarily handles IP addresses to carry the traffic.)

Responses are always JSON: `{ok:true,...}` or `{ok:false, fallback, error:{code,message}}`, with real HTTP statuses (400, 403, 404, 409, 413, 415, 429 with `Retry-After`, 502, 503, 504).

## 3. Browser behaviour

- **Local mode** (`apiUrl` empty, the shipped default): FAQ answers only; nothing sent or stored; footer says so.
- **Server mode is opt-in.** When `apiUrl` is set, the chat still starts in local mode. A consent request appears when the chat opens, with the full privacy notice, links to Cloudflare's and Google's privacy policies, and a button **"I understand, save my chats"**. Until it is pressed the chat sends nothing to any server (no history lookup, no messages, no anonymous id) and the FAQ works fully. A "Save my chats…" button in the footer brings the request back.
- **The notice discloses:** saving is optional; messages go through Cloudflare and are stored in a private Google Sheet owned by Ankit for up to 90 days; Cloudflare processes request metadata including the visitor's IP address to deliver the traffic, while this app does not store the IP; a random anonymous ID and the visitor's choice are kept in the browser; Delete removes chats from the spreadsheet and stops saving, but Google may keep earlier versions of the spreadsheet for a while; anonymous counts and ratings are kept. Bump `ACK_VERSION` in `chatbot.js` when the notice changes materially: everyone is then asked again.
- After consent: an anonymous random id is created at the first save and kept in `localStorage`; each question goes to the Worker; the answer still comes from the local FAQ engine (AI is off) and is recorded with provider `faq`. Messages sent before consent are never saved. The browser never sends conversation history; the server builds the six-message context itself.
- **Fallback:** any network error, timeout, 4xx/5xx, invalid response or rate limit makes the chat answer from the built-in FAQ, shows a one-time "this chat isn't being saved" note, and pauses server calls for 60 s (or the `Retry-After`).
- **History:** with consent remembered, reopening the page restores the visitor's latest saved conversation.
- **Clear** starts a fresh conversation (the old one stays until Delete or retention). **Delete** (two-step confirm) erases all of the visitor's saved messages, blanks feedback comments, blanks the session id on the leftover conversation rows, **forgets the anonymous id and withdraws consent**; the chat then sends nothing until consent is given again, and a new id is used. Delete stays available to anyone who still holds an id, even if the notice version changed.
- Replies and restored history are rendered as text only (no HTML).

## 4. Local development

```
cd backend/worker
cp .dev.vars.example .dev.vars      # throwaway values only; git-ignored
npx wrangler dev --local            # http://localhost:8787
```
Set `apiUrl` in `chatbot/config.js` to `http://localhost:8787/api/chat` (plain http is accepted only for localhost) and add your local origin to `ALLOWED_ORIGINS` in `.dev.vars`. Do not commit that change.

## 5. Tests

```
node tests/faq.test.js            # local FAQ engine
node tests/backend.test.js        # Apps Script backend on a mock of Sheets/Lock/Cache
node tests/worker.test.mjs        # Worker gateway (stubbed upstream)
node tests/integration.test.mjs   # real Worker in front of the real Apps Script code
```
Browser end-to-end and real-runtime (workerd) checks need Playwright and Wrangler and are not part of the repo (no dependencies are added to the site).

## 6. Known limits

- The in-memory limiter is per isolate; a determined client can rotate session ids, which the 120/min origin-wide cap and Apps Script's daily caps bound but do not eliminate. A shared limiter (the Cloudflare binding, once plan support is confirmed, or a Durable Object) would be stronger and needs your approval.
- Restored history shows saved text only (links and suggestion chips from earlier answers are not stored).
- Free-tier quotas and behaviour of Cloudflare, Apps Script and Sheets can change; check before launch.
