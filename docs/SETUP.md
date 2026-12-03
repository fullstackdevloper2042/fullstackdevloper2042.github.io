# Ask Ankit AI: data model and Google Sheets setup (Phase 2)

Machine-readable schema: [backend/schema.json](../backend/schema.json). Cost: ₹0.

## 1. Data model

| Sheet | Columns (row 1, in this order) |
|---|---|
| Conversations | conversation_id, session_id, started_at, last_activity, status, source |
| Messages | message_id, conversation_id, role, message, provider, timestamp |
| Analytics | date, total_messages, ai_requests, faq_requests, errors |
| Feedback | feedback_id, conversation_id, rating, comment, timestamp |

Rules the backend (Phase 4) will follow:
- **IDs:** `conv_<uuid>`, `msg_<uuid>`, `fb_<uuid>` from `Utilities.getUuid()`. The browser generates the anonymous `session_id` (random UUID in localStorage). No IP address, user agent or name is stored.
- **Timestamps:** ISO-8601 UTC text. Set the timestamp columns to *Plain text* format so Sheets doesn't convert them.
- **Formula injection:** any stored text starting with `= + - @` is prefixed with `'`.
- **Writes:** one batched `setValues` per request, inside `LockService.getScriptLock()`. Messages are appended with `getLastRow()` and never by reading the whole sheet.
- **Lookups:** by conversation or session ID using `TextFinder` on column A/B, or a bounded range read. Full-sheet reads are avoided.
- **Analytics:** one row per UTC date, upserted by finding the date in column A.
- **Delete / Clear:** Clear sets `status=cleared`. Delete removes the Messages rows for that conversation and sets `status=deleted`. Feedback rows are kept in anonymous form.
- **Retention:** a daily time trigger removes rows older than the retention period in `schema.json` (Messages and Conversations 90 days, Feedback 180, Analytics 365).
- **Missing sheets:** if a tab or header is missing, `ensureSheets()` creates it. If the spreadsheet is unreachable, the API returns `{ok:false, fallback:true}` and the browser uses the FAQ engine.

## 2. Manual setup (needs your Google account)

1. Go to https://sheets.new and name it `Ask Ankit AI DB`. Keep sharing as **Restricted** (never "anyone with the link").
2. Create four tabs named exactly `Conversations`, `Messages`, `Analytics`, `Feedback`, and paste each header row from the table above.
3. Select the timestamp columns and set Format → Number → Plain text.
4. Copy the spreadsheet ID from the URL: `https://docs.google.com/spreadsheets/d/<THIS_PART>/edit`.
5. Keep that ID private. It goes only into Apps Script **Script Properties** as `SPREADSHEET_ID` (Phase 4), never into the repo or the HTML.

Optional: I can create the tabs and headers for you through the Google Sheets connector once you share the empty sheet's link or ID. Tell me if you want that.

## 3. Accounts and approvals still needed later

| Phase | You do | Cost |
|---|---|---|
| 4 | Create the Apps Script project, set Script Properties, deploy as Web App (execute as me, access anyone) | ₹0 |
| 5 | Free Cloudflare account, `wrangler login`, set Worker secrets | ₹0 |
| 6 | Gemini API key from Google AI Studio, using a project without billing | ₹0 (rate-limited) |
| any | Approve every commit and push. I won't deploy or change DNS myself. | n/a |

## 4. Privacy notice (shown in the chat UI in Phase 3)
"Chats are stored in a private Google Sheet to improve this assistant and may be processed by Google Gemini. Don't share personal or sensitive information. Use Clear to delete a conversation."
