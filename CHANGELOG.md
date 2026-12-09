# Changelog

All notable changes to **Malaysia Job Finder** are documented in this file.
Every update pushed to GitHub is logged here chronologically.

---

## [1.7.0] — 2026-12-08

### Added
- **Expanded to All Accessible Malaysia Recruitment Agency Portals** (`functions/api/recruiters.js`, `src/scrapers/recruiters_scraper.py`, `functions/api/search.js`, `config.yaml`, `src/main.py`):
  - Added live on-demand search and 4-hour background scraping across **6 more major Malaysia recruiters** (now **7 recruiters total** including Talentvis):
    - **Randstad Malaysia** (`randstad.com.my`)
    - **Michael Page Malaysia** (`michaelpage.com.my`)
    - **Ambition Malaysia** (`ambition.com.my`)
    - **JAC Recruitment Malaysia** (`jac-recruitment.my`)
    - **Hays Malaysia** (`hays.com.my`)
    - **Monroe Consulting Malaysia** (`monroeconsulting.com`)
  - All recruiter fetchers run in parallel with 6.5s per-source timeout guards, normalize monthly/annual MYR salaries, parse relative posting dates, and filter strictly to **Kuala Lumpur & Selangor**.
  - Added friendly recruiter source labels in `docs/app.js` and unit test coverage (`tests/test_pipeline.py`, 11/11 passing).

---

## [1.6.0] — 2026-12-08

### Added
- **Talentvis Malaysia Integration** (`src/scrapers/talentvis_scraper.py`, `functions/api/search.js`, `config.yaml`, `src/main.py`):
  - Added live and scheduled pulling from Talentvis Malaysia's public JSON API (`https://talentvis.com/site/job-lists?country=2`) with clean HTML-to-text responsibilities/requirements, normalized RM salary ranges, real posted-date parsing, and Kuala Lumpur & Selangor filtering (excluding explicit out-of-state postings like Penang/Johor).
  - Added `Talentvis` source label and year-aware date formatting (`Jun 2023`, etc.) in `docs/app.js`, plus mild staleness balancing so fresh 2026 jobs rank above older postings.
  - Added unit test `test_talentvis_api_parser` (`tests/test_pipeline.py`, 10/10 passing).

---

## [1.5.1] — 2026-12-08

### Fixed
- **LinkedIn Visibility & Live Search Reliability** (`functions/api/search.js`, `src/scoring.py`, `docs/app.js`):
  - Switched live LinkedIn search to query `my.linkedin.com/jobs/search` first (with `my.linkedin.com/jobs-guest` fallback) to avoid `HTTP 429` throttling and pull up to 25 KL & Selangor LinkedIn jobs per query.
  - Balanced cross-board relevance scoring so LinkedIn jobs (which omit salary/description until clicked) rank fairly alongside Indeed MY and Hiredly instead of being buried near the bottom.
  - Added live per-source counts in the source filter dropdown (e.g., `LinkedIn (10)`, `Indeed MY (41)`, `Hiredly (15)`) and clear rate-limit status notices.

---

## [1.5.0] — 2026-12-08

### Added
- **ATS Resume Upload & Auto-Fix Studio** (`docs/ats.js`, `docs/index.html`, `docs/styles.css`, `docs/app.js`):
  - Drag-and-drop or upload **`.pdf`**, **`.docx`**, or **`.txt`** resumes parsed 100% locally in the browser and automatically saved to Elvi's private CV keyword matcher.
  - Instant **ATS Health Score (0–100)** + actionable audit checklist (contact details, standard ATS headings, action verbs vs passive openers, quantifiable metrics, formatting cleanliness, bullet structure, and target-job keyword gaps).
  - One-click **Auto-Fix to ATS Format** (offline, RM 0): strips emojis/icons, normalizes headings (`PROFESSIONAL SUMMARY`, `CORE SKILLS`, `WORK EXPERIENCE`, `EDUCATION`), upgrades passive openers (`Responsible for managing…` → `Managed…`), and lets Elvi click truthful missing keywords from any selected job to add to `CORE SKILLS`.
  - **Tailor ATS CV** button right inside every job detail card.
  - Export clean single-column ATS resumes as **Word (`.docx`)**, **A4 Print / Save as ATS PDF**, or **Copy Text**.
- **Optional Free AI Polish Endpoint** (`functions/api/ats-fix.js`, routed at `/api/ats-fix` in `worker.js`):
  - Uses free-tier Gemini Flash when `GEMINI_API_KEY` is configured in Cloudflare Worker secrets, while gracefully falling back to the built-in local Auto-Fix when unset.

---

## [1.4.0] — 2026-12-08

### Added
- **Rebranded to "Elvi Job Finder"** with custom illustrated app icon (Malaysian woman in hijab searching for jobs on a laptop) as header avatar, favicon, and mobile PWA icons (`docs/icon-192.png`, `docs/icon-512.png`, `docs/manifest.webmanifest`).
- **Private In-Browser CV Keyword Matcher** (`docs/index.html`, `docs/app.js`, `docs/styles.css`):
  - Paste resume text once inside **Preferences & CV** (stored 100% locally in the browser, never uploaded) to view **CV match %**, matched skills, and missing keywords to consider adding on every job detail.
- **Applied Date, Interview Date & Follow-Up Nudges** (`docs/app.js`, `docs/styles.css`):
  - Auto-stamps `Applied date` when marking a role Applied, supports editable Applied & Interview date pickers, displays **`Interview: <date>`** badges, and surfaces a **`Follow up? (7d+)`** reminder when an application reaches 7+ days.
- **One-Click Export CSV** (`docs/app.js`):
  - Exports tracked jobs (`Saved`, `Applied`, `Interview`, dates, salary, match score, notes, links) cleanly for Excel / Google Sheets.
- **Upgraded JobStreet, MyFutureJobs & RiceBowl Gmail Alerts Ingestion** (`src/scrapers/gmail_alerts.py`, `src/scoring.py`, `config.yaml`):
  - Enabled `sources.gmail_alerts` by default (cleanly skips until `GMAIL_ADDRESS` & `GMAIL_APP_PASSWORD` secrets are added) with card-level extraction of company, KL/Selangor location, MYR salary, and email date, plus FastJobs support.

### Removed
- Removed placeholder `docs/icon.svg` in favor of the custom illustrated PNG icons.

---

## [1.3.0] — 2026-12-08

### Added
- **GitHub Actions Auto-Deploy to Cloudflare Workers** (`.github/workflows/deploy-cloudflare.yml`, `.github/workflows/daily-jobs.yml`):
  - Automatically deploys to `https://malaysia-job-finder.syazwan-ghani.workers.dev` on every push to `main` and after every 4-hour background job refresh using **Wrangler 4** (`npx -y wrangler@4 deploy`).
- **Changelog tracking** (`CHANGELOG.md`) in the repository root.

### Fixed
- Replaced `cloudflare/wrangler-action@v3` (which defaulted to Wrangler `3.90.0` and ignored `wrangler.jsonc`) with direct Wrangler 4 CLI execution (`50942c6`, `46bbc9b`).

---

## [1.2.0] — 2026-12-08

### Added
- **Automatic Malaysia Red-Flag Detection** (`src/scoring.py`, `functions/api/search.js`, `docs/app.js`):
  - Flags *Mandarin required*, *Contract role*, *Recruitment agency* (Hays, Randstad, Robert Walters, Michael Page, Adecco, PersolKelly, etc.), *6-day / shift work*, and *Own transport required* at RM 0 without requiring an LLM API key.
- **In-Browser Preferences & Sync Drawer** (`docs/index.html`, `docs/styles.css`, `docs/app.js`):
  - Customize quick-search role presets, must-have skills (live score boost), exclude keywords, target minimum MYR salary, and one-click Malaysia toggles (hide Mandarin-required, recruitment agencies, contract roles) right in the browser.
- **On-Demand Full LinkedIn Job Descriptions** (`functions/api/job-detail.js`, `worker.js` → `GET /api/job-detail`):
  - Automatically loads full LinkedIn job descriptions when clicking a LinkedIn card, cached for 1 hour at Cloudflare's edge.
- **Native-App UX Upgrades**:
  - Quick live-search preset chips under the search bar.
  - **"New since last visit"** pill, **New only** toggle, and **Mark all seen** button.
  - Mobile PWA manifest & icon (`docs/manifest.webmanifest`, `docs/icon.svg`) for **Add to Home Screen**.
- **Optional Phone ↔ Laptop Cloud Sync** (`functions/api/tracker.js` → `/api/tracker`):
  - Optional Cloudflare KV (`TRACKER_KV`) cross-device sync with graceful `localStorage` fallback when unbound.
- Unit test coverage for Malaysia red-flag detection (`tests/test_pipeline.py`, 9/9 passing). (`2521e55`)

---

## [1.1.0] — 2026-12-08

### Added
- **On-Demand Live Search Backend** (`functions/api/search.js` → `GET /api/search`):
  - Fetches fresh **Kuala Lumpur & Selangor** listings in real time from Hiredly Malaysia (state+keyword routes), LinkedIn public guest search, and JobStreet (best-effort) with a 5-minute edge cache.
- **Cloudflare Workers + Static Assets Configuration** (`wrangler.jsonc`, `worker.js`, `docs/_headers`):
  - Serves `docs/` via Cloudflare static assets with `Cache-Control: no-store` on `data/jobs.json` and routes `/api/*` through `worker.js` (`9ae9616`, `992535e`).
- **Search Live** button and explicit **`XX match`** score labels in the web UI (`b14742f`).

### Changed
- Increased GitHub Actions background refresh schedule from once daily (8:00 AM MYT) to **every 4 hours** (`0 */4 * * *`) (`b14742f`).
- Upgraded Python Hiredly scraper (`src/scrapers/hiredly_scraper.py`) to query Hiredly's exact Kuala Lumpur and Selangor keyword routes (`/jobs/{state}/{keyword}-jobs`).
- Moved `requirements.txt` to `src/requirements.txt` so Cloudflare skips Python auto-installs during web deploys (`8b4d4fb`).

---

## [1.0.0] — 2026-12-08

### Added
- Initial **RM 0** Malaysia Job Finder pipeline and static web app (`a6cd654`):
  - Multi-source Python scrapers: Indeed Malaysia, LinkedIn, Google Jobs (`python-jobspy`), Hiredly Malaysia, JobStreet Malaysia, and optional zero-block Gmail IMAP alert parser (JobStreet, MyFutureJobs, RiceBowl, Maukerja, Glints).
  - Strict **Kuala Lumpur & Selangor** location filter with city/district aliases (`src/scoring.py`, `config.yaml`).
  - Cross-board deduplication, MYR salary normalization, rule-based + optional free Gemini AI scoring, SQLite storage, and JSON export (`docs/data/jobs.json`).
  - Responsive split-view web app (`docs/index.html`, `docs/styles.css`, `docs/app.js`) with search, source/work-mode/salary filters, application status tracking (`Inbox`, `Saved`, `Applied`, `Interview`, `Hidden`), personal notes, and JSON export/import.
  - Pluggable notification module (`src/notifier.py`) defaulting to `delivery.provider: none`, with optional `profile` configuration.
