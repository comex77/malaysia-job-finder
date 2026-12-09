/**
 * Live Malaysia Recruitment Agency Fetchers for Cloudflare Workers (/api/search)
 * Covers: Randstad MY, Michael Page MY, Ambition MY, JAC Recruitment MY, Hays MY, Monroe Consulting MY.
 * Strictly filters to Kuala Lumpur & Selangor and uses per-request timeouts so live search stays fast.
 */

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-MY,en;q=0.9",
};

const OUT_OF_AREA_RE =
  /\b(penang|pulau pinang|george town|bayan lepas|butterworth|johor bahru|johor|iskandar puteri|ipoh|perak|melaka|malacca|sabah|kota kinabalu|sarawak|kuching|miri|kuantan|pahang|kedah|alor setar|kulim|singapore|vietnam|thailand|indonesia|international|overseas|philippines|manila|jakarta)\b/i;

const KL_RE =
  /\b(kuala lumpur|wilayah persekutuan|klcc|bangsar|mont kiara|cheras|mid valley|kl sentral|bukit bintang|bukit jalil)\b/i;

const SELANGOR_RE =
  /\b(selangor|petaling jaya|subang jaya|subang|shah alam|puchong|cyberjaya|damansara|klang|ampang|kajang|bangi|sunway|setia alam)\b/i;

function decodeHtml(str) {
  return String(str || "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&#x2F;/g, "/")
    .replace(/&nbsp;/g, " ");
}

function stripTags(str) {
  return decodeHtml(String(str || "").replace(/<[^>]+>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(q) {
  return String(q || "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

function parseRelativePosted(text) {
  const low = String(text || "").toLowerCase();
  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  if (/(minute|hour|today|just now)/.test(low)) return new Date(now).toISOString().slice(0, 10);
  const d = low.match(/(\d+)\s+day/);
  if (d) return new Date(now - Number(d[1]) * dayMs).toISOString().slice(0, 10);
  const w = low.match(/(\d+)\s+week/);
  if (w) return new Date(now - Number(w[1]) * 7 * dayMs).toISOString().slice(0, 10);
  const m = low.match(/(\d+)\s+month/);
  if (m) return new Date(now - Number(m[1]) * 30 * dayMs).toISOString().slice(0, 10);
  return new Date(now).toISOString().slice(0, 10);
}

function resolveKlSelangorLocation(rawLoc, titleAndDesc) {
  const loc = String(rawLoc || "").trim();
  if (KL_RE.test(loc)) return "Kuala Lumpur, Malaysia";
  if (SELANGOR_RE.test(loc)) return "Selangor, Malaysia";
  if (OUT_OF_AREA_RE.test(loc)) return null;

  if (!loc || /^malaysia$/i.test(loc)) {
    if (KL_RE.test(titleAndDesc)) return "Kuala Lumpur, Malaysia";
    if (SELANGOR_RE.test(titleAndDesc)) return "Selangor, Malaysia";
    if (OUT_OF_AREA_RE.test(titleAndDesc)) return null;
    return "Kuala Lumpur / Selangor, Malaysia";
  }
  return null;
}

async function fetchWithTimeout(url, timeoutMs = 6500) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, { headers: HEADERS, redirect: "follow", signal: ctrl.signal });
    if (resp.status !== 200) throw new Error(`HTTP ${resp.status}`);
    const text = await resp.text();
    if (text.length < 200) throw new Error("Empty response");
    return text;
  } finally {
    clearTimeout(timer);
  }
}

function buildJob(helpers, fields, query) {
  const nowIso = new Date().toISOString();
  const salary = helpers.parseSalaryMyr(fields.salaryRaw || "");
  return helpers.scoreLiveJob(
    {
      id: helpers.makeDedupId(fields.title, `${fields.company}-${fields.url.slice(-10)}`, fields.url),
      title: fields.title,
      company: fields.company,
      location: fields.location,
      url: fields.url,
      source: fields.source,
      description: fields.description || "",
      summary: (fields.description || "").slice(0, 260),
      ...salary,
      job_type: fields.jobType || "Permanent",
      work_mode: helpers.inferWorkMode(`${fields.title} ${fields.description || ""}`),
      posted_at: fields.postedAt || nowIso.slice(0, 10),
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
  );
}

async function fetchRandstad(query, helpers) {
  const slug = slugify(query);
  if (!slug) return [];
  const html = await fetchWithTimeout(`https://www.randstad.com.my/jobs/q-${encodeURIComponent(slug)}/`);
  const chunks = html.split('<div class="cards__header">').slice(1);
  const jobs = [];

  for (const chunk of chunks) {
    const linkMatch = chunk.match(/href="(\/jobs\/[^"]+)"[^>]*class="cards__link"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = `https://www.randstad.com.my${decodeHtml(linkMatch[1])}`;
    let title = stripTags(linkMatch[2]);
    if (!title || /\bintern(ship)?\b/i.test(title)) continue;
    if (title === title.toLowerCase()) {
      title = title.replace(/\b\w/g, (c) => c.toUpperCase());
    }

    const metas = [...chunk.matchAll(/<li class="cards__meta-item[^"]*">([\s\S]*?)<\/li>/gi)].map((m) =>
      stripTags(m[1])
    );
    const rawLoc = metas[0] || "Malaysia";
    const jobType = metas[1] ? metas[1].replace(/\b\w/g, (c) => c.toUpperCase()) : "Permanent";
    const salaryRaw = metas[2] || "";

    const descMatch = chunk.match(/<div class="cards__description">([\s\S]*?)<\/div>/i);
    const desc = stripTags(descMatch?.[1] || "");

    const location = resolveKlSelangorLocation(rawLoc, `${title} ${desc}`);
    if (!location) continue;

    jobs.push(
      buildJob(
        helpers,
        { title, company: "Randstad Malaysia", location, url, source: "randstad", description: desc, salaryRaw, jobType },
        query
      )
    );
    if (jobs.length >= 10) break;
  }
  return jobs;
}

async function fetchMichaelPage(query, helpers) {
  const slug = slugify(query);
  if (!slug) return [];
  const html = await fetchWithTimeout(`https://www.michaelpage.com.my/jobs/${encodeURIComponent(slug)}`);
  const chunks = html.split('class="job-tile ').slice(1);
  const jobs = [];

  for (const chunk of chunks) {
    const linkMatch = chunk.match(/<h3[^>]*>[\s\S]*?<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const href = decodeHtml(linkMatch[1]);
    const url = href.startsWith("http") ? href : `https://www.michaelpage.com.my${href}`;
    const title = stripTags(linkMatch[2]);
    if (!title || /\bintern(ship)?\b/i.test(title)) continue;

    const locMatch = chunk.match(/class="job-location"[^>]*>([\s\S]*?)<\/div>/i);
    const typeMatch = chunk.match(/class="job-contract-type"[^>]*>([\s\S]*?)<\/div>/i);
    const salMatch = chunk.match(/class="job-salary"[^>]*>([\s\S]*?)<\/div>/i);
    const sumMatch = chunk.match(/class="job-summary"[^>]*>([\s\S]*?)<\/div>\s*<\/div>/i);

    const rawLoc = stripTags(locMatch?.[1] || "Malaysia");
    const desc = stripTags(sumMatch?.[1] || "");
    const location = resolveKlSelangorLocation(rawLoc, `${title} ${desc}`);
    if (!location) continue;

    jobs.push(
      buildJob(
        helpers,
        {
          title,
          company: "Michael Page Malaysia",
          location,
          url,
          source: "michaelpage",
          description: desc,
          salaryRaw: stripTags(salMatch?.[1] || ""),
          jobType: stripTags(typeMatch?.[1] || "Permanent"),
        },
        query
      )
    );
    if (jobs.length >= 10) break;
  }
  return jobs;
}

async function fetchVennRecruiter(query, helpers, { source, company, baseUrl, searchUrl }) {
  const html = await fetchWithTimeout(searchUrl);
  const chunks = html.split(/<li[^>]*class=['"][^'"]*job-result-item/i).slice(1);
  const jobs = [];

  for (const chunk of chunks) {
    const linkMatch = chunk.match(/class=['"]job-title['"][\s\S]*?<a[^>]*href=['"]([^'"]+)['"][^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const href = decodeHtml(linkMatch[1]);
    const url = href.startsWith("http") ? href : `${baseUrl}${href}`;
    const title = stripTags(linkMatch[2]);
    if (!title || /\bintern(ship)?\b/i.test(title)) continue;

    const locMatch = chunk.match(/class=['"]results-job-location['"][^>]*>([\s\S]*?)<\/li>/i);
    const salMatch = chunk.match(/class=['"]results-salary['"][^>]*>([\s\S]*?)<\/li>/i);
    const postMatch = chunk.match(/class=['"]results-posted-at['"][^>]*>([\s\S]*?)<\/li>/i);
    const descMatch = chunk.match(/class=['"]job-description['"][^>]*>([\s\S]*?)<\/p>/i);

    const rawLoc = stripTags(locMatch?.[1] || "Malaysia");
    const desc = stripTags(descMatch?.[1] || "");
    const location = resolveKlSelangorLocation(rawLoc, `${title} ${desc}`);
    if (!location) continue;

    jobs.push(
      buildJob(
        helpers,
        {
          title,
          company,
          location,
          url,
          source,
          description: desc,
          salaryRaw: stripTags(salMatch?.[1] || ""),
          postedAt: parseRelativePosted(stripTags(postMatch?.[1] || "")),
        },
        query
      )
    );
    if (jobs.length >= 10) break;
  }
  return jobs;
}

async function fetchHays(query, helpers) {
  const slug = slugify(query);
  if (!slug) return [];
  const html = await fetchWithTimeout(`https://www.hays.com.my/job-search/${encodeURIComponent(slug)}-jobs`);
  const chunks = html.split('class="job-container"').slice(1);
  const jobs = [];

  for (const chunk of chunks) {
    const linkMatch = chunk.match(/id="gtm_job_redirecttodetail"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i);
    if (!linkMatch) continue;
    const url = decodeHtml(linkMatch[1]).split("?")[0];
    const title = stripTags(linkMatch[2]);
    if (!title || /\bintern(ship)?\b/i.test(title)) continue;

    const descMatch = chunk.match(/<\/h3>\s*<p[^>]*>([\s\S]*?)<\/p>/i);
    const locMatch = chunk.match(/class="location"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);
    const salMatch = chunk.match(/class="salary[^"]*"[^>]*>[\s\S]*?<span[^>]*>([\s\S]*?)<\/span>/i);

    const desc = stripTags(descMatch?.[1] || "");
    const rawLoc = stripTags(locMatch?.[1] || "Malaysia");
    const salaryRaw = stripTags(salMatch?.[1] || "") || desc;
    const location = resolveKlSelangorLocation(rawLoc, `${title} ${desc}`);
    if (!location) continue;

    jobs.push(
      buildJob(
        helpers,
        { title, company: "Hays Malaysia", location, url, source: "hays", description: desc, salaryRaw },
        query
      )
    );
    if (jobs.length >= 10) break;
  }
  return jobs;
}

export async function fetchAllRecruitersLive(query, helpers) {
  const encodedQ = encodeURIComponent(query);
  const runners = [
    ["randstad", () => fetchRandstad(query, helpers)],
    ["michaelpage", () => fetchMichaelPage(query, helpers)],
    [
      "ambition",
      () =>
        fetchVennRecruiter(query, helpers, {
          source: "ambition",
          company: "Ambition Malaysia",
          baseUrl: "https://www.ambition.com.my",
          searchUrl: `https://www.ambition.com.my/jobs?search=${encodedQ}`,
        }),
    ],
    [
      "jac",
      () =>
        fetchVennRecruiter(query, helpers, {
          source: "jac",
          company: "JAC Recruitment Malaysia",
          baseUrl: "https://www.jac-recruitment.my",
          searchUrl: `https://www.jac-recruitment.my/jobs?search=${encodedQ}`,
        }),
    ],
    ["hays", () => fetchHays(query, helpers)],
    [
      "monroe",
      () =>
        fetchVennRecruiter(query, helpers, {
          source: "monroe",
          company: "Monroe Consulting Malaysia",
          baseUrl: "https://www.monroeconsulting.com",
          searchUrl: `https://www.monroeconsulting.com/jobs?search=${encodedQ}&location=Malaysia`,
        }),
    ],
  ];

  const settled = await Promise.allSettled(runners.map(([, fn]) => fn()));
  const status = {};
  const jobs = [];

  settled.forEach((res, idx) => {
    const name = runners[idx][0];
    if (res.status === "fulfilled") {
      status[name] = res.value.length;
      jobs.push(...res.value);
    } else {
      status[name] = res.reason?.message || "unavailable";
    }
  });

  return { status, jobs };
}
