const STORAGE_KEY = "my_job_finder_tracker_v1";
const PREFS_KEY = "my_job_finder_prefs_v1";
const SEEN_KEY = "my_job_finder_seen_v1";
const CV_KEY = "elvi_job_finder_cv_v1";

const DEFAULT_PREFS = {
  presets: ["Project Manager", "Operations Executive", "Marketing Executive"],
  mustHave: [],
  exclude: [],
  minSalary: null,
  hideMandarin: false,
  hideAgency: false,
  hideContract: false,
  syncCode: "",
};

const SOURCE_LABELS = {
  linkedin: "LinkedIn",
  indeed: "Indeed MY",
  google_jobs: "Google Jobs",
  glassdoor: "Glassdoor",
  jobstreet: "JobStreet",
  hiredly: "Hiredly",
  linkedin_alert: "LinkedIn Alert",
  jobstreet_alert: "JobStreet Alert",
  hiredly_alert: "Hiredly Alert",
  myfuturejobs_alert: "MyFutureJobs",
  ricebowl_alert: "RiceBowl",
  maukerja_alert: "Maukerja",
  fastjobs_alert: "FastJobs",
  glints_alert: "Glints",
};

const AGENCY_RE =
  /\b(hays|robert walters|randstad|michael page|adecco|persolkelly|agensi pekerjaan|manpowergroup|recruit express|jac recruitment|kelly services|ambition malaysia|page personnel)\b/i;

// Curated Malaysia cross-industry skills dictionary for private client-side CV keyword matching
const CV_SKILL_LEXICON = [
  "Project Management", "Stakeholder Management", "Agile", "Scrum", "Kanban", "Jira", "Trello", "Asana", "Notion",
  "Microsoft Excel", "Excel", "Pivot Table", "VLOOKUP", "Power BI", "Tableau", "SQL", "Python", "Google Analytics", "GA4",
  "Digital Marketing", "Social Media", "SEO", "SEM", "Meta Ads", "Google Ads", "TikTok", "Content Marketing", "Copywriting", "CRM", "HubSpot", "Salesforce", "Canva", "Adobe Photoshop", "Illustrator", "Figma",
  "Operations", "Supply Chain", "Logistics", "Procurement", "Inventory Management", "Vendor Management", "SOP", "Process Improvement", "Lean", "Six Sigma", "ISO",
  "Accounting", "Accounts Payable", "Accounts Receivable", "General Ledger", "Financial Reporting", "Budgeting", "Forecasting", "Audit", "Taxation", "SST", "LHDN", "Payroll", "EPF", "SOCSO", "SAP", "Oracle", "Xero", "SQL Accounting", "AutoCount", "QuickBooks",
  "Human Resources", "Recruitment", "Talent Acquisition", "Onboarding", "Employee Relations", "Performance Management", "Compensation", "HRDF", "HRDC", "Training",
  "Customer Service", "Client Management", "Account Management", "Business Development", "B2B Sales", "Negotiation", "Lead Generation", "Presentation", "Communication", "Leadership", "Team Management",
  "Administration", "Tenancy", "Compliance", "Risk Management", "Contract Management", "Data Analysis", "Reporting", "Documentation", "Event Management", "E-Commerce", "Shopee", "Lazada",
  "Bahasa Malaysia", "Bahasa Melayu", "English", "Mandarin", "PMP", "ACCA", "CPA", "MIA",
];

const state = {
  meta: {},
  jobs: [],
  tracker: loadJson(STORAGE_KEY, {}),
  prefs: { ...DEFAULT_PREFS, ...loadJson(PREFS_KEY, {}) },
  cvText: loadLocalString(CV_KEY),
  seenIds: new Set(loadJson(SEEN_KEY, [])),
  hasSeenHistory: Array.isArray(loadJson(SEEN_KEY, null)),
  statusTab: "active",
  newOnly: false,
  search: "",
  source: "all",
  workMode: "all",
  salary: "all",
  sort: "score",
  selectedId: null,
  detailLoadingId: null,
  kvAvailable: false,
  syncTimer: null,
};

function loadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function loadLocalString(key) {
  try {
    return localStorage.getItem(key) || "";
  } catch {
    return "";
  }
}

function saveTracker() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.tracker));
  scheduleCloudPush();
}

function savePrefs() {
  localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
  scheduleCloudPush();
}

function saveCvText() {
  // Strictly local to this browser — never sent to cloud KV
  localStorage.setItem(CV_KEY, state.cvText || "");
}

function saveSeen() {
  state.hasSeenHistory = true;
  const arr = Array.from(state.seenIds).slice(-2000);
  localStorage.setItem(SEEN_KEY, JSON.stringify(arr));
}

function todayIsoDate() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function daysSinceIsoDate(isoDate) {
  if (!isoDate) return null;
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return null;
  return Math.floor((Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24));
}

function formatShortDate(isoDate) {
  if (!isoDate) return "";
  const parsed = new Date(`${isoDate}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return isoDate;
  return parsed.toLocaleDateString("en-MY", { day: "numeric", month: "short" });
}

function isJobNew(job) {
  return state.hasSeenHistory && !state.seenIds.has(job.id);
}

function markJobSeen(jobId) {
  if (!jobId) return;
  if (!state.seenIds.has(jobId)) {
    state.seenIds.add(jobId);
    saveSeen();
  }
}

function markAllCurrentSeen() {
  for (const job of state.jobs) {
    state.seenIds.add(job.id);
  }
  saveSeen();
  renderAll();
}

function getJobTrack(jobId) {
  return state.tracker[jobId] || { status: "new", note: "", appliedAt: "", interviewDate: "" };
}

function setJobStatus(jobId, status) {
  const prev = getJobTrack(jobId);
  const appliedAt =
    status === "applied" && !prev.appliedAt ? todayIsoDate() : prev.appliedAt || "";
  state.tracker[jobId] = {
    ...prev,
    status,
    appliedAt,
    updatedAt: new Date().toISOString(),
  };
  saveTracker();
  renderAll();
}

function setJobDateField(jobId, field, value) {
  const prev = getJobTrack(jobId);
  state.tracker[jobId] = {
    ...prev,
    [field]: value,
    updatedAt: new Date().toISOString(),
  };
  saveTracker();
  renderAll();
}

function setJobNote(jobId, note) {
  const prev = getJobTrack(jobId);
  state.tracker[jobId] = { ...prev, note, updatedAt: new Date().toISOString() };
  saveTracker();
}

function formatSource(source) {
  return SOURCE_LABELS[source] || source.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoreClass(score) {
  if (score >= 75) return "score-high";
  if (score >= 55) return "score-mid";
  return "score-low";
}

function formatRelativeDate(dateStr) {
  if (!dateStr) return "Recently";
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return dateStr;
  const diffDays = Math.floor((Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24));
  if (diffDays <= 0) return "Today";
  if (diffDays === 1) return "1d ago";
  if (diffDays < 14) return `${diffDays}d ago`;
  return parsed.toLocaleDateString("en-MY", { day: "numeric", month: "short" });
}

/* ---------- Private In-Browser CV Keyword Matcher ---------- */

function textContainsTerm(haystackLow, term) {
  const clean = term.trim().toLowerCase();
  if (!clean) return false;
  if (clean.length <= 3) {
    return new RegExp(`\\b${escapeRegExp(clean)}\\b`, "i").test(haystackLow);
  }
  return haystackLow.includes(clean);
}

function analyzeCvMatch(job) {
  const cv = (state.cvText || "").trim();
  if (cv.length < 20) return null;

  const cvLow = cv.toLowerCase();
  const jdText = `${job.title || ""} ${job.description || ""} ${job.summary || ""} ${(job.skills || []).join(" ")}`;
  const jdLow = jdText.toLowerCase();

  // Combine explicit job skill tags + matched lexicon skills from the job description
  const candidates = new Map();
  for (const sk of job.skills || []) {
    const clean = String(sk || "").trim();
    if (clean.length >= 2) candidates.set(clean.toLowerCase(), clean);
  }
  for (const term of CV_SKILL_LEXICON) {
    if (textContainsTerm(jdLow, term)) {
      candidates.set(term.toLowerCase(), term);
    }
  }
  // Include user's must-have keywords if present in JD
  for (const kw of state.prefs.mustHave || []) {
    if (textContainsTerm(jdLow, kw)) {
      candidates.set(kw.toLowerCase(), kw);
    }
  }

  const allTerms = Array.from(candidates.values());
  if (!allTerms.length) {
    return { pct: null, matched: [], missing: [] };
  }

  const matched = [];
  const missing = [];
  for (const term of allTerms) {
    if (textContainsTerm(cvLow, term)) {
      matched.push(term);
    } else {
      missing.push(term);
    }
  }

  const pct = Math.round((matched.length / allTerms.length) * 100);
  return { pct, matched: matched.slice(0, 12), missing: missing.slice(0, 10) };
}

/* ---------- Malaysia Red Flags & Preferences Scoring ---------- */

function detectClientRedFlags(job) {
  const existing = new Set(job.red_flags || []);
  const hay = `${job.title || ""} ${job.description || ""} ${job.summary || ""} ${job.job_type || ""}`;

  if (
    /\b(mandarin[\s-]*(speaking|speaker|required|proficient|fluent)|fluent in mandarin|chinese[\s-]*speaking|must speak mandarin|able to (speak|read|write)[\w\s,/]*mandarin)\b/i.test(
      hay
    )
  ) {
    existing.add("Mandarin required");
  }
  if (/\b(contract|fixed[\s-]*term|1[\s-]*year contract|12[\s-]*month)\b/i.test(`${job.title} ${job.job_type}`)) {
    existing.add("Contract role");
  }
  if (
    /\b(6[\s-]*(working\s*)?days|5\.5[\s-]*days|alternate saturday|rotational shift|night shift|shift work)\b/i.test(
      hay
    )
  ) {
    existing.add("6-day / shift work");
  }
  if (/\b(own transport|possess own vehicle|own car)\b/i.test(hay)) {
    existing.add("Own transport required");
  }
  if (AGENCY_RE.test(job.company || "")) {
    existing.add("Recruitment agency");
  }
  return Array.from(existing);
}

function evaluateJobWithPrefs(job) {
  const prefs = state.prefs;
  const hay = [
    job.title,
    job.company,
    job.location,
    job.summary,
    job.description,
    (job.skills || []).join(" "),
  ]
    .join(" ")
    .toLowerCase();

  let score = Number(job.score || 50);
  const reasons = [...(job.match_reasons || [])];
  const flags = detectClientRedFlags(job);

  if (prefs.mustHave && prefs.mustHave.length) {
    const hits = prefs.mustHave.filter((kw) => hay.includes(kw.toLowerCase()));
    if (hits.length) {
      score += Math.min(20, hits.length * 7);
      reasons.unshift(`Skills match: ${hits.slice(0, 3).join(", ")}`);
    } else {
      score -= 8;
    }
  }

  if (prefs.minSalary && (job.salary_max || job.salary_min)) {
    const top = job.salary_max || job.salary_min || 0;
    if (top >= prefs.minSalary) {
      score += 8;
      if (!reasons.some((r) => r.includes("RM"))) {
        reasons.unshift(`Meets RM ${prefs.minSalary.toLocaleString("en-MY")} target`);
      }
    } else {
      score -= 15;
      const msg = `Below RM ${prefs.minSalary.toLocaleString("en-MY")} target`;
      if (!flags.includes(msg)) flags.push(msg);
    }
  }

  return {
    effectiveScore: Math.max(0, Math.min(100, Math.round(score))),
    reasons: Array.from(new Set(reasons)).slice(0, 5),
    flags,
  };
}

function matchesUserPreferences(job, flags) {
  const prefs = state.prefs;
  const hay = `${job.title} ${job.company} ${job.description || ""} ${job.summary || ""}`.toLowerCase();

  if (prefs.hideMandarin && flags.includes("Mandarin required")) return false;
  if (prefs.hideAgency && flags.includes("Recruitment agency")) return false;
  if (prefs.hideContract && flags.includes("Contract role")) return false;

  if (prefs.exclude && prefs.exclude.length) {
    for (const kw of prefs.exclude) {
      if (kw && hay.includes(kw.toLowerCase())) return false;
    }
  }
  return true;
}

function getFilteredJobs() {
  const q = state.search.trim().toLowerCase();

  const evaluated = [];
  for (const job of state.jobs) {
    const track = getJobTrack(job.id);
    if (state.statusTab === "active") {
      if (track.status === "hidden") continue;
    } else if (track.status !== state.statusTab) {
      continue;
    }

    if (state.newOnly && !isJobNew(job)) continue;

    const evalInfo = evaluateJobWithPrefs(job);
    if (!matchesUserPreferences(job, evalInfo.flags)) continue;

    if (state.source !== "all" && job.source !== state.source) continue;
    if (state.workMode !== "all" && (job.work_mode || "unspecified") !== state.workMode) continue;

    if (state.salary === "listed" && !job.salary_text) continue;
    if (/^\d+$/.test(state.salary)) {
      const floor = Number(state.salary);
      const top = job.salary_max || job.salary_min || 0;
      if (top < floor) continue;
    }

    if (q) {
      const haystack = [
        job.title,
        job.company,
        job.location,
        job.summary,
        job.description,
        (job.skills || []).join(" "),
        job.query,
        track.note,
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) continue;
    }

    evaluated.push({ job, evalInfo });
  }

  evaluated.sort((a, b) => {
    if (state.sort === "recent") {
      return (b.job.posted_at || b.job.first_seen_at || "").localeCompare(
        a.job.posted_at || a.job.first_seen_at || ""
      );
    }
    if (state.sort === "salary") {
      return (
        (b.job.salary_max || b.job.salary_min || 0) -
        (a.job.salary_max || a.job.salary_min || 0)
      );
    }
    return b.evalInfo.effectiveScore - a.evalInfo.effectiveScore;
  });

  return evaluated;
}

function updateCounts() {
  const counts = { active: 0, saved: 0, applied: 0, interview: 0, hidden: 0, new: 0 };
  for (const job of state.jobs) {
    const st = getJobTrack(job.id).status;
    if (st !== "hidden") {
      counts.active += 1;
      if (isJobNew(job)) counts.new += 1;
    }
    if (Object.prototype.hasOwnProperty.call(counts, st)) counts[st] += 1;
  }
  for (const [key, val] of Object.entries(counts)) {
    const el = document.getElementById(`count-${key}`);
    if (el) el.textContent = String(val);
  }
}

function populateSourceFilter() {
  const select = document.getElementById("source-filter");
  const prev = select.value;
  const sources = Array.from(new Set(state.jobs.map((j) => j.source))).sort();
  select.innerHTML = '<option value="all">All sources</option>';
  for (const src of sources) {
    const opt = document.createElement("option");
    opt.value = src;
    opt.textContent = formatSource(src);
    select.appendChild(opt);
  }
  if (sources.includes(prev)) select.value = prev;
}

function renderPresets() {
  const row = document.getElementById("presets-row");
  if (!row) return;
  const presets = (state.prefs.presets || []).filter(Boolean);
  if (!presets.length) {
    row.innerHTML = "";
    return;
  }
  row.innerHTML = `
    <span class="presets-label">Quick live search:</span>
    ${presets
      .map(
        (role) =>
          `<button type="button" class="preset-chip" data-preset="${escapeHtml(role)}">${escapeHtml(
            role
          )}</button>`
      )
      .join("")}
  `;
  row.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const q = btn.dataset.preset;
      document.getElementById("search-input").value = q;
      runLiveSearch(q);
    });
  });
}

function renderList(items) {
  const container = document.getElementById("job-list");
  const summary = document.getElementById("result-summary");
  summary.textContent = `${items.length} ${items.length === 1 ? "job" : "jobs"} shown`;

  if (!items.length) {
    container.innerHTML = `
      <div class="empty-state">
        <p><strong>No matching jobs in this view.</strong></p>
        <p>Try clearing filters, clicking <strong>Search Live</strong> for a new keyword, or adjusting <strong>Preferences &amp; CV</strong>.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = items
    .map(({ job, evalInfo }) => {
      const track = getJobTrack(job.id);
      const selected = job.id === state.selectedId ? "selected" : "";
      const statusBadge =
        track.status && track.status !== "new"
          ? `<span class="tag tag-status">${escapeHtml(track.status)}${
              track.status === "applied" && track.appliedAt ? ` · ${escapeHtml(formatShortDate(track.appliedAt))}` : ""
            }</span>`
          : "";

      const appliedDays = track.status === "applied" ? daysSinceIsoDate(track.appliedAt) : null;
      const followUpBadge =
        appliedDays !== null && appliedDays >= 7
          ? `<span class="tag tag-followup">Follow up? (${appliedDays}d)</span>`
          : "";
      const interviewBadge = track.interviewDate
        ? `<span class="tag tag-interview">Interview: ${escapeHtml(formatShortDate(track.interviewDate))}</span>`
        : "";

      const salaryBadge = job.salary_text
        ? `<span class="tag tag-salary">${escapeHtml(job.salary_text)}</span>`
        : "";
      const modeBadge =
        job.work_mode && job.work_mode !== "unspecified"
          ? `<span class="tag">${escapeHtml(job.work_mode)}</span>`
          : "";
      const liveBadge = job.live ? `<span class="tag tag-live">Live</span>` : "";
      const newBadge = isJobNew(job) ? `<span class="tag tag-new">New</span>` : "";
      const flagBadge = evalInfo.flags.length
        ? `<span class="tag tag-warn">${escapeHtml(evalInfo.flags[0])}</span>`
        : "";

      return `
        <button type="button" class="job-card ${selected}" data-job-id="${escapeHtml(job.id)}" role="listitem">
          <div class="card-top">
            <div>
              <div class="card-title">${escapeHtml(job.title)}</div>
              <div class="card-company">${escapeHtml(job.company)} · ${escapeHtml(job.location)}</div>
            </div>
            <span class="score-badge ${scoreClass(evalInfo.effectiveScore)}" title="Match score out of 100">
              ${evalInfo.effectiveScore} match
            </span>
          </div>
          <div class="card-meta">
            <span class="tag">${escapeHtml(formatSource(job.source))}</span>
            ${newBadge}
            ${liveBadge}
            ${salaryBadge}
            ${modeBadge}
            ${flagBadge}
            ${statusBadge}
            ${followUpBadge}
            ${interviewBadge}
            <span class="tag">${escapeHtml(formatRelativeDate(job.posted_at || job.first_seen_at))}</span>
          </div>
        </button>
      `;
    })
    .join("");

  container.querySelectorAll(".job-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedId = btn.dataset.jobId;
      markJobSeen(state.selectedId);
      renderAll(true);
      maybeLoadFullLinkedInDetail(state.selectedId);
    });
  });
}

async function maybeLoadFullLinkedInDetail(jobId) {
  const job = state.jobs.find((j) => j.id === jobId);
  if (!job || job.source !== "linkedin") return;
  if ((job.description || "").trim().length > 80) return;
  if (job._detailAttempted) return;

  job._detailAttempted = true;
  state.detailLoadingId = jobId;
  renderAll();

  try {
    const resp = await fetch(`/api/job-detail?url=${encodeURIComponent(job.url)}`);
    if (resp.ok) {
      const data = await resp.json();
      if (data.description) {
        job.description = data.description;
      }
      if (job.work_mode === "unspecified" && data.work_mode && data.work_mode !== "unspecified") {
        job.work_mode = data.work_mode;
      }
      if (Array.isArray(data.red_flags) && data.red_flags.length) {
        job.red_flags = Array.from(new Set([...(job.red_flags || []), ...data.red_flags]));
      }
    }
  } catch {
    // Non-fatal: user can still open directly on LinkedIn
  } finally {
    if (state.detailLoadingId === jobId) {
      state.detailLoadingId = null;
    }
    renderAll();
  }
}

function renderCvMatchSection(job) {
  const cvResult = analyzeCvMatch(job);
  if (!cvResult) {
    return `
      <div class="detail-section">
        <div class="cv-match-card">
          <div class="cv-match-head">
            <span class="cv-match-label">CV Keyword Matcher</span>
            <button type="button" class="btn btn-sm" id="inline-open-cv-btn">Paste CV to compare</button>
          </div>
          <p class="helper-text">Paste your resume once in <strong>Preferences &amp; CV</strong> (stays 100% private in your browser) to see matching &amp; missing keywords for every role.</p>
        </div>
      </div>
    `;
  }

  if (cvResult.pct === null) {
    return "";
  }

  const matchedHtml = cvResult.matched.length
    ? `
      <div class="cv-group-label">Already on your CV (${cvResult.matched.length})</div>
      <div class="card-meta">
        ${cvResult.matched.map((k) => `<span class="tag cv-chip-hit">✓ ${escapeHtml(k)}</span>`).join("")}
      </div>
    `
    : "";

  const missingHtml = cvResult.missing.length
    ? `
      <div class="cv-group-label">Missing keywords to consider adding (${cvResult.missing.length})</div>
      <div class="card-meta">
        ${cvResult.missing.map((k) => `<span class="tag cv-chip-miss">+ ${escapeHtml(k)}</span>`).join("")}
      </div>
    `
    : `<p class="helper-text" style="margin-top:6px;">Great fit — your CV already covers the detected keywords for this role!</p>`;

  return `
    <div class="detail-section">
      <div class="cv-match-card">
        <div class="cv-match-head">
          <span class="cv-match-label">Private CV Keyword Match</span>
          <span class="score-badge ${scoreClass(cvResult.pct)}">${cvResult.pct}% CV match</span>
        </div>
        ${matchedHtml}
        ${missingHtml}
      </div>
    </div>
  `;
}

function renderDetail(items, openMobileDrawer = false) {
  const pane = document.getElementById("detail-pane");
  const entry = items.find((x) => x.job.id === state.selectedId) || items[0] || null;

  if (!entry) {
    pane.classList.remove("mobile-open");
    pane.innerHTML = `<div class="detail-empty">No job selected.</div>`;
    return;
  }

  const { job, evalInfo } = entry;
  state.selectedId = job.id;
  const track = getJobTrack(job.id);
  const statuses = ["new", "saved", "applied", "interview", "hidden"];

  const appliedDays = track.status === "applied" ? daysSinceIsoDate(track.appliedAt) : null;
  const showDatesRow = track.status === "applied" || track.status === "interview" || track.appliedAt || track.interviewDate;

  const datesHtml = showDatesRow
    ? `
      <div class="dates-row">
        <label class="date-field">
          <span>Applied date:</span>
          <input type="date" id="applied-date-input" class="date-input" value="${escapeHtml(track.appliedAt || "")}" />
        </label>
        <label class="date-field">
          <span>Interview date:</span>
          <input type="date" id="interview-date-input" class="date-input" value="${escapeHtml(track.interviewDate || "")}" />
        </label>
        ${
          appliedDays !== null && appliedDays >= 7
            ? `<span class="tag tag-followup">Applied ${appliedDays} days ago — good time to follow up!</span>`
            : ""
        }
      </div>
    `
    : "";

  const extraLinks = (job.extra_sources || [])
    .map(
      (s) =>
        `<a class="btn" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
          Also on ${escapeHtml(formatSource(s.source))} ↗
        </a>`
    )
    .join("");

  const reasonsHtml = evalInfo.reasons.length
    ? `
      <div class="detail-section">
        <h3>Why it stands out</h3>
        <ul class="highlights-list">
          ${evalInfo.reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>
      </div>
    `
    : "";

  const redFlagsHtml = evalInfo.flags.length
    ? `<div class="caution-box"><strong>Watch out:</strong> ${evalInfo.flags.map(escapeHtml).join(" · ")}</div>`
    : "";

  const skillsHtml = (job.skills || []).length
    ? `
      <div class="detail-section">
        <h3>Skills mentioned</h3>
        <div class="card-meta">
          ${job.skills.map((s) => `<span class="tag">${escapeHtml(s)}</span>`).join("")}
        </div>
      </div>
    `
    : "";

  const summaryBlock =
    job.summary && job.summary !== job.description
      ? `
        <div class="detail-section">
          <h3>Quick Summary</h3>
          <div class="description-body">${escapeHtml(job.summary)}</div>
        </div>
      `
      : "";

  const loadingBanner =
    state.detailLoadingId === job.id
      ? `<div class="loading-note">Loading full job description from LinkedIn…</div>`
      : "";

  const descriptionText =
    job.description || job.summary || "Open the original listing to view full details.";

  pane.innerHTML = `
    <button type="button" class="btn mobile-close-btn" id="close-mobile-detail">← Back to list</button>
    <div class="detail-header">
      <div>
        <h2 class="detail-title">${escapeHtml(job.title)}</h2>
        <div class="detail-company">${escapeHtml(job.company)} · ${escapeHtml(job.location)}</div>
      </div>
      <span class="score-badge ${scoreClass(evalInfo.effectiveScore)}">${evalInfo.effectiveScore}/100</span>
    </div>

    <div class="detail-actions">
      <a class="btn btn-primary" href="${escapeHtml(job.url)}" target="_blank" rel="noopener noreferrer" id="apply-btn">
        Open on ${escapeHtml(formatSource(job.source))} ↗
      </a>
      ${extraLinks}
    </div>

    <div class="tracker-row" aria-label="Application status tracker">
      <span class="tracker-label">Status:</span>
      ${statuses
        .map(
          (st) => `
        <button
          type="button"
          class="status-pill ${track.status === st ? "active" : ""}"
          data-set-status="${st}"
        >
          ${st.charAt(0).toUpperCase() + st.slice(1)}
        </button>
      `
        )
        .join("")}
    </div>

    ${datesHtml}

    <div class="detail-section">
      <div class="facts-grid">
        <div class="fact-box">
          <div class="fact-label">Salary</div>
          <div class="fact-value">${escapeHtml(job.salary_text || "Not disclosed")}</div>
        </div>
        <div class="fact-box">
          <div class="fact-label">Work Mode</div>
          <div class="fact-value">${escapeHtml((job.work_mode || "unspecified").replace(/^\w/, (c) => c.toUpperCase()))}</div>
        </div>
        <div class="fact-box">
          <div class="fact-label">Posted</div>
          <div class="fact-value">${escapeHtml(job.posted_at || formatRelativeDate(job.first_seen_at))}</div>
        </div>
        <div class="fact-box">
          <div class="fact-label">Job Type</div>
          <div class="fact-value">${escapeHtml(job.job_type || "Full-time")}</div>
        </div>
      </div>
    </div>

    ${renderCvMatchSection(job)}
    ${reasonsHtml}
    ${redFlagsHtml}
    ${skillsHtml}
    ${summaryBlock}

    <div class="detail-section">
      <h3>Role Details</h3>
      ${loadingBanner}
      <div class="description-body">${escapeHtml(descriptionText)}</div>
    </div>

    <div class="detail-section">
      <h3>Personal Notes</h3>
      <textarea
        id="job-notes-input"
        class="notes-input"
        placeholder="e.g. Applied on Monday, recruiter name, follow-up date, salary expectations…"
      >${escapeHtml(track.note || "")}</textarea>
    </div>
  `;

  if (openMobileDrawer && window.innerWidth <= 960) {
    pane.classList.add("mobile-open");
  }

  const closeBtn = document.getElementById("close-mobile-detail");
  if (closeBtn) {
    closeBtn.addEventListener("click", () => pane.classList.remove("mobile-open"));
  }

  const inlineCvBtn = document.getElementById("inline-open-cv-btn");
  if (inlineCvBtn) {
    inlineCvBtn.addEventListener("click", openPrefsDrawer);
  }

  pane.querySelectorAll("[data-set-status]").forEach((btn) => {
    btn.addEventListener("click", () => setJobStatus(job.id, btn.dataset.setStatus));
  });

  const appliedInput = document.getElementById("applied-date-input");
  if (appliedInput) {
    appliedInput.addEventListener("change", (e) => setJobDateField(job.id, "appliedAt", e.target.value));
  }

  const interviewInput = document.getElementById("interview-date-input");
  if (interviewInput) {
    interviewInput.addEventListener("change", (e) =>
      setJobDateField(job.id, "interviewDate", e.target.value)
    );
  }

  const notesEl = document.getElementById("job-notes-input");
  if (notesEl) {
    notesEl.addEventListener("input", (e) => setJobNote(job.id, e.target.value));
  }
}

function renderAll(openMobileDrawer = false) {
  updateCounts();
  const filtered = getFilteredJobs();
  if (!filtered.some((x) => x.job.id === state.selectedId)) {
    state.selectedId = filtered[0] ? filtered[0].job.id : null;
  }
  renderList(filtered);
  renderDetail(filtered, openMobileDrawer);
}

function setLiveStatus(message, isError = false) {
  const el = document.getElementById("live-status");
  if (!el) return;
  if (!message) {
    el.hidden = true;
    el.textContent = "";
    el.classList.remove("error");
    return;
  }
  el.hidden = false;
  el.textContent = message;
  el.classList.toggle("error", Boolean(isError));
}

function mergeLiveJobs(incoming) {
  const byId = new Map(state.jobs.map((j) => [j.id, j]));
  let added = 0;

  for (const job of incoming) {
    const existing = byId.get(job.id);
    if (!existing) {
      byId.set(job.id, job);
      added += 1;
    } else {
      byId.set(job.id, {
        ...existing,
        live: true,
        query: job.query || existing.query,
        salary_min: existing.salary_min ?? job.salary_min,
        salary_max: existing.salary_max ?? job.salary_max,
        salary_text: existing.salary_text || job.salary_text,
        description:
          (job.description || "").length > (existing.description || "").length
            ? job.description
            : existing.description,
        red_flags: Array.from(new Set([...(existing.red_flags || []), ...(job.red_flags || [])])),
      });
    }
  }

  state.jobs = Array.from(byId.values());
  return added;
}

async function runLiveSearch(query) {
  const trimmed = (query || "").trim();
  if (trimmed.length < 2) {
    setLiveStatus("Enter a job title or keyword (at least 2 characters) to search live.", true);
    return;
  }

  const btn = document.getElementById("live-search-btn");
  btn.disabled = true;
  btn.textContent = "Searching…";
  setLiveStatus(`Searching live KL & Selangor jobs for "${trimmed}"…`);

  try {
    const resp = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, { cache: "no-store" });
    if (resp.status === 404) {
      setLiveStatus(
        "Live search runs automatically once deployed on Cloudflare (or locally via `npx wrangler dev`).",
        true
      );
      return;
    }
    const data = await resp.json();
    if (!resp.ok) {
      throw new Error(data.error || `HTTP ${resp.status}`);
    }

    const incoming = data.jobs || [];
    const added = mergeLiveJobs(incoming);
    populateSourceFilter();
    state.search = trimmed;
    document.getElementById("search-input").value = trimmed;
    renderAll();

    const breakdown = Object.entries(data.sources_status || {})
      .filter(([, v]) => typeof v === "number" && v > 0)
      .map(([k, v]) => `${formatSource(k)}: ${v}`)
      .join(", ");

    const cacheNote = data.cached ? " (cached <5m)" : "";
    setLiveStatus(
      `Live search for "${trimmed}" found ${incoming.length} KL & Selangor jobs (${added} new${
        breakdown ? ` · ${breakdown}` : ""
      })${cacheNote}.`
    );
  } catch (err) {
    setLiveStatus(`Live search failed: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = "Search Live";
  }
}

/* ---------- Export CSV ---------- */

function csvEscape(val) {
  const s = String(val ?? "").replace(/\r?\n/g, " ");
  if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

function exportTrackerCsv() {
  const trackedJobs = state.jobs.filter((j) => {
    const t = getJobTrack(j.id);
    return t.status && t.status !== "new" && t.status !== "hidden";
  });
  const rowsToExport = trackedJobs.length ? trackedJobs : state.jobs;

  const headers = [
    "Title",
    "Company",
    "Location",
    "Source",
    "Status",
    "Applied Date",
    "Interview Date",
    "Salary",
    "Work Mode",
    "Match Score",
    "Notes",
    "URL",
  ];

  const lines = [headers.join(",")];
  for (const job of rowsToExport) {
    const tr = getJobTrack(job.id);
    const ev = evaluateJobWithPrefs(job);
    lines.push(
      [
        job.title,
        job.company,
        job.location,
        formatSource(job.source),
        tr.status || "new",
        tr.appliedAt || "",
        tr.interviewDate || "",
        job.salary_text || "",
        job.work_mode || "",
        ev.effectiveScore,
        tr.note || "",
        job.url,
      ]
        .map(csvEscape)
        .join(",")
    );
  }

  const blob = new Blob(["\uFEFF" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `elvi-job-tracker-${todayIsoDate()}.csv`;
  link.click();
  URL.revokeObjectURL(url);

  setLiveStatus(
    trackedJobs.length
      ? `Exported ${trackedJobs.length} tracked jobs (Saved/Applied/Interview) to CSV.`
      : `Exported all ${rowsToExport.length} jobs to CSV.`
  );
}

/* ---------- Preferences Drawer & Optional Cloudflare KV Sync ---------- */

function parseCsvList(str) {
  return String(str || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function openPrefsDrawer() {
  document.getElementById("pref-cv-text").value = state.cvText || "";
  document.getElementById("pref-presets").value = (state.prefs.presets || []).join(", ");
  document.getElementById("pref-must-have").value = (state.prefs.mustHave || []).join(", ");
  document.getElementById("pref-exclude").value = (state.prefs.exclude || []).join(", ");
  document.getElementById("pref-min-salary").value = state.prefs.minSalary || "";
  document.getElementById("pref-hide-mandarin").checked = Boolean(state.prefs.hideMandarin);
  document.getElementById("pref-hide-agency").checked = Boolean(state.prefs.hideAgency);
  document.getElementById("pref-hide-contract").checked = Boolean(state.prefs.hideContract);
  document.getElementById("pref-sync-code").value = state.prefs.syncCode || "";

  document.getElementById("prefs-backdrop").hidden = false;
  document.getElementById("prefs-drawer").hidden = false;
  checkKvStatus();
}

function closePrefsDrawer() {
  document.getElementById("prefs-backdrop").hidden = true;
  document.getElementById("prefs-drawer").hidden = true;
}

async function checkKvStatus() {
  const el = document.getElementById("kv-status-text");
  if (!el) return;
  try {
    const resp = await fetch("/api/tracker?ping=1", { cache: "no-store" });
    if (!resp.ok) throw new Error();
    const data = await resp.json();
    state.kvAvailable = Boolean(data.available);
    if (state.kvAvailable) {
      el.textContent = "Cloudflare KV connected — enter any private code below to sync across devices.";
    } else {
      el.textContent =
        "Cloud sync is optional: bind a free Cloudflare KV namespace named TRACKER_KV in Worker Settings → Bindings to enable phone ↔ laptop sync.";
    }
  } catch {
    state.kvAvailable = false;
    el.textContent = "Running locally — tracker & preferences are saved in this browser.";
  }
}

function scheduleCloudPush() {
  if (!state.kvAvailable || !state.prefs.syncCode || state.prefs.syncCode.trim().length < 6) return;
  clearTimeout(state.syncTimer);
  state.syncTimer = setTimeout(() => pushToCloud(true), 800);
}

async function pushToCloud(silent = false) {
  const code = (state.prefs.syncCode || "").trim();
  if (code.length < 6) return;
  try {
    const resp = await fetch(`/api/tracker?key=${encodeURIComponent(code)}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ tracker: state.tracker, prefs: state.prefs }),
    });
    const data = await resp.json();
    if (!silent) {
      if (data.saved) {
        setLiveStatus("Synced Saved/Applied tracker & preferences to Cloudflare KV.");
      } else if (data.available === false) {
        setLiveStatus("Bind a free KV namespace named TRACKER_KV in Cloudflare to enable cloud sync.", true);
      } else if (data.error) {
        setLiveStatus(data.error, true);
      }
    }
  } catch {
    if (!silent) setLiveStatus("Could not reach cloud sync endpoint.", true);
  }
}

async function pullAndMergeFromCloud(silent = false) {
  const code = (state.prefs.syncCode || "").trim();
  if (code.length < 6) {
    if (!silent) setLiveStatus("Enter a private sync code (at least 6 characters).", true);
    return;
  }
  try {
    const resp = await fetch(`/api/tracker?key=${encodeURIComponent(code)}`, { cache: "no-store" });
    const data = await resp.json();
    state.kvAvailable = Boolean(data.available);
    if (!data.available) {
      if (!silent) {
        setLiveStatus("Bind a free KV namespace named TRACKER_KV in Cloudflare to enable cloud sync.", true);
      }
      return;
    }
    if (data.found) {
      for (const [id, remote] of Object.entries(data.tracker || {})) {
        const local = state.tracker[id];
        if (!local || (remote.updatedAt || "") > (local.updatedAt || "")) {
          state.tracker[id] = remote;
        }
      }
      if (data.prefs) {
        state.prefs = { ...DEFAULT_PREFS, ...data.prefs, syncCode: code };
        localStorage.setItem(PREFS_KEY, JSON.stringify(state.prefs));
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.tracker));
      renderPresets();
      renderAll();
    }
    await pushToCloud(silent);
  } catch {
    if (!silent) setLiveStatus("Cloud sync failed.", true);
  }
}

function wireEvents() {
  document.getElementById("live-search-form").addEventListener("submit", (e) => {
    e.preventDefault();
    runLiveSearch(document.getElementById("search-input").value);
  });

  document.getElementById("search-input").addEventListener("input", (e) => {
    state.search = e.target.value;
    renderAll();
  });

  document.getElementById("source-filter").addEventListener("change", (e) => {
    state.source = e.target.value;
    renderAll();
  });

  document.getElementById("workmode-filter").addEventListener("change", (e) => {
    state.workMode = e.target.value;
    renderAll();
  });

  document.getElementById("salary-filter").addEventListener("change", (e) => {
    state.salary = e.target.value;
    renderAll();
  });

  document.getElementById("sort-select").addEventListener("change", (e) => {
    state.sort = e.target.value;
    renderAll();
  });

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
      btn.classList.add("active");
      state.statusTab = btn.dataset.status;
      renderAll();
    });
  });

  document.getElementById("new-only-btn").addEventListener("click", (e) => {
    state.newOnly = !state.newOnly;
    e.currentTarget.classList.toggle("active", state.newOnly);
    e.currentTarget.setAttribute("aria-pressed", String(state.newOnly));
    renderAll();
  });

  document.getElementById("mark-seen-btn").addEventListener("click", () => {
    markAllCurrentSeen();
    setLiveStatus("Marked all loaded jobs as seen.");
  });

  document.getElementById("open-prefs-btn").addEventListener("click", openPrefsDrawer);
  document.getElementById("close-prefs-btn").addEventListener("click", closePrefsDrawer);
  document.getElementById("prefs-backdrop").addEventListener("click", closePrefsDrawer);

  document.getElementById("prefs-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const minSalRaw = document.getElementById("pref-min-salary").value.trim();
    state.cvText = document.getElementById("pref-cv-text").value.trim();
    saveCvText();

    state.prefs = {
      presets: parseCsvList(document.getElementById("pref-presets").value),
      mustHave: parseCsvList(document.getElementById("pref-must-have").value),
      exclude: parseCsvList(document.getElementById("pref-exclude").value),
      minSalary: minSalRaw ? Number(minSalRaw) : null,
      hideMandarin: document.getElementById("pref-hide-mandarin").checked,
      hideAgency: document.getElementById("pref-hide-agency").checked,
      hideContract: document.getElementById("pref-hide-contract").checked,
      syncCode: document.getElementById("pref-sync-code").value.trim(),
    };
    savePrefs();
    renderPresets();
    renderAll();
    closePrefsDrawer();
    setLiveStatus("Preferences & private CV saved.");
  });

  document.getElementById("reset-prefs-btn").addEventListener("click", () => {
    state.prefs = { ...DEFAULT_PREFS, presets: state.meta.queries || DEFAULT_PREFS.presets };
    savePrefs();
    renderPresets();
    renderAll();
    openPrefsDrawer();
  });

  document.getElementById("sync-now-btn").addEventListener("click", () => {
    state.prefs.syncCode = document.getElementById("pref-sync-code").value.trim();
    savePrefs();
    pullAndMergeFromCloud(false);
  });

  document.getElementById("export-csv-btn").addEventListener("click", exportTrackerCsv);

  document.getElementById("export-tracker-btn").addEventListener("click", () => {
    const blob = new Blob(
      [JSON.stringify({ tracker: state.tracker, prefs: state.prefs }, null, 2)],
      { type: "application/json" }
    );
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `elvi-job-backup-${todayIsoDate()}.json`;
    link.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("import-tracker-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed && typeof parsed === "object") {
        if (parsed.tracker) {
          state.tracker = { ...state.tracker, ...parsed.tracker };
          if (parsed.prefs) {
            state.prefs = { ...DEFAULT_PREFS, ...parsed.prefs };
            savePrefs();
          }
        } else {
          state.tracker = { ...state.tracker, ...parsed };
        }
        saveTracker();
        renderPresets();
        renderAll();
      }
    } catch {
      alert("Invalid backup JSON file.");
    } finally {
      e.target.value = "";
    }
  });
}

async function init() {
  wireEvents();
  try {
    const resp = await fetch("data/jobs.json", { cache: "no-store" });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const payload = await resp.json();
    state.meta = payload.meta || {};
    state.jobs = payload.jobs || [];

    if (!loadJson(PREFS_KEY, null) && Array.isArray(state.meta.queries) && state.meta.queries.length) {
      state.prefs.presets = state.meta.queries.map((q) =>
        q.replace(/\b\w/g, (c) => c.toUpperCase())
      );
    }

    document.getElementById("app-title").textContent = "Elvi Job Finder";

    const updatedEl = document.getElementById("last-updated");
    if (state.meta.generated_at) {
      const dt = new Date(state.meta.generated_at);
      updatedEl.textContent = `Updated ${dt.toLocaleString("en-MY", {
        day: "numeric",
        month: "short",
        hour: "2-digit",
        minute: "2-digit",
      })}`;
    } else {
      updatedEl.textContent = `${state.jobs.length} jobs loaded`;
    }

    if (!state.hasSeenHistory && state.jobs.length) {
      for (const j of state.jobs) state.seenIds.add(j.id);
      saveSeen();
    }

    populateSourceFilter();
    renderPresets();
    renderAll();

    if (state.prefs.syncCode && state.prefs.syncCode.length >= 6) {
      pullAndMergeFromCloud(true);
    }
  } catch (err) {
    document.getElementById("last-updated").textContent = "Waiting for first data run";
    document.getElementById("job-list").innerHTML = `
      <div class="empty-state">
        <p><strong>Could not load <code>docs/data/jobs.json</code>.</strong></p>
        <p>Run <code>python -m src.main</code> to fetch jobs, then open this folder via <code>npx wrangler dev</code> or Cloudflare.</p>
      </div>
    `;
    console.error(err);
  }
}

init();
