# Ask Ankit AI: deployment checklist (Cloudflare Worker + live site)

**Nothing here has been done.** No Cloudflare account, no Worker, no secret, no production change. Every step below that touches an account or production needs your explicit approval first. Items marked **[you]** are done by you in your own accounts; **[ask me]** are things I do locally once you approve.

Facts below come from Cloudflare's and Google's documentation as read on 2026-12-03. Where the documentation did not say something, it is marked **UNVERIFIED** rather than assumed.

## 0. Before anything else: update Apps Script (one change since you deployed it)

`backend/apps-script/Database.gs` changed after your 4A deployment: **Delete now also blanks the `session_id` of the deleted conversation's row**, so the leftover row can no longer be linked to a visitor.

- [ ] **[you]** Open your Apps Script project, replace the contents of `Database.gs` with the repo version.
- [ ] **[you]** Run `selfTest` (expect `SELF TEST PASSED`).
- [ ] **[you]** Deploy → Manage deployments → pencil icon on your Web app deployment → Version: **New version** → Deploy. The `/exec` URL stays the same. (Creating a brand-new deployment instead would give a different URL.)

## 1. What has been verified locally (all green before this checklist)

| Area | How | Result |
|---|---|---|
| FAQ engine | `node tests/faq.test.js` | 83 pass |
| Apps Script backend (mock Sheets) | `node tests/backend.test.js` | 76 pass, 12/12 mutations caught |
| Worker (stubbed upstream) | `node tests/worker.test.mjs` | 33 pass |
| Worker + real Apps Script code | `node tests/integration.test.mjs` | 15 pass |
| Real Cloudflare runtime (workerd) | `wrangler dev --local` + mock Apps Script | 27 pass (CORS, 403, 413, 415, 400, 429, 502, 504, redirect refusal, malformed/HTML/500/refused upstream) |
| Browser end to end (real CORS) | Chrome, WebKit, Firefox | see final report |
| Config + bundle | `wrangler deploy --dry-run` | valid, 14.5 KiB |

## 2. Cloudflare account setup (exact steps, after you approve)

1. **[you]** Sign up at https://dash.cloudflare.com/sign-up/workers-and-pages with an email and password and verify the email.
   - Cloudflare's getting-started guide does not say whether a payment method is required. **UNVERIFIED.** If any screen asks you to add a card or pick a paid plan, **stop and tell me**; do not add one. You want the **Workers Free** plan.
2. **[you]** In a terminal: `cd backend/worker && npm install` (installs Wrangler locally from `package.json`; requires Node 18+; you have Node 24).
3. **[you]** `npx wrangler login`. A browser tab opens; authorize Wrangler for your Cloudflare account.
4. **[you or ask me]** **First deploy before setting secrets:** `npx wrangler deploy`.
   - Wrangler will prompt you to register a **workers.dev subdomain** the first time (documented behaviour). Choose a name; the Worker will be `https://ask-ankit-ai.<your-subdomain>.workers.dev`. That URL is public by nature (it goes in the website's config).
   - Why this order: the docs do not say what `wrangler secret put` does for a Worker that does not exist yet (**UNVERIFIED**), so deploy first. With no secrets the Worker **fails closed**: `/health` returns `{"ok":true}` and `/api/chat` returns 503 `NOT_CONFIGURED`; nothing is forwarded anywhere.
5. **[you]** Set the two secrets (each command prompts you to paste the value; it is not echoed and not stored in any file):
   - `npx wrangler secret put APPS_SCRIPT_URL` → paste the Web app `/exec` URL (Apps Script → Deploy → Manage deployments → copy "Web app" URL).
   - `npx wrangler secret put WORKER_SHARED_SECRET` → paste the **same** value as the `WORKER_SHARED_SECRET` Script Property.
   - Per the documentation each `secret put` creates a new Worker version and deploys it immediately.
   - **Never paste either value into chat, a commit, an issue, or `wrangler.toml`.**
6. **[you]** Verify (replace `<worker>` with your URL). Expected results in brackets:
   ```
   curl -s https://<worker>/health                                   # {"ok":true}
   curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<worker>/api/chat \
     -H 'Content-Type: application/json' -d '{"action":"history","sessionId":"deploy-check-0001"}'      # 403 (no Origin header)
   curl -s -o /dev/null -w "%{http_code}\n" -X POST https://<worker>/api/chat -H 'Origin: https://evil.example' \
     -H 'Content-Type: application/json' -d '{"action":"history","sessionId":"deploy-check-0001"}'      # 403
   curl -s -X POST https://<worker>/api/chat -H 'Origin: https://ankit-purohit.in' \
     -H 'Content-Type: application/json' -d '{"action":"history","sessionId":"deploy-check-0001"}'      # {"ok":true,"conversationId":null,"messages":[]}
   ```
   The last call is read-only and proves Worker → Apps Script → Sheet works with the real secret. (`curl` can fake an Origin; that is why Origin is only a hygiene check and the secret/validation/limits are the real controls.)
7. Rotation, if a secret ever leaks: generate a new random value, update the Apps Script property **and** run `wrangler secret put WORKER_SHARED_SECRET` again. If the `/exec` URL leaks, create a new Apps Script deployment and `wrangler secret put APPS_SCRIPT_URL`.

## 3. Secrets and configuration inventory

| Name | Where it lives | Secret? | Set by |
|---|---|---|---|
| `APPS_SCRIPT_URL` | Cloudflare Worker secret | Yes | you (`wrangler secret put`) |
| `WORKER_SHARED_SECRET` | Cloudflare Worker secret **and** Apps Script Script Property | Yes | you, both places, same value |
| `SPREADSHEET_ID` | Apps Script Script Property only | Yes | already done |
| `ALLOWED_ORIGINS` = `https://ankit-purohit.in` | `wrangler.toml` `[vars]` | No (public) | in repo |
| `apiUrl` (Worker URL) | `chatbot/config.js` | No (public by nature) | me, after you approve |
| `ACTIVE_AI_PROVIDER`, `GEMINI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `ALLOW_PAID_PROVIDERS` | **leave unset** | n/a | Gemini and paid providers stay disabled |

Nothing secret is in GitHub or in browser code (a repo-wide scan runs inside `tests/worker.test.mjs`). `.dev.vars` is git-ignored.

## 4. Optional rehearsal with the real backend, before touching production

Run the Worker locally against your real Apps Script and Sheet without deploying or changing production config:

1. **[you]** `cd backend/worker && cp .dev.vars.example .dev.vars` and fill in the real `APPS_SCRIPT_URL` and `WORKER_SHARED_SECRET` (file is git-ignored). Add `ALLOWED_ORIGINS=http://localhost:8766` in the same file.
2. **[you]** `npx wrangler dev --local`, then serve the site (`python3 -m http.server 8766` in the repo root) with `apiUrl` temporarily set to `http://localhost:8787/api/chat` (do not commit it).
3. Chat, accept the notice, check rows appear in your Sheet, press Delete, check they are gone.

This is the only way to test the real Sheet end to end before launch, because the deployed Worker intentionally accepts only `https://ankit-purohit.in`.

## 5. Going live (needs your separate explicit approval)

1. **[ask me]** Set `apiUrl` in `chatbot/config.js` to `https://<worker>/api/chat`; you review the diff.
2. **[you]** Commit and push (GitHub Pages publishes). The visitor experience: the chat opens in local mode; saving only starts after "I understand, save my chats".
3. **[you]** Live smoke test on https://ankit-purohit.in: open chat → notice and button visible → ask a question (check your Sheet shows **no** new row) → accept → ask → row appears → Delete → rows gone, `session_id` blank on the tombstone.
4. Rollback options (fastest first): set `apiUrl` to `''` and push (everyone returns to local-only); `npx wrangler delete`; rotate the secret; disable the Apps Script deployment.

## 6. Expected costs

| Item | Cost | Basis |
|---|---|---|
| Cloudflare Workers **Free** plan | ₹0 | Pricing page lists Free usage as included: **100,000 requests/day**, **10 ms CPU per request**, 50 subrequests per request. This app uses at most about 3 subrequests per chat message. |
| What happens at the daily limit | Chat keeps working | Cloudflare returns its Error 1027 page once 100,000/day is exceeded (resets midnight UTC); the browser treats that as a failure and answers from the local FAQ. |
| `workers.dev` subdomain | **UNVERIFIED** | The two pricing/limits pages do not mention it. |
| Credit card needed | **UNVERIFIED** | Not stated in the guides read. If asked for one, stop. |
| Cloudflare Rate Limiting binding | **UNVERIFIED** | Its documentation page states neither plan availability nor price. **Not enabled**, per your rule. |
| Workers Paid plan | $5 USD/month minimum | Optional. Nothing in this code or setup upgrades anything; do not add a payment method. |
| Workers Logs (new pricing from 2026-12-01) | n/a | `[observability] enabled = false`. |
| Apps Script + Google Sheets | ₹0 | Personal Google account within Google's free quotas (not re-checked today; quotas can change). |
| Gemini / OpenAI / Claude | ₹0 | Disabled; paid providers additionally blocked in code. |
| Domain `ankit-purohit.in` | unchanged | Already yours; not touched. |

**Expected recurring cost: ₹0.** The only way this app can cost money is if you manually upgrade a Cloudflare plan.

## 7. Rate-limit bindings: decision recorded

You asked to enable them only if the plan supports them. Cloudflare's documentation does not state plan availability, so they are **not enabled**. The shipped safeguards are: per-isolate in-memory limiter (20/min per session, 120/min per origin), Apps Script's own per-session and global caps, and the Worker-wide Free-plan request ceiling. The `wrangler.toml` block uses the corrected `[[ratelimits]]` syntax (needs Wrangler 4.36+), is commented out, and was verified locally on workerd (the binding limits correctly) and by `wrangler deploy --dry-run`. To enable later, uncomment it and redeploy; if Cloudflare rejects it for your plan the deploy fails with a clear error and nothing changes. Note the binding is per Cloudflare location and eventually consistent, not a strict global limit.

## 8. Things I cannot promise (read before approving)

- **"Delete" removes chats from the live spreadsheet, not necessarily from Google's version history.** Google's help page says owners on personal accounts can delete version history (permanent, and it does not remove versions you have **named**), but it does not say whether Apps Script edits create versions, how long versions are kept, or whether earlier content stays recoverable. The notice therefore says Google may keep earlier versions. **Recommendation [you]:** never name versions, and after testing use File → Version history → See version history → ⋮ → Delete history (personal accounts only; permanent).
- Cloudflare necessarily processes visitor IP addresses to carry traffic. The notice says so. This application's code never reads or stores IP addresses.
- Real Safari, real phones, and screen readers were not tested; Playwright's WebKit and emulation were.
- The Cloudflare account, free-plan eligibility and workers.dev registration have not been exercised.
