const STORAGE_KEY = "my_job_finder_tracker_v1";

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
  glints_alert: "Glints",
};

const state = {
  meta: {},
  jobs: [],
  tracker: loadTracker(),
  statusTab: "active",
  search: "",
  source: "all",
  workMode: "all",
  salary: "all",
  sort: "score",
  selectedId: null,
};

function loadTracker() {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveTracker() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(state.tracker));
}

function getJobTrack(jobId) {
  return state.tracker[jobId] || { status: "new", note: "" };
}

function setJobStatus(jobId, status) {
  const prev = getJobTrack(jobId);
  state.tracker[jobId] = { ...prev, status, updatedAt: new Date().toISOString() };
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

function getFilteredJobs() {
  const q = state.search.trim().toLowerCase();

  const filtered = state.jobs.filter((job) => {
    const track = getJobTrack(job.id);
    if (state.statusTab === "active") {
      if (track.status === "hidden") return false;
    } else if (track.status !== state.statusTab) {
      return false;
    }

    if (state.source !== "all" && job.source !== state.source) return false;
    if (state.workMode !== "all" && (job.work_mode || "unspecified") !== state.workMode) return false;

    if (state.salary === "listed" && !job.salary_text) return false;
    if (/^\d+$/.test(state.salary)) {
      const floor = Number(state.salary);
      const top = job.salary_max || job.salary_min || 0;
      if (top < floor) return false;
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
      if (!haystack.includes(q)) return false;
    }

    return true;
  });

  filtered.sort((a, b) => {
    if (state.sort === "recent") {
      return (b.posted_at || b.first_seen_at || "").localeCompare(a.posted_at || a.first_seen_at || "");
    }
    if (state.sort === "salary") {
      return (b.salary_max || b.salary_min || 0) - (a.salary_max || a.salary_min || 0);
    }
    return (b.score || 0) - (a.score || 0);
  });

  return filtered;
}

function updateCounts() {
  const counts = { active: 0, saved: 0, applied: 0, interview: 0, hidden: 0 };
  for (const job of state.jobs) {
    const st = getJobTrack(job.id).status;
    if (st !== "hidden") counts.active += 1;
    if (Object.prototype.hasOwnProperty.call(counts, st)) counts[st] += 1;
  }
  for (const [key, val] of Object.entries(counts)) {
    const el = document.getElementById(`count-${key}`);
    if (el) el.textContent = String(val);
  }
}

function populateSourceFilter() {
  const select = document.getElementById("source-filter");
  const sources = Array.from(new Set(state.jobs.map((j) => j.source))).sort();
  select.innerHTML = '<option value="all">All sources</option>';
  for (const src of sources) {
    const opt = document.createElement("option");
    opt.value = src;
    opt.textContent = formatSource(src);
    select.appendChild(opt);
  }
}

function renderList(jobs) {
  const container = document.getElementById("job-list");
  const summary = document.getElementById("result-summary");
  summary.textContent = `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"} shown`;

  if (!jobs.length) {
    container.innerHTML = `
      <div class="empty-state">
        <p><strong>No matching jobs in this view.</strong></p>
        <p>Try clearing filters, switching tabs, or updating your search queries in <code>config.yaml</code>.</p>
      </div>
    `;
    return;
  }

  container.innerHTML = jobs
    .map((job) => {
      const track = getJobTrack(job.id);
      const selected = job.id === state.selectedId ? "selected" : "";
      const statusBadge =
        track.status && track.status !== "new"
          ? `<span class="tag tag-status">${escapeHtml(track.status)}</span>`
          : "";
      const salaryBadge = job.salary_text
        ? `<span class="tag tag-salary">${escapeHtml(job.salary_text)}</span>`
        : "";
      const modeBadge =
        job.work_mode && job.work_mode !== "unspecified"
          ? `<span class="tag">${escapeHtml(job.work_mode)}</span>`
          : "";
      const liveBadge = job.live ? `<span class="tag tag-live">Live</span>` : "";

      return `
        <button type="button" class="job-card ${selected}" data-job-id="${escapeHtml(job.id)}" role="listitem">
          <div class="card-top">
            <div>
              <div class="card-title">${escapeHtml(job.title)}</div>
              <div class="card-company">${escapeHtml(job.company)} · ${escapeHtml(job.location)}</div>
            </div>
            <span class="score-badge ${scoreClass(job.score)}" title="Match score out of 100">
              ${job.score} match
            </span>
          </div>
          <div class="card-meta">
            <span class="tag">${escapeHtml(formatSource(job.source))}</span>
            ${liveBadge}
            ${salaryBadge}
            ${modeBadge}
            ${statusBadge}
            <span class="tag">${escapeHtml(formatRelativeDate(job.posted_at || job.first_seen_at))}</span>
          </div>
        </button>
      `;
    })
    .join("");

  container.querySelectorAll(".job-card").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.selectedId = btn.dataset.jobId;
      renderAll(true);
    });
  });
}

function renderDetail(jobs, openMobileDrawer = false) {
  const pane = document.getElementById("detail-pane");
  const job = jobs.find((j) => j.id === state.selectedId) || jobs[0] || null;

  if (!job) {
    pane.classList.remove("mobile-open");
    pane.innerHTML = `<div class="detail-empty">No job selected.</div>`;
    return;
  }

  state.selectedId = job.id;
  const track = getJobTrack(job.id);
  const statuses = ["new", "saved", "applied", "interview", "hidden"];

  const extraLinks = (job.extra_sources || [])
    .map(
      (s) =>
        `<a class="btn" href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">
          Also on ${escapeHtml(formatSource(s.source))} ↗
        </a>`
    )
    .join("");

  const reasonsHtml = (job.match_reasons || []).length
    ? `
      <div class="detail-section">
        <h3>Why it stands out</h3>
        <ul class="highlights-list">
          ${job.match_reasons.map((r) => `<li>${escapeHtml(r)}</li>`).join("")}
        </ul>
      </div>
    `
    : "";

  const redFlagsHtml = (job.red_flags || []).length
    ? `<div class="caution-box"><strong>Watch out:</strong> ${job.red_flags.map(escapeHtml).join(" · ")}</div>`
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

  const descriptionText = job.description || job.summary || "Open the original listing to view full details.";

  pane.innerHTML = `
    <button type="button" class="btn mobile-close-btn" id="close-mobile-detail">← Back to list</button>
    <div class="detail-header">
      <div>
        <h2 class="detail-title">${escapeHtml(job.title)}</h2>
        <div class="detail-company">${escapeHtml(job.company)} · ${escapeHtml(job.location)}</div>
      </div>
      <span class="score-badge ${scoreClass(job.score)}">${job.score}/100</span>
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

    ${reasonsHtml}
    ${redFlagsHtml}
    ${skillsHtml}
    ${summaryBlock}

    <div class="detail-section">
      <h3>Role Details</h3>
      <div class="description-body">${escapeHtml(descriptionText)}</div>
    </div>

    <div class="detail-section">
      <h3>Personal Notes (saved locally in this browser)</h3>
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

  pane.querySelectorAll("[data-set-status]").forEach((btn) => {
    btn.addEventListener("click", () => setJobStatus(job.id, btn.dataset.setStatus));
  });

  const notesEl = document.getElementById("job-notes-input");
  if (notesEl) {
    notesEl.addEventListener("input", (e) => setJobNote(job.id, e.target.value));
  }
}

function renderAll(openMobileDrawer = false) {
  updateCounts();
  const filtered = getFilteredJobs();
  if (!filtered.some((j) => j.id === state.selectedId)) {
    state.selectedId = filtered[0] ? filtered[0].id : null;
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
      const merged = {
        ...existing,
        live: true,
        salary_min: existing.salary_min ?? job.salary_min,
        salary_max: existing.salary_max ?? job.salary_max,
        salary_text: existing.salary_text || job.salary_text,
        description:
          (job.description || "").length > (existing.description || "").length
            ? job.description
            : existing.description,
      };
      byId.set(job.id, merged);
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
        "Live search runs automatically once deployed on Cloudflare Pages (or locally via `npx wrangler pages dev docs`).",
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

  document.getElementById("export-tracker-btn").addEventListener("click", () => {
    const blob = new Blob([JSON.stringify(state.tracker, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `job-tracker-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(url);
  });

  document.getElementById("import-tracker-input").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      if (parsed && typeof parsed === "object") {
        state.tracker = { ...state.tracker, ...parsed };
        saveTracker();
        renderAll();
      }
    } catch {
      alert("Invalid tracker JSON file.");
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

    if (state.meta.candidate_name) {
      document.getElementById("app-title").textContent = `${state.meta.candidate_name}'s Job Finder`;
    }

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

    populateSourceFilter();
    renderAll();
  } catch (err) {
    document.getElementById("last-updated").textContent = "Waiting for first data run";
    document.getElementById("job-list").innerHTML = `
      <div class="empty-state">
        <p><strong>Could not load <code>docs/data/jobs.json</code>.</strong></p>
        <p>Run <code>python -m src.main</code> to fetch jobs, then open this folder via a local server (<code>python -m http.server -d docs 8000</code>) or GitHub Pages.</p>
      </div>
    `;
    console.error(err);
  }
}

init();
