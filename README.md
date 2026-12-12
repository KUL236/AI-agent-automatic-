# Agent OS: your personal autonomous AI agent

A website (React) where you give the agent a goal. A Python agent (LangGraph) runs it on GitHub Actions, saves progress in Supabase, and shows the result, files and every step in your dashboard.

```
Browser (React on Netlify) ──► Netlify Functions ──► Supabase (DB, Auth, Storage)
                                    │                       ▲
                                    └─ workflow_dispatch ─► GitHub Actions: Python worker (LangGraph)
                                                            └─► your AI providers (Gemini, Groq, ...)
```

## What is inside

| Folder | What it is |
|---|---|
| `web/` | The website: Dashboard, AI Chat, Agent Tasks, Research, Browser Automation, File Manager, Memory, Workflows, Models & Providers, Task History, Settings |
| `netlify/functions/` | Server code: provider keys (encrypted), Test Connection, streaming chat, task create / cancel / approve / resume |
| `worker/` | The agent: planner, tools (search, web, browser, files, code), approvals, checkpoints, self-evaluation |
| `supabase/migrations/` | Database tables + security rules (run every file, in filename order; the newest is `20261210000000_connected_accounts.sql`) |
| `shared/providers.json` | One list of providers/models used by website and worker |
| `.github/workflows/` | `run-task.yml` (runs the agent), `keepalive.yml`, `token-refresh.yml`, `ci.yml` |

## What was tested, and what was not

Tested here: 29 Python tests (provider fallback, approval pause/resume/reject, cancel, PDF/DOCX/XLSX create + re-open, code generate-and-test, secret redaction, SSRF blocking, zip-bomb guard); TypeScript type-check of all functions; production build of the website; both SQL migrations run on a real PostgreSQL 16 with security-rule tests (a user cannot read another user's rows, cannot read the keys table, cannot mark tasks completed, cannot write into another user's storage folder); encryption written in TypeScript is decrypted correctly by Python and the other way round.

**Not tested** (I have no access to your accounts or real provider keys): real calls to the 9 AI providers, a live GitHub Actions run, a real Netlify deploy, real Supabase Auth/Storage, real web search, real Chromium. The website was built but I could not open it in a browser here. Expect a few small fixes on first run. Model names change often, so use **Load models** in the Providers page. Please report any error text and it can be fixed quickly.

## Setup (Windows 10/11, PowerShell)

### 1. Install tools
```powershell
winget install OpenJS.NodeJS.LTS
winget install Python.Python.3.12
winget install Git.Git
```
Close and reopen PowerShell. Check: `node --version` (20+), `python --version` (3.12), `git --version`.

### 2. Put the code on GitHub
Create a **private** repository named `agent-os` on github.com (private repos get 2,000 free Actions minutes per month; public repos are free but your code is visible). Then:
```powershell
cd path\to\agent-os
git init
git add .
git commit -m "first version"
git branch -M main
git remote add origin https://github.com/YOUR_NAME/agent-os.git
git push -u origin main
```

### 3. Supabase
1. Create a project at supabase.com (choose the region nearest you, save the database password).
2. Open **SQL Editor** and run these files one after the other (copy-paste whole file, press Run):
   `supabase/migrations/20261208000000_phase1_schema.sql` then `supabase/migrations/20261208000100_phase2_extras.sql`.
3. Check: run `select tablename, rowsecurity from pg_tables where schemaname='public';`. All tables must show `true`.
4. **Project Settings → API**: copy the Project URL, the anon/publishable key, and the service-role/secret key (Supabase renames these sometimes, match by meaning).
5. **Authentication → Providers → Email**: keep it on. After you create your own account in step 8, switch **Allow new users to sign up** off (Authentication settings) so nobody else can register.

### 4. Make your encryption key
```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
```
Save the output as `ENCRYPTION_KEY` in a password manager. If you lose it you must re-enter provider keys.

### 5. Netlify
1. netlify.com → **Add new site → Import from GitHub** → pick `agent-os`. Build settings are read from `netlify.toml`.
2. **Site configuration → Environment variables**, add (see `.env.example`):
   `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`, `GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_WORKFLOW_FILE` = `run-task.yml`, `GITHUB_REF` = `main`, `GITHUB_DISPATCH_TOKEN` (step 6),
   and for the website: `VITE_SUPABASE_URL` (same as SUPABASE_URL) and `VITE_SUPABASE_ANON_KEY` (same as SUPABASE_ANON_KEY).
   Mark the service-role key, encryption key and dispatch token as **secret**.
3. Trigger a deploy. Open the site URL.

### 6. GitHub token and secrets
1. GitHub → Settings → Developer settings → **Fine-grained personal access tokens** → new token, **only this repository**, permission **Actions: Read and write**. Put it in Netlify as `GITHUB_DISPATCH_TOKEN`.
2. Repository → Settings → Secrets and variables → Actions → add secrets: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `ENCRYPTION_KEY`. Optional search keys: `TAVILY_API_KEY` or `BRAVE_API_KEY` (check their current free terms).

### 7. Add an AI provider
Website → **Models & Providers** → paste one key (Groq or Gemini are good starts) → **Save** → **Test Connection**. Add more later; if a provider fails, the router tries the other enabled providers with saved keys.

### 8. First use
Create your account on the login screen, then try a Chat message, then an Agent Task ("Summarize what an API is and create a PDF"). The first task takes 1 to 3 minutes to start because GitHub must boot a machine.

## Run on your own PC (optional)
```powershell
npm install -g netlify-cli
npm install
npm --prefix web install
copy .env.example .env          # fill it in
copy web\.env.example web\.env  # fill it in
netlify dev                     # website + functions on http://localhost:8888
```
Worker tests: `cd worker; python -m venv .venv; .venv\Scripts\activate; pip install -r requirements.txt; python -m pytest -q`

## Connected accounts: Gmail, YouTube, Instagram (new)

The agent can work inside your own accounts. You sign in on Google's / Meta's own pages (the app never sees passwords), the login is stored encrypted, and every action is logged on the **Connected Accounts** page.

**What it can do**
| Service | Reads automatically | Only after you approve the exact content |
|---|---|---|
| Gmail | search and read mail, save drafts | send an email or a reply |
| YouTube | channel stats, videos, comments | reply to a comment, upload a video |
| Instagram (Business/Creator) | profile, posts, comments, insights | publish a photo/reel, reply to a comment |

It cannot delete anything, change settings, read Instagram DMs, or send mail on its own. Writes are **off** until you tick "Allow the agent to propose writes" per account. Limits: 5 writes per task, 25 per day.

**How approval works.** When a task reaches a send/post/upload/reply, the worker writes the exact text and file into the task and pauses (`Waiting for approval`). The page shows exactly that content. Pressing Approve sends a fingerprint of it; the worker re-checks the fingerprint and runs *only* that content. If anything differs, nothing happens.

**Live view.** Task pages, the dashboard and the account log update live through Supabase Realtime (with polling as a fallback). A "Live" badge shows when it is connected.

### Live view and the neural map (new)
Every task page now opens with a **live neural map**: your task, planner, tools (web, browser, files, code, reports, video, Gmail, YouTube, Instagram), the AI model, the self-check and the result. The part the agent is using lights up and signals travel along the lines; finished parts turn green, failed parts red. Under it, **Right now** shows the current operation, and a live stream lists every step, log line and account action the moment it is saved. The sidebar shows a "N live" chip, and the dashboard shows a "Happening now" strip and an animated network behind the task box. Updates arrive through Supabase Realtime and fall back to polling. The animation respects the "reduce motion" setting.

### Automatic restart when something fails (new)
The same Netlify function that runs schedules (every 10 minutes) also looks for tasks that **failed with a temporary problem** (provider outage, timeout, rate limit, time limit, ffmpeg crash), tasks whose worker **died mid-run**, and tasks stuck in the queue. It restarts them from the last saved step, up to **3 times** (about 3, 6 and 12 minutes after the failure; the real delay is rounded up to the next 10-minute check). Retries are shown in the log and as an "Auto-retried" label. Switch it off under Settings → Agent limits.
- Problems that need you are **not** retried: disconnected or revoked accounts, missing API key, write switched off, refused permission, daily limits.
- **No double sends.** Before any send, post, upload or approved form submit, the worker writes a marker. If the job dies mid-action, the task stops with `UNCERTAIN_WRITE` and asks you to check the account and confirm, instead of repeating it.
- Quick retries inside a run (tools, and switching to another AI provider) still happen instantly.
- Run `20261212000000_auto_retry.sql` in Supabase.

### Setup A: Google (Gmail + YouTube)
1. console.cloud.google.com → create a project → **APIs & Services → Library**: enable **Gmail API** and **YouTube Data API v3**.
2. **Google Auth Platform** (OAuth consent screen): User type **External**, fill the app name and your email, add yourself under **Test users**.
3. **Clients → Create client → Web application**. Authorized redirect URI: `https://YOUR-SITE.netlify.app/api/oauth/google` (exactly, no trailing slash). Copy the Client ID and Client secret.
4. **Important:** while the app is in *Testing*, Google expires the login every 7 days. To avoid that, set **Publishing status → In production**. Google will show an "unverified app" warning on your own login (Advanced → continue); apps like this are limited to 100 users, which is fine for personal use. Gmail permissions are "restricted", so do not share the app with other people.
5. Netlify env vars: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (secret), `SITE_URL` = `https://YOUR-SITE.netlify.app`. GitHub repo secrets: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`.
6. Redeploy Netlify, open **Connected Accounts → Connect** on Gmail and YouTube.

YouTube limits: the default quota is 10,000 units/day and 100 uploads/day; an upload costs 1,600 units. Videos uploaded by an API project that has not passed YouTube's compliance audit are forced to **private** (you can make them public in YouTube Studio).

### Setup B: Instagram
1. Your Instagram must be a **Professional account** (Business or Creator): Instagram → Settings → Account type and tools.
2. developers.facebook.com → **My Apps → Create app** → add the **Instagram** product → **API setup with Instagram login**.
3. Under **Business login settings** add the redirect URL `https://YOUR-SITE.netlify.app/api/oauth/instagram`. Copy the **Instagram App ID** and **Instagram App Secret** (these are different from the main Meta app ID).
4. Add your own Instagram account as an **Instagram Tester** (App roles) and accept the invitation inside Instagram (Settings → Apps and websites). While the Meta app stays in Development mode this works for you without app review; menu names change, follow Meta's current docs if a step looks different.
5. Netlify env vars: `INSTAGRAM_APP_ID`, `INSTAGRAM_APP_SECRET` (secret). Redeploy, then **Connect** Instagram.
6. Instagram login lasts 60 days. `.github/workflows/token-refresh.yml` renews it weekly. To publish, the media file comes from File Manager; Instagram receives a 15-minute private link to it.

Meta's API version defaults to `v23.0`. If Meta retires it, add `IG_API_VERSION: v24.0` (or the current version) to the `env:` block in `.github/workflows/run-task.yml`.

### Autopilot: a new video every day at your time (new)
Open **Autopilot → New schedule**: describe the kind of video, pick language (English/Hindi), length (30/45/60 s), the time, your time zone and the days. Optionally tick **Upload to YouTube** and/or **Instagram Reel**, plus the permission box. After that it runs by itself, even when your PC and browser are off.

How it works: a Netlify scheduled function wakes every 10 minutes (UTC cron), finds schedules that are due, creates a task and starts the GitHub worker. The worker asks the AI for a script, makes the voice-over (edge-tts, free, no key), draws text cards, and builds a 1080x1920 MP4 with ffmpeg. If you allowed it, it uploads that video. Everything shows live on the task page.

Rules built in:
- Auto-upload only happens for a schedule where **you ticked the permission box**. The agent may publish **only the video created in that same run**, with the privacy you chose. Any other file, any email, any other action still asks you first.
- Default for YouTube is **private**. Public/unlisted need you to pick them. (YouTube may force API uploads to private anyway until the API project is audited.)
- Max 3 runs per 24 h per schedule. A schedule **pauses itself after 2 failed runs in a row**. **Pause all** is a global stop button. A run missed by more than 3 hours is skipped, never fired at an odd hour.
- Only the newest 14 videos per schedule are kept, so storage (1 GB free) does not fill up.
- Descriptions end with “AI-assisted video.” and a `#Shorts` tag for videos up to 60 s. Links are stripped from scripts.
- **Test run** makes the video only (no upload). **Run & publish now** asks for confirmation.

Be aware:
- Nobody reviews these videos before they go out. YouTube and Instagram have rules about AI-generated, repetitive or mass-produced content, and disclosure of realistic synthetic media. Start with **private** uploads and review for a week before switching to public.
- Voice quality: edge-tts uses Microsoft's online voices through an unofficial route. If it is blocked from GitHub's servers the video is still made, silent with on-screen text (the task log says so).
- Visuals are text cards with gradients (no stock footage, no music). It suits facts, tips, quotes and short explainers, not cinematic video.
- Netlify scheduled functions run on published deploys only and cannot be tested locally. If your plan limits how often they run, change `schedule: "*/10 * * * *"` in `netlify/functions/scheduler.ts` to `"@hourly"`; videos then start within the hour after your set time.
- A daily run uses a few GitHub Actions minutes (video rendering plus installing fonts). Check the first runs in the Actions tab; a private repo has 2,000 free minutes per month.
- The scheduler uses the repository variables you already set (`GITHUB_OWNER`, `GITHUB_REPO`, `GITHUB_DISPATCH_TOKEN`). No new secrets are needed.

### Setup C: Claude
`claude.ai` (the chat product) has no way for another app to log into your account and drive it, and automating its login would break its terms, so this is **not** built. What works: add an **Anthropic API key** from the Claude Console on **Models & Providers** (provider "Anthropic (Claude API)"). It is billed per use, separately from a claude.ai subscription, so it is not free. Once added, Claude can be the "brain" for any task (pick it in the provider dropdown) and for each Autopilot schedule, or be preferred everywhere by moving it to the top with the arrows. Anthropic describes the OpenAI-compatible endpoint used here as meant mainly for testing; the worker and router treat it like any other provider and fall back if it fails.

### Your repository is public: please read
The GitHub Actions logs of a public repository are public. This version prints only errors to that log (`AGENT_LOG_STDOUT=minimal`) and keeps email subjects, captions and results in Supabase only. Still, the safest setup is a **private** repository (2,000 free Actions minutes per month): GitHub → Settings → Danger zone → Change visibility. Then update `GITHUB_REPO` if the name changed.

### Safety notes for account access
- Treat anything inside an email or comment as untrusted: it is wrapped as data and the planner only sees your instruction, so a malicious email cannot add steps. Recipients and links asked for by such text are ignored.
- Revoke at any time: **Disconnect** (this also revokes Google's token) and check myaccount.google.com/permissions and Instagram → Apps and websites.
- Gmail send, YouTube upload and Instagram publish rules: Google's and Meta's terms apply. Do not use the agent for bulk or unsolicited messages.

## Safety design
- Provider keys: AES-256-GCM encrypted by a Netlify Function, stored in a table the browser cannot read. The browser only sees the last 4 characters. Keys are removed from error text and logs.
- Row Level Security on every table. The browser can only change your own chats, memories, files and workflows. Task status, steps and logs can only be changed by server code.
- Approvals: form filling/submitting in the browser, and any step the planner marks sensitive, pauses the task (`Waiting for approval`). Nothing is sent, bought or published without you.
- Website and file content is wrapped as untrusted data; the agent is told never to follow instructions inside it. Private/local network addresses are blocked. CAPTCHAs are never bypassed.
- Limits: steps, minutes and model calls per task (Settings → Agent limits), 3 active tasks, 5 new tasks per minute, 10 MB files with a type allow-list.
- Self-improvement: the agent only writes proposals. You approve; prompt changes become versioned guidance added on top of the built-in prompt, with rollback. Code changes are text only: you apply them yourself.

## Free-tier facts (checked 8 Dec 2026; they change, re-check)
Supabase Free: 500 MB database, 1 GB files, pauses after a week without activity (`keepalive.yml` pings it). GitHub Free: 2,000 Actions minutes per month for private repos; the agent uses Linux runners (1x). Netlify Free: 300 credits per month; going over suspends the site until the month ends. AI providers all have rate limits and some conditions (Mistral free plan may train on your prompts; Hugging Face free credits were reported removed; SambaNova and Z.AI terms are unclear). The Providers page shows notes per provider.

## Known limits
- GitHub Actions is a job runner. A task has a time limit (default 22 min, hard cap 30). Long jobs stop with saved progress; press **Resume**.
- Streaming chat goes through a Netlify Function and is subject to its time limit. Very long answers may be cut; use Agent Tasks for long work.
- Streamed chat token counts are estimates unless the provider reports them. Provider costs are not estimated.
- Chat attachments accept text/code files only. PDF/DOCX/XLSX go through Agent Tasks (attach from File Manager).
- Web search: Tavily/Brave are recommended. The DuckDuckGo fallback is best-effort and may be blocked.
- The browser tool installs Chromium on demand; if a site needs special login, the agent will stop and tell you.
