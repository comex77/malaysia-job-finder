# Elvi Job Finder (RM 0 / Free Edition)

A zero-cost personal **Kuala Lumpur & Selangor** job finder and web app pulling relevant listings from **LinkedIn**, **Indeed Malaysia**, **Hiredly**, **Google Jobs**, **JobStreet / MyFutureJobs / RiceBowl / Maukerja** (via zero-block Gmail Alerts), plus **7 major Malaysia recruitment agencies** (**Randstad MY, Michael Page, Ambition MY, JAC Recruitment, Hays MY, Monroe Consulting, and Talentvis**), deployed automatically to Cloudflare Workers.

---

## Why It Costs RM 0
- **Automation**: GitHub Actions runs daily on GitHub's free tier (uses ~60 min/month out of 2,000 free minutes).
- **Web App Hosting**: Static HTML/CSS/JS served free from `/docs` via **GitHub Pages** — no backend server needed.
- **Database**: Lightweight SQLite locally + static `docs/data/jobs.json` for the web UI + browser `localStorage` (with JSON export/import) for personal application tracking.
- **Target Profile & AI Scoring**: Completely optional. Works out of the box with zero API keys; optionally add a free Google AI Studio `GEMINI_API_KEY` later for AI summaries and match scoring.
- **Delivery**: Set to `none` by default. Ready to enable Telegram or Email digests later whenever you decide.

---

## Quick Start (Local)

```bash
python3 -m venv .venv
source .venv/bin/activate
pip install -r src/requirements.txt

# 1. Fetch & score jobs (generates docs/data/jobs.json)
python -m src.main

# 2. Preview the web app locally
python -m http.server -d docs 8000
# Open http://localhost:8000
```

---

## Auto-Deploy Free to Cloudflare Workers from GitHub Actions (Recommended — RM 0)

GitHub Actions deploys automatically on **every push to `main`** ([deploy-cloudflare.yml](.github/workflows/deploy-cloudflare.yml)) and after **every 4-hour job refresh** ([daily-jobs.yml](.github/workflows/daily-jobs.yml)):

1. In Cloudflare → **My Profile → API Tokens → Create Token** → use the **Edit Cloudflare Workers** template → copy the token.
2. Copy your **Account ID** from the Cloudflare Dashboard URL (`dash.cloudflare.com/<ACCOUNT_ID>/...`) or right sidebar under **Workers & Pages**.
3. In your GitHub repo (`comex77/malaysia-job-finder`) → **Settings → Secrets and variables → Actions → New repository secret**, add:
   - `CLOUDFLARE_API_TOKEN`
   - `CLOUDFLARE_ACCOUNT_ID`
4. Open the **Actions** tab → **Deploy to Cloudflare Workers** → **Run workflow** once (every future push and 4-hour job refresh will deploy automatically!).

> **Tip:** Since Cloudflare Workers deploys private repos on the free tier, you can switch this GitHub repo to **Private** anytime under **Settings → General → Danger Zone**.

---

## Customizing Search & Optional Profile

Edit [`config.yaml`](config.yaml) anytime:
- `search.queries`: Job titles or keywords to search.
- `profile.*`: Optional — add `candidate_name`, `target_roles`, `preferred_locations`, `work_modes`, `must_have_keywords`, `min_salary_myr`, or `resume_summary` whenever you're ready.
- `delivery.provider`: Currently `"none"`.

---

## Optional Free Upgrades (Whenever You Want)

1. **Unlock JobStreet, MyFutureJobs & RiceBowl via Gmail Alerts (Zero Scraping Blocks — Already Enabled in `config.yaml`)**
   - Subscribe to free saved-search email alerts (location: Kuala Lumpur / Selangor) on **JobStreet**, **MyFutureJobs**, **RiceBowl**, and **Maukerja**.
   - In Gmail, create a filter that applies the label **`JobAlerts`** to those alert emails (and optionally skips the Inbox to keep email tidy).
   - Create a Google **App Password** (Google Account → Security → 2-Step Verification → App passwords).
   - Add **`GMAIL_ADDRESS`** and **`GMAIL_APP_PASSWORD`** under GitHub **Settings → Secrets and variables → Actions** — every 4 hours, GitHub Actions will automatically import those listings into the web app!
2. **Free AI Match Summaries & AI Resume Polish (Gemini Flash Free Tier)**
   - Get a free key from Google AI Studio and save it as `GEMINI_API_KEY` in GitHub Actions Secrets (for AI job summaries) and/or Cloudflare Worker **Settings → Variables and Secrets** (to unlock **AI Polish** inside the **ATS Resume Studio** — the built-in local **Auto-Fix** works at RM 0 even without a key).
3. **Optional Phone ↔ Laptop Tracker Sync (Cloudflare KV Free Tier)**
   - In the Cloudflare Dashboard → **Storage & Databases → KV** → **Create a namespace** (e.g. `malaysia-job-finder-tracker`).
   - Open your Worker **`malaysia-job-finder`** → **Settings → Bindings → Add → KV namespace** with Variable name **`TRACKER_KV`**.
   - In the web app, open **Preferences & Sync**, type any private sync code (min 6 chars), and click **Sync Now** on both devices.

---

## Running Tests

```bash
python -m unittest discover -s tests -v
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for a full history of features and updates.
