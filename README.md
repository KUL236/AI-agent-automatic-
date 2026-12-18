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
| `supabase/migrations/` | Database tables + security rules (run every file in filename order, or just paste `supabase/run_all.sql` once on a new project; then check with `supabase/verify.sql`). The newest is `20261214000000_custom_providers.sql` |
| `shared/providers.json` | One list of providers/models used by website and worker |
| `.github/workflows/` | `run-task.yml` (runs the agent), `keepalive.yml`, `token-refresh.yml`, `ci.yml` |

## What is new in version 3 (Gmail / YouTube connect and upload fixes)

1. **Connect errors now stay on screen** (red box on Connected Accounts) and say exactly what is wrong: which Google permission box was not ticked, or that the Gmail API / YouTube Data API v3 is not enabled in Google Cloud (with the steps).
2. **Gmail and YouTube need all their boxes ticked** (Gmail: read + drafts; YouTube: read + upload). Before, a missing upload permission only failed later, inside a task.
3. **Writing is ON by default for new connections.** Every send, upload and reply still stops at "waiting for approval" until you press Approve. If it is OFF on an existing connection, the card shows a warning with a "Switch on now" button.
4. **The AI Chat page** no longer gives manual YouTube steps: it tells you to use Agent Tasks > New task, attach the file and press Approve.

5. **"Make it public" is now attempted.** If you ask for a public video, after uploading the agent tries to set it to public and the result says honestly what YouTube really did (public or still private). YouTube keeps API uploads private until the API project passes the compliance audit; then change it once in YouTube Studio > Content > Visibility, or apply for the audit.

6. **Pixi is a cute rabbit now** 🐰 (Pixi page, menu, app icon). She wiggles her ears and shows sound waves while listening, thinks with bubbles, and moves her mouth while speaking.
7. **Made for Android phones.** A bottom tab bar (Home, Chat, Pixi, Tasks, More) like a real app, hidden automatically while the keyboard is open; the page height follows the Android address bar; bigger touch targets; 16px fields so the browser never zooms in; safe-area padding for notches. After deploying, reinstall / refresh the home-screen app once to get the new icon.

8. **Free models list** (Models & Providers page): the daily-updated ranking from [ClawLabsAI/free-ai-models](https://github.com/ClawLabsAI/free-ai-models) (MIT). It shows score, context size, rate limit and whether the host may train on your prompts (those are hidden by default). "Use" sets that model on your OpenRouter provider for the task type you pick. You need a free OpenRouter key saved first. The list is read from GitHub by the server and cached for an hour.
9. **YouTube upload is more reliable.** It sends the right video type, retries and resumes if the connection drops, and when YouTube refuses it shows YouTube's real reason (quota used up, API not enabled, no upload permission...). A YouTube login that has no upload permission is flagged on its card with the fix (Reconnect and tick all boxes).
10. **Pixi has a Stop button.** It appears while she talks, thinks or listens (and tapping the rabbit also works). Saying "stop", "ruk", "chup" or "bas karo" stops her too, and the answer she was still thinking up is thrown away instead of being spoken later. A running task has its own "Rok do" button.
11. **Give Pixi any file** (paperclip): photo, audio, video, 3D model, ZIP, document or an unknown file. "Ye kya hai? Kaise kaam karta hai?" makes the agent look inside it (`inspect_media`): real file type from the bytes, size/length/codecs, camera and GPS info, what a photo or video shows (needs a free Gemini or OpenRouter key), speech transcript (needs a free Groq key), 3D size/triangles/printable, ZIP contents. **Uploaded files are never run.**
12. **The agent can edit media** (`edit_media`): photos (resize, crop, rotate, grayscale, blur, text, convert, compress), videos (trim, resize, speed, mute, extract audio, GIF, thumbnail, compress) and audio (trim, convert, volume, fade). Only these fixed operations with checked numbers; no free-form commands.
13. **Free 3D** (`make_3d` + viewer): the agent builds simple models from shapes with open-source trimesh (GLB to view, STL to 3D-print, OBJ). In File Manager a cube icon opens a three.js viewer for .glb/.gltf/.stl/.obj.
14. **Free no-key skills** (`skill`): weather (Open-Meteo), Wikipedia, currency rates, QR codes, charts, and AI pictures (Pollinations, best effort).
15. **More free API platforms**: in Models & Providers > Add any AI model, one tap fills Cerebras, NVIDIA NIM, GitHub Models, SambaNova and Together AI. Model names change, so use "Load the provider's model list" after saving.

No new SQL for version 3 beyond version 2's files. Redeploy Netlify after replacing the files.

## What is new in version 2

1. **mp4 / mp3 / photo uploads.** Files page and Agent Tasks accept photos, mp4/mov/webm videos and mp3/wav/m4a audio (up to 50 MB; documents stay 10 MB). Run the new SQL file `20261215000000_media_chat_voice.sql` (raises the storage limit to 50 MB).
2. **2D animated video maker.** `make_video` now draws title / text / bullet / quote / big-number scenes with animation, in vertical, landscape or square. It can use your photos or clips as scene backgrounds, your mp3 as background music or as your own voice-over (video length follows your audio), and it keeps your wording if you paste a script. Example task: "Use my attached photo and mp3, make a 30 second landscape video from this script: ...".
3. **Chat after a task finishes.** On any task page press **Chat about this task**. The assistant sees the task's request, steps, result, errors, files and recent logs and explains them. Your video/mp3/photo results play right on the task page.
4. **Pixi, the Voice Agent** (left menu → Pixi (Voice)). Works in Hindi (Devanagari), Hinglish and English; pick the language at the top.
   - **Baat-cheet tab:** tap the mic and speak. Pixi answers aloud, tells you about your tasks, opens pages, and for real work (latest news, reports, research, videos, files) it **starts an agent task by itself, as soon as you say it**, shows live progress, and **speaks the result when the task finishes** (or tells you if it failed or needs your approval). Mail / upload / post are never sent blindly: the agent drafts them, Pixi **reads the exact mail aloud and shows a card**, and it goes out only after you press Approve or say "haan bhej do". For a mail, say or type the full address (e.g. "rahul at gmail dot com"). Gmail must be connected with *allow sending* switched on (Connected Accounts).
   - **Lagatar sunna + report tab:** turn the mic on once. Pixi keeps listening and writing what you say (kept only in your browser). Say **"Pixi, report banao"** and you get a summary, key points, decisions and action items (download/copy). Say **"Pixi, latest news ki report banao"** and it runs as an agent task. Say **"Pixi, sunna band karo"** to stop. Keep the screen on and this tab open: phones stop the mic when the tab goes to the background.
   - Chrome/Edge/Samsung Internet use the built-in speech recognition. In Brave/Firefox, speech is turned into text with Whisper using your free Groq key (Models & Providers); otherwise type.
5. **Android menu fixed.** The left menu now closes with the X, by tapping outside it, by swiping left, or by choosing a page. Chat's conversation list behaves the same.
6. **New look.** The blue theme is replaced by a calm graphite + teal one (and a warm light theme).
7. **Install as an app.** Open the site in Chrome on Android → menu → *Install app* / *Add to Home screen*.
8. **YouTube upload of your own video.** Attach your mp4 to a task (or tell Pixi) and say "upload this video to YouTube": the agent now uses your attached file as it is (`@attached_video`), you approve the title/description, and it uploads. Videos and audio up to 50 MB are accepted everywhere (generated videos were wrongly limited to 10 MB before). If any step fails, the result now starts with a clear "Not everything worked" list instead of a different step's text.
9. Model fallback was already per call: every model call tries your other providers automatically if one fails or is rate-limited.

SQL to run in Supabase (SQL Editor), in this order, skipping any you already ran: `20261213000000_harden_grants.sql`, `20261214000000_custom_providers.sql`, `20261215000000_media_chat_voice.sql`. Check with `verify.sql` block 1.

## What was new in version 1

1. **Add any AI model** (Models & Providers → *Add custom provider / any model*). Give a name, the provider's `https://…/v1` address, one or more model names and the API key. It then works like the built-in providers: Test Connection, priority, automatic fallback, Chat, Agent Tasks and Autopilot. Works with every OpenAI-compatible service (OpenAI, DeepSeek, Together, Fireworks, xAI, NVIDIA, Perplexity, a public self-hosted server...). On every built-in provider you can also type **any** model id in *Model selection*, and in Chat / New task the model box accepts any id. Run the new SQL file `20261214000000_custom_providers.sql` once.
2. **Fixed: `invalid input syntax for type uuid: "@video_file_id"`.** Small models sometimes invent a placeholder instead of a real file id. The worker now maps any placeholder or file name to the real video of that task. If no video exists it stops with a clear message ("create the video first") instead of a database error. Plans with an invented/non-http link are repaired into a web-search step (no more `UnsafeURL: Only http and https links are allowed`).
3. **Fixed: `GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are missing in the GitHub repository secrets`.** The Google client key is now saved (encrypted) together with your login when you press Connect, so the GitHub secrets are no longer needed. Accounts connected before this version: press **Reconnect** once (or keep the two GitHub secrets).
4. **Fixed/explained: `Error 400: redirect_uri_mismatch`.** Connected Accounts now shows a *Setup check* box with the exact address(es) to paste into Google Cloud → Credentials → your Web client → **Authorized redirect URIs** (see "If Google says redirect_uri_mismatch" below).
5. Added from the autonomous-agent build: automated tests (`npx vitest run`, `pytest`), `supabase/run_all.sql`, `supabase/verify.sql`, and the `harden_grants` migration.

## What was tested, and what was not

Tested here: 69 Python tests (including real ffmpeg video rendering), 117 Netlify-function tests, 8 website-logic tests (all pass); TypeScript type-check of the functions and of the website; the whole SQL setup (`run_all.sql`, `verify.sql` blocks 1-3 including the security self-test) on a real PostgreSQL 16; encryption written in TypeScript is decrypted correctly by Python and the other way round.

**Not tested** (the live microphone and speech recognition, Android phone itself (the menu was tested in a phone-sized touch emulator), no access to your accounts or real provider keys): real calls to the AI providers, a live GitHub Actions run, a real Netlify deploy, real Supabase Auth/Storage, real Google/Meta sign-in, real web search, real Chromium. Expect a few small fixes on first run, and please report the exact error text.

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
2. Open **SQL Editor**. **New project:** paste all of `supabase/run_all.sql` and press Run once. **Already set up earlier:** run `supabase/verify.sql` block 1, then run only the migration files that show `applied = false`, in filename order (the newest two are `20261213000000_harden_grants.sql` and `20261214000000_custom_providers.sql`).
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
Tests: `npm run typecheck; npx vitest run; npm --prefix web test` and `cd worker; python -m venv .venv; .venv\Scripts\activate; pip install -r requirements.txt; python -m pytest -q` (the video tests need `ffmpeg`).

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
5. Netlify env vars: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` (secret), `SITE_URL` = `https://YOUR-SITE.netlify.app`. GitHub repo secrets `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` are **optional** now (the website stores the key with your login); keep them only if you connected an account with an older version.
6. Redeploy Netlify, open **Connected Accounts → Connect** on Gmail and YouTube.

YouTube limits: the default quota is 10,000 units/day and 100 uploads/day; an upload costs 1,600 units. Videos uploaded by an API project that has not passed YouTube's compliance audit are forced to **private** (you can make them public in YouTube Studio).

#### If Google says `Error 400: redirect_uri_mismatch`
Google compares the address your site sends with the list you registered, character by character. Open **Connected Accounts → Setup check** on your site: it prints the exact address(es). Then in Google Cloud Console → **APIs & Services → Credentials → your Web application client → Authorized redirect URIs → Add URI**, paste it, **Save**, wait 1 to 5 minutes, press Connect again.
- Default address: `https://YOUR-SITE.netlify.app/api/oauth/google` (used when no redirect variables are set).
- If Netlify has `GMAIL_REDIRECT_URI`, `YOUTUBE_REDIRECT_URI` or `GOOGLE_REDIRECT_URI`, that value is sent instead (for example `https://YOUR-SITE.netlify.app/.netlify/functions/gmail-callback`) and **that** one must be registered. Simplest: delete those variables in Netlify, redeploy, and register only the default address.
- It must be exactly `https`, the same site name, no trailing slash, and you must edit the *same* OAuth client whose Client ID is in Netlify.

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
- Limits: steps, minutes and model calls per task (Settings → Agent limits), 3 active tasks, 5 new tasks per minute, 10 MB documents and 50 MB photos/mp4/mp3 with a type allow-list.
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
