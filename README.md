# Ankit Purohit: portfolio and "Ask Ankit AI"

Personal portfolio site for Ankit Purohit (backend software engineer), published with GitHub Pages under the custom domain in [CNAME](CNAME), plus an optional chatbot ("Ask Ankit AI").

> **Status:** the site is a static page, readable without JavaScript. The chatbot is **detached**: `index.html` does not load anything from `chatbot/`, so no chat widget appears and nothing is sent to any server. The chatbot code, the Cloudflare Worker and the Apps Script backend are implemented and tested locally, but not integrated; per [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) the Worker has **not** been deployed and no AI provider is enabled. Check your own accounts before assuming otherwise.
>
> **Resume:** the site publishes one externally approved PDF, [Ankit_Purohit_Resume.pdf](Ankit_Purohit_Resume.pdf), behind three "Download Resume" buttons. Ankit Purohit approved that exact one-page file (made in LibreOffice, source filename `Ankit_Purohit_Senior_Backend_Engineer_Resume.pdf`) for public publication on 2026-12-16, and approved its phone-number update on 2026-12-31; its SHA-256 is `4e498fedeb95c1edc6c55986cc55549f0bfbe79b1116a80de1a1bf903a8165d5`. This does **not** approve the canonical draft: [docs/resume/RESUME_DRAFT.md](docs/resume/RESUME_DRAFT.md) stays `DRAFT` and its approval items A1 to A12 and A14 remain unresolved. Held and excluded claims (performance-improvement line, Python/GenAI skills row, fashion marketplace, Socket.IO, BullMQ, metrics) must not be added.
>
> **How the approval is enforced:** `publishedResume` in `docs/resume/resume.draft.json` records the file, source filename, checksum, approver and date. `node scripts/build-resume.mjs --check` and `tests/resume.test.mjs` fail if the PDF is missing or its checksum differs. `scripts/build-resume.mjs --pdf` still refuses to generate a PDF while the draft is unapproved and will not overwrite the approved file. To change the PDF, re-review it and record a new checksum and approval in the same commit.
>
> **Portfolio content (2026-12-17):** the current-role bullets were rewritten from confirmed responsibilities, the page gained a "Demonstrated engineering capabilities" section and **Project 04, a sanitised case study of an independent fashion marketplace project** (private source, never published; the repository name and any code, credentials or data stay off the site). The case study and its architecture diagram are written only from what the project's README, Prisma schema, API modules, tests and Git history show, state the scope limits (work in progress, no production or traffic claims, not every module claimed), and keep self-study AI separate from professional experience.
>
> **Resume v2:** [docs/resume/RESUME_V2_DRAFT.md](docs/resume/RESUME_V2_DRAFT.md) (source `docs/resume/resume.v2.draft.json`) carries that new content. It is a **draft** with its own unresolved items (A15, A16 plus the older ones); no v2 PDF exists, and the published PDF and its SHA-256 approval record are unchanged. `node scripts/build-resume.mjs --check` verifies both review documents and fails if v2 is marked approved before it has its own approval and checksum.

## Architecture

```
Browser (portfolio)
  -> POST /api/chat          Cloudflare Worker      backend/worker/
  -> POST <Web App /exec>    Google Apps Script     backend/apps-script/
  -> private Google Sheet    (data model: backend/schema.json)
```

- **Frontend:** a single static `index.html` (inline CSS and a little JS, no build step). Experience, skills and projects are plain HTML and readable without JavaScript; the only script is the mobile menu toggle. The page was integrated from the "Portfolio Ready Kit", with unconfirmed claims held back (see [docs/resume/RESUME_DRAFT.md](docs/resume/RESUME_DRAFT.md)). The `chatbot/` widget (vanilla JS, FAQ engine) exists in the repository but is detached from the page.
- **Gateway (Worker):** origin allow-list, JSON-only, 4 KB body limit, input validation, best-effort rate limits, adds the shared secret server-side.
- **Backend (Apps Script):** authenticates the Worker, stores conversations in Google Sheets, retention job, optional AI providers (Gemini, OpenAI, Claude adapters are inert placeholders; AI is off by default).

## Repository structure

| Path | Contents |
|---|---|
| `index.html`, `favicon.svg`, `robots.txt`, `sitemap.xml`, `ankit-profile.webp`, `CNAME` | The published site and `Ankit_Purohit_Resume.pdf` (the externally approved resume) |
| `chatbot/` | Detached chatbot: widget (`chatbot.js`, `chatbot.css`), FAQ engine, knowledge base (`kb.json`), public config (`config.js`) |
| `docs/resume/` | Canonical resume draft (`resume.draft.json`) and its review document (`RESUME_DRAFT.md`) |
| `scripts/build-resume.mjs` | Builds the review document and the resume PDF from the draft JSON; refuses to publish until approved; also verifies the approved PDF checksum (`--check`) |
| `backend/worker/` | Cloudflare Worker source, `wrangler.toml`, `.dev.vars.example` |
| `backend/apps-script/` | Apps Script sources and manifest |
| `backend/schema.json` | Sheets data model and retention periods |
| `docs/` | [SETUP](docs/SETUP.md), [BACKEND](docs/BACKEND.md), [WORKER](docs/WORKER.md), [DEPLOYMENT](docs/DEPLOYMENT.md) |
| `tests/` | Dependency-free Node tests and mocks |
| `.github/workflows/ci.yml` | CI: runs the four tests |

## Local setup

Requirements: Node.js 22 or newer for the tests. The site itself needs no install or build.

- **View the site:** serve the repository root with any static server, e.g. `python3 -m http.server 8766`, and open `http://localhost:8766`.
- **Run the Worker locally (optional):**
  ```
  cd backend/worker
  cp .dev.vars.example .dev.vars    # then edit .dev.vars; it is git-ignored
  npm install
  npx wrangler dev --local
  ```
  Details and the safe local-testing procedure are in [docs/WORKER.md](docs/WORKER.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md). Do not commit a changed `apiUrl`.

## Tests

No dependencies are required. Run each from the repository root:

```
node tests/faq.test.js            # FAQ engine and index.html checks
node tests/backend.test.js        # Apps Script code on a mock of Sheets/Lock/Cache
node tests/worker.test.mjs        # Worker gateway with a stubbed upstream
node tests/integration.test.mjs   # Worker in front of the real Apps Script code (mocked Google services)
node tests/site.test.js           # index.html static content, semantics, SEO metadata, JSON-LD
node tests/resume.test.mjs        # resume draft, PDF text extraction, page/resume parity
```

The tests use mocks and local files only and make no network calls. Each exits non-zero on failure. They also run in GitHub Actions on every push and pull request. `site.test.js` and `resume.test.mjs` are static checks: they read the HTML and PDF but do not run a browser.

## Chatbot configuration

The chatbot is **detached** from the page, so the settings below currently have no effect on the live site. Re-attaching it means linking `chatbot/chatbot.css` and the three scripts (`config.js`, `faq-engine.js`, `chatbot.js`) from `index.html` again; that has not been done and is a separate decision. [docs/WORKER.md](docs/WORKER.md) and [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) describe the integrated behaviour and assume that step.

[chatbot/config.js](chatbot/config.js) is public and must never contain secrets.

- `apiUrl`: Worker endpoint. **Empty = local-only mode** (default).
- Timeouts and cooldown: `requestTimeoutMs`, `historyTimeoutMs`, `offlineCooldownMs`; `retentionDays` is shown in the privacy notice.

Once attached, server mode is opt-in per visitor: nothing is sent or stored until they accept the privacy notice. See [docs/WORKER.md](docs/WORKER.md) section 3.

## Security notes

- This repository is public and GitHub Pages publishes everything in it, including `backend/` and `tests/`. **Never commit secrets.**
- Secrets live only in Cloudflare Worker secrets (`APPS_SCRIPT_URL`, `WORKER_SHARED_SECRET`) and Apps Script Script Properties (`SPREADSHEET_ID`, `WORKER_SHARED_SECRET`, optional provider keys).
- `backend/worker/.dev.vars` is git-ignored. `.dev.vars.example` is tracked and contains placeholders only.
- Origin checks are hygiene, not authentication; the shared secret, validation and rate limits are the real controls. The Apps Script `/exec` URL is publicly reachable, so keep it private. See [docs/BACKEND.md](docs/BACKEND.md) section 4 and [docs/WORKER.md](docs/WORKER.md) section 6 for known limits.

## Deployment documentation

- [docs/SETUP.md](docs/SETUP.md): Google Sheet data model and manual setup
- [docs/BACKEND.md](docs/BACKEND.md): Apps Script setup and API contract
- [docs/WORKER.md](docs/WORKER.md): Worker behaviour and browser integration
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md): Cloudflare deployment checklist, costs, rollback
- [docs/resume/RESUME_DRAFT.md](docs/resume/RESUME_DRAFT.md): canonical resume draft, facts awaiting approval, excluded claims

The site itself is published by GitHub Pages from the repository; this repository contains no Pages workflow, so confirm the source branch in the repository's Pages settings.
