import { detectMalaysiaRedFlags } from "./job-detail.js";
import { fetchAllRecruitersLive } from "./recruiters.js";

/**
 * Cloudflare Pages Function: GET /api/search?q=<keyword>
 *
 * Fetches fresh Malaysia jobs on-demand (strictly filtered to Kuala Lumpur & Selangor)
 * from Hiredly Malaysia, LinkedIn public guest search, and JobStreet (best-effort),
 * with a 5-minute edge cache to keep searches fast and avoid rate limits.
 */

const KL_SELANGOR_ALIASES = [
  "kuala lumpur",
  "wp kuala lumpur",
  "w.p. kuala lumpur",
  "federal territory of kuala lumpur",
  "klcc",
  "bangsar",
  "mont kiara",
  "bukit bintang",
  "cheras",
  "kepong",
  "setapak",
  "wangsa maju",
  "brickfields",
  "mid valley",
  "kl sentral",
  "sri hartamas",
  "taman tun dr ismail",
  "ttdi",
  "bukit jalil",
  "kl eco city",
  "m14",
  "selangor",
  "petaling jaya",
  "subang jaya",
  "subang",
  "shah alam",
  "puchong",
  "cyberjaya",
  "damansara",
  "klang",
  "ampang",
  "kajang",
  "bangi",
  "seri kembangan",
  "sunway",
  "bandar sunway",
  "setia alam",
  "rawang",
  "sepang",
  "sungai buloh",
  "batu caves",
  "gombak",
  "puncak alam",
  "usj",
  "kota damansara",
  "mutiara damansara",
  "ara damansara",
  "m10",
];

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-MY,en;q=0.9",
};

function decodeHtml(input) {
  return String(input || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&nbsp;/g, " ");
}

function stripTags(input) {
  return decodeHtml(String(input || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function isKlOrSelangor(location) {
  const low = String(location || "").toLowerCase();
  return KL_SELANGOR_ALIASES.some((alias) => low.includes(alias));
}

function inferWorkMode(text) {
  const s = String(text || "");
  if (/\b(hybrid|flexible work|flexi[\s-]?work)\b/i.test(s)) return "hybrid";
  if (/\b(remote|work from home|wfh|telecommute)\b/i.test(s)) return "remote";
  if (/\b(on[\s-]?site|onsite|in[\s-]?office)\b/i.test(s)) return "on-site";
  return "unspecified";
}

function parseSalaryMyr(raw) {
  const text = String(raw || "").trim();
  if (!text || /^(undisclosed|negotiable|competitive|n\/a|none|tbd)$/i.test(text)) {
    return { salary_min: null, salary_max: null, salary_text: "" };
  }
  const nums = [];
  const re = /(\d+(?:[.,]\d+)?)\s*(k)?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    let val = parseFloat(m[1].replace(/,/g, ""));
    if (Number.isNaN(val)) continue;
    if (m[2]) val *= 1000;
    const rounded = Math.round(val);
    if (rounded >= 800) nums.push(rounded);
  }
  if (!nums.length) return { salary_min: null, salary_max: null, salary_text: "" };
  const yearly = /\b(year|yearly|annum|annual|p\.a\.)\b/i.test(text);
  const monthly = yearly ? nums.map((n) => Math.round(n / 12)) : nums;
  const sMin = Math.min(...monthly);
  const sMax = Math.max(...monthly);
  const salaryText =
    sMin === sMax ? `RM ${sMin.toLocaleString("en-MY")}/mo` : `RM ${sMin.toLocaleString("en-MY")} – RM ${sMax.toLocaleString("en-MY")}/mo`;
  return { salary_min: sMin, salary_max: sMax, salary_text: salaryText };
}

function makeDedupId(title, company, url) {
  const norm = (s) =>
    String(s || "")
      .toLowerCase()
      .replace(/\b(sdn\.?\s*bhd\.?|bhd\.?|berhad|pte\.?\s*ltd\.?|ltd\.?|inc\.?|llc|malaysia)\b/gi, " ")
      .replace(/[^a-z0-9\s]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  const basis = `${norm(company)}::${norm(title)}` || norm(url);
  // Deterministic lightweight FNV-1a hex hash (Edge-safe, zero deps)
  let h1 = 0x811c9dc5;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < basis.length; i++) {
    const ch = basis.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ (ch + i), 0x01000193) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function scoreLiveJob(job, query) {
  let score = 50;
  const reasons = [];
  const titleLow = (job.title || "").toLowerCase();
  const locLow = (job.location || "").toLowerCase();

  if (locLow.includes("kuala lumpur") || locLow.includes("m14") || locLow.includes("kl")) {
    score += 10;
    reasons.push("Location: Kuala Lumpur");
  } else if (isKlOrSelangor(locLow)) {
    score += 10;
    reasons.push("Location: Selangor");
  }

  const tokens = query
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  if (tokens.some((tok) => titleLow.includes(tok))) {
    score += 12;
    reasons.push(`Matches search '${query}'`);
  }

  if (job.salary_text) {
    score += 3;
    reasons.push("Salary listed");
  }
  if (job.description && job.description.length > 120) {
    score += 2;
  }
  if (job.posted_at) {
    const days = (Date.now() - new Date(`${job.posted_at}T00:00:00`).getTime()) / (1000 * 60 * 60 * 24);
    if (!Number.isNaN(days) && days <= 3) {
      score += 4;
      reasons.push("Posted recently");
    } else if (!Number.isNaN(days) && days > 180) {
      score -= 12;
    }
  }
  if (job.work_mode === "remote" || job.work_mode === "hybrid") {
    score += 5;
    reasons.push(`${job.work_mode.charAt(0).toUpperCase() + job.work_mode.slice(1)} option`);
  }

  job.score = Math.min(100, Math.max(0, score));
  job.match_reasons = reasons;
  job.red_flags = detectMalaysiaRedFlags({
    title: job.title,
    company: job.company,
    description: job.description || job.summary || "",
    jobType: job.job_type || "",
  });
  return job;
}

export async function fetchHiredlyLive(query) {
  const slugQuery = query
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (!slugQuery) return [];

  const urls = [
    `https://my.hiredly.com/jobs/kuala-lumpur/${encodeURIComponent(slugQuery)}-jobs`,
    `https://my.hiredly.com/jobs/selangor/${encodeURIComponent(slugQuery)}-jobs`,
  ];

  const responses = await Promise.allSettled(
    urls.map((u) =>
      fetch(u, {
        headers: { ...BROWSER_HEADERS, Accept: "text/html,application/xhtml+xml" },
      }).then((r) => (r.ok ? r.text() : ""))
    )
  );

  const qTokens = query
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3);

  const jobs = [];
  const seenSlugs = new Set();
  const nowIso = new Date().toISOString();

  for (const res of responses) {
    if (res.status !== "fulfilled" || !res.value) continue;
    const match = res.value.match(/<script id="__NEXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
    if (!match) continue;

    let payload;
    try {
      payload = JSON.parse(match[1]);
    } catch {
      continue;
    }

    const rawJobs = payload?.props?.pageProps?.jobs || [];
    for (const item of rawJobs) {
      if (!item || item.expired || item.active === false) continue;
      const title = String(item.title || "").trim();
      const slug = String(item.slug || "").trim();
      if (!title || !slug || seenSlugs.has(slug)) continue;
      if (/\bintern(ship)?\b/i.test(title)) continue;

      const summary = decodeHtml(String(item.gptSummary || "").trim());
      if (item.boosted && qTokens.length) {
        const hay = `${title} ${summary}`.toLowerCase();
        if (!qTokens.some((tok) => hay.includes(tok))) continue;
      }

      const state = String(item.stateRegion || "").trim();
      const rawLoc = String(item.location || "").trim();
      const location = state ? `${state}, Malaysia` : rawLoc || "Malaysia";
      if (!isKlOrSelangor(`${state} ${rawLoc}`)) continue;

      seenSlugs.add(slug);
      const company =
        String(item.company?.name || item.aggregatedCompanyName || "Unknown Company").trim();
      const salary = parseSalaryMyr(item.salary);
      const externalUrl = String(item.externalJobUrl || "").trim();
      const jobUrl = externalUrl.startsWith("http")
        ? externalUrl
        : `https://my.hiredly.com/jobs/${slug}`;
      const postedAt = String(item.activeAt || "").split("T")[0];
      const skills = Array.isArray(item.skills)
        ? item.skills
            .map((s) => (typeof s === "string" ? s : s?.name || ""))
            .filter(Boolean)
            .slice(0, 8)
        : [];

      jobs.push(
        scoreLiveJob(
          {
            id: makeDedupId(title, company, jobUrl),
            title,
            company,
            location,
            url: jobUrl,
            source: "hiredly",
            description: summary,
            summary,
            ...salary,
            job_type: String(item.jobType || "Full-Time").trim(),
            work_mode: inferWorkMode(`${title} ${rawLoc} ${summary}`),
            posted_at: postedAt,
            first_seen_at: nowIso,
            scraped_at: nowIso,
            query,
            skills,
            extra_sources: [],
            score: 50,
            ai_score: null,
            match_reasons: [],
            red_flags: [],
            live: true,
          },
          query
        )
      );
      if (jobs.length >= 25) return jobs;
    }
  }
  return jobs;
}

export async function fetchLinkedInLive(query) {
  const encodedQ = encodeURIComponent(query);
  const encodedLoc = encodeURIComponent("Kuala Lumpur, Malaysia");
  const candidateUrls = [
    `https://my.linkedin.com/jobs/search?keywords=${encodedQ}&location=${encodedLoc}&f_TPR=r604800`,
    `https://my.linkedin.com/jobs-guest/jobs/api/seeMoreJobPostings/search?keywords=${encodedQ}&location=${encodedLoc}&f_TPR=r604800&start=0`,
  ];

  let html = "";
  let lastStatus = 0;
  for (const url of candidateUrls) {
    const resp = await fetch(url, {
      headers: {
        ...BROWSER_HEADERS,
        Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
      },
    });
    lastStatus = resp.status;
    if (resp.ok) {
      const text = await resp.text();
      if (text.includes("base-card ")) {
        html = text;
        break;
      }
    }
  }

  if (!html) {
    throw new Error(`HTTP ${lastStatus || 429}`);
  }

  const chunks = html.split('<div class="base-card ').slice(1);
  const nowIso = new Date().toISOString();
  const jobs = [];

  for (const chunk of chunks) {
    const linkMatch = chunk.match(/class="base-card__full-link[^"]*"[^>]*href="([^"]+)"/i);
    const titleMatch = chunk.match(/class="base-search-card__title"[^>]*>([\s\S]*?)<\/h3>/i);
    const compMatch = chunk.match(/class="base-search-card__subtitle"[^>]*>([\s\S]*?)<\/h4>/i);
    const locMatch = chunk.match(/class="job-search-card__location"[^>]*>([\s\S]*?)<\/span>/i);
    const timeMatch = chunk.match(/<time[^>]*datetime="([^"]+)"/i);

    const title = stripTags(titleMatch?.[1] || "");
    const rawUrl = decodeHtml(linkMatch?.[1] || "").split("?")[0];
    if (!title || !rawUrl) continue;

    const company = stripTags(compMatch?.[1] || "") || "Unknown Company";
    const location = stripTags(locMatch?.[1] || "") || "Kuala Lumpur, Malaysia";
    if (!isKlOrSelangor(location)) continue;

    const postedAt = (timeMatch?.[1] || "").slice(0, 10);

    jobs.push(
      scoreLiveJob(
        {
          id: makeDedupId(title, company, rawUrl),
          title,
          company,
          location,
          url: rawUrl,
          source: "linkedin",
          description: "",
          summary: "",
          salary_min: null,
          salary_max: null,
          salary_text: "",
          job_type: "Full-Time",
          work_mode: inferWorkMode(`${title} ${location}`),
          posted_at: postedAt,
          first_seen_at: nowIso,
          scraped_at: nowIso,
          query,
          skills: [],
          extra_sources: [],
          score: 50,
          ai_score: null,
          match_reasons: [],
          red_flags: [],
          live: true,
        },
        query
      )
    );
    if (jobs.length >= 25) break;
  }
  return jobs;
}

export async function fetchJobStreetLive(query) {
  const params = new URLSearchParams({
    siteKey: "MY-Main",
    sourcesystem: "houston",
    page: "1",
    keywords: query,
    where: "Kuala Lumpur",
    pageSize: "15",
    locale: "en-MY",
  });
  const resp = await fetch(`https://my.jobstreet.com/api/jobsearch/v5/search?${params}`, {
    headers: {
      ...BROWSER_HEADERS,
      Accept: "application/json, text/plain, */*",
      Referer: "https://my.jobstreet.com/",
      Origin: "https://my.jobstreet.com",
    },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const payload = await resp.json();
  const items = payload?.data || [];
  const nowIso = new Date().toISOString();
  const jobs = [];

  for (const item of items) {
    const jobId = String(item?.id || "").trim();
    const title = String(item?.title || "").trim();
    if (!jobId || !title) continue;

    const location = String(item?.locations?.[0]?.label || item?.location || "Malaysia").trim();
    if (!isKlOrSelangor(location)) continue;

    const company = String(item?.companyName || item?.advertiser?.description || "Unknown Company").trim();
    const salary = parseSalaryMyr(item?.salaryLabel);
    const teaser = String(item?.teaser || "").trim();
    const bullets = Array.isArray(item?.bulletPoints)
      ? item.bulletPoints.map((b) => `• ${b}`).join("\n")
      : "";
    const description = [teaser, bullets].filter(Boolean).join("\n");
    const jobUrl = `https://my.jobstreet.com/job/${jobId}`;

    jobs.push(
      scoreLiveJob(
        {
          id: makeDedupId(title, company, jobUrl),
          title,
          company,
          location,
          url: jobUrl,
          source: "jobstreet",
          description,
          summary: teaser,
          ...salary,
          job_type: Array.isArray(item?.workTypes) ? item.workTypes.join(", ") : "Full-Time",
          work_mode: inferWorkMode(`${title} ${description}`),
          posted_at: String(item?.listingDate || "").split("T")[0],
          first_seen_at: nowIso,
          scraped_at: nowIso,
          query,
          skills: [],
          extra_sources: [],
          score: 50,
          ai_score: null,
          match_reasons: [],
          red_flags: [],
          live: true,
        },
        query
      )
    );
  }
  return jobs;
}

const TALENTVIS_OUT_OF_AREA_RE =
  /\b(penang|pulau pinang|george town|bayan lepas|butterworth|johor bahru|johor|iskandar puteri|ipoh|perak|melaka|malacca|sabah|kota kinabalu|sarawak|kuching|miri|kuantan|pahang|kedah|alor setar|kulim)\b/i;

function parseTalentvisDate(raw) {
  const head = String(raw || "").split(" - ")[0].trim();
  const m = head.match(/([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})/);
  if (!m) return "";
  const dt = new Date(m[1]);
  return Number.isNaN(dt.getTime()) ? "" : dt.toISOString().slice(0, 10);
}

function htmlToLines(rawHtml) {
  return decodeHtml(
    String(rawHtml || "")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|li|h[1-6])\s*>/gi, "\n")
      .replace(/<\s*li[^>]*>/gi, "• ")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export async function fetchTalentvisLive(query) {
  const params = new URLSearchParams({
    q: query,
    offset: "0",
    sortDescending: "1",
    country: "2", // Malaysia
  });
  const resp = await fetch(`https://talentvis.com/site/job-lists?${params}`, {
    headers: { ...BROWSER_HEADERS, Accept: "application/json, text/plain, */*" },
  });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  const payload = await resp.json();
  const items = payload?.data || [];
  const nowIso = new Date().toISOString();
  const jobs = [];

  for (const item of items) {
    const title = String(item?.job_title || "").trim();
    const idHashed = String(item?.idHashed || "").trim();
    if (!title || !idHashed) continue;
    if (/\bintern(ship)?\b/i.test(title)) continue;
    if (item?.country?.name && String(item.country.name).toLowerCase() !== "malaysia") continue;

    const desc = htmlToLines(item?.description || "");
    const respText = htmlToLines(item?.responsibilities || "");
    const reqText = htmlToLines(item?.requirement || "");
    const fullDesc = [
      desc,
      respText ? `Responsibilities:\n${respText}` : "",
      reqText ? `Requirements:\n${reqText}` : "",
    ]
      .filter(Boolean)
      .join("\n\n");

    const blob = `${title}\n${fullDesc}`;
    if (!isKlOrSelangor(blob) && TALENTVIS_OUT_OF_AREA_RE.test(blob)) continue;
    const location = /\b(kuala lumpur|klcc|bangsar|mont kiara|cheras|mid valley|kl sentral)\b/i.test(blob)
      ? "Kuala Lumpur, Malaysia"
      : /\b(selangor|petaling jaya|subang|shah alam|puchong|cyberjaya|damansara|klang|ampang|kajang|bangi|sunway)\b/i.test(blob)
      ? "Selangor, Malaysia"
      : "Kuala Lumpur / Selangor, Malaysia";

    const rawNums = [item?.salary_from, item?.salary_to]
      .map((v) => Math.round(Number(String(v || "").replace(/,/g, ""))))
      .filter((n) => !Number.isNaN(n) && n >= 500);
    const salaryMin = rawNums.length ? Math.min(...rawNums) : null;
    const salaryMax = rawNums.length ? Math.max(...rawNums) : null;
    const salaryText =
      salaryMin && salaryMax
        ? salaryMin === salaryMax
          ? `RM ${salaryMin.toLocaleString("en-MY")}/mo`
          : `RM ${salaryMin.toLocaleString("en-MY")} – RM ${salaryMax.toLocaleString("en-MY")}/mo`
        : "";

    const rawDetail = String(item?.url_detail || "").trim();
    const jobUrl = rawDetail.startsWith("http")
      ? rawDetail
      : rawDetail.startsWith("/")
      ? `https://talentvis.com${rawDetail}`
      : `https://talentvis.com/en/jobs/${idHashed}`;

    const skills = Array.isArray(item?.category_detail)
      ? item.category_detail.map((s) => String(s).trim()).filter(Boolean).slice(0, 8)
      : [];

    jobs.push(
      scoreLiveJob(
        {
          id: makeDedupId(title, `Talentvis-${idHashed.slice(0, 6)}`, jobUrl),
          title,
          company: "Talentvis Malaysia",
          location,
          url: jobUrl,
          source: "talentvis",
          description: fullDesc,
          summary: desc.slice(0, 280),
          salary_min: salaryMin,
          salary_max: salaryMax,
          salary_text: salaryText,
          job_type: String(item?.type_text || "Full-Time").trim(),
          work_mode: inferWorkMode(blob),
          posted_at: parseTalentvisDate(item?.posted),
          first_seen_at: nowIso,
          scraped_at: nowIso,
          query,
          skills,
          extra_sources: [],
          score: 50,
          ai_score: null,
          match_reasons: [],
          red_flags: [],
          live: true,
        },
        query
      )
    );
    if (jobs.length >= 15) break;
  }
  return jobs;
}

function dedupJobs(jobs) {
  const map = new Map();
  for (const job of jobs) {
    const existing = map.get(job.id);
    if (!existing) {
      map.set(job.id, job);
      continue;
    }
    const known = new Set([existing.url, ...(existing.extra_sources || []).map((s) => s.url)]);
    if (job.url && !known.has(job.url)) {
      existing.extra_sources.push({ source: job.source, url: job.url });
    }
    if ((job.description || "").length > (existing.description || "").length) {
      existing.description = job.description;
    }
    if (!existing.salary_text && job.salary_text) {
      existing.salary_min = job.salary_min;
      existing.salary_max = job.salary_max;
      existing.salary_text = job.salary_text;
    }
    if (job.score > existing.score) {
      existing.score = job.score;
      existing.match_reasons = job.match_reasons;
    }
  }
  return Array.from(map.values()).sort((a, b) => b.score - a.score);
}

export async function runLiveSearch(query) {
  const helpers = { parseSalaryMyr, makeDedupId, inferWorkMode, scoreLiveJob };

  const [hiredlyRes, linkedinRes, talentvisRes, recruitersRes, jobstreetRes] = await Promise.allSettled([
    fetchHiredlyLive(query),
    fetchLinkedInLive(query),
    fetchTalentvisLive(query),
    fetchAllRecruitersLive(query, helpers),
    fetchJobStreetLive(query),
  ]);

  const sourcesStatus = {};
  const combined = [];

  for (const [name, res] of [
    ["hiredly", hiredlyRes],
    ["linkedin", linkedinRes],
    ["talentvis", talentvisRes],
    ["jobstreet", jobstreetRes],
  ]) {
    if (res.status === "fulfilled") {
      sourcesStatus[name] = res.value.length;
      combined.push(...res.value);
    } else {
      sourcesStatus[name] = res.reason?.message || "unavailable";
    }
  }

  if (recruitersRes.status === "fulfilled") {
    Object.assign(sourcesStatus, recruitersRes.value.status);
    combined.push(...recruitersRes.value.jobs);
  }

  return {
    query,
    location: "Kuala Lumpur & Selangor",
    fetched_at: new Date().toISOString(),
    sources_status: sourcesStatus,
    jobs: dedupJobs(combined),
  };
}

export async function onRequestGet(context) {
  const reqUrl = new URL(context.request.url);
  const query = (reqUrl.searchParams.get("q") || "").trim();

  if (query.length < 2) {
    return new Response(
      JSON.stringify({ error: "Please enter at least 2 characters to search live." }),
      {
        status: 400,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      }
    );
  }

  // Edge cache for 5 minutes per normalized query to protect against rate limits
  const cacheKeyUrl = new URL(reqUrl.origin + "/api/search");
  cacheKeyUrl.searchParams.set("q", query.toLowerCase());
  const cacheKey = new Request(cacheKeyUrl.toString(), { method: "GET" });

  let cache = null;
  try {
    cache = caches.default;
    const cachedResp = await cache.match(cacheKey);
    if (cachedResp) {
      const data = await cachedResp.json();
      return new Response(JSON.stringify({ ...data, cached: true }), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=300",
        },
      });
    }
  } catch {
    cache = null;
  }

  const result = await runLiveSearch(query);
  const response = new Response(JSON.stringify({ ...result, cached: false }), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });

  if (cache && result.jobs.length > 0) {
    context.waitUntil(cache.put(cacheKey, response.clone()));
  }

  return response;
}
