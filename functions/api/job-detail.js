/**
 * Cloudflare Worker / Pages Function: GET /api/job-detail?url=<linkedin_job_url>
 *
 * Fetches the full job description for a LinkedIn listing on-demand via
 * LinkedIn's public guest jobPosting endpoint, converts HTML to clean text,
 * detects work mode & Malaysia-specific red flags, and caches for 1 hour at the edge.
 */

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept-Language": "en-MY,en;q=0.9",
};

const AGENCY_RE =
  /\b(hays|robert walters|randstad|michael page|adecco|persolkelly|agensi pekerjaan|manpowergroup|recruit express|jac recruitment|kelly services|ambition malaysia|page personnel)\b/i;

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

function htmlToReadableText(html) {
  return decodeHtml(
    String(html || "")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/\s*(p|div|h[1-6]|section)\s*>/gi, "\n\n")
      .replace(/<\s*li[^>]*>/gi, "\n• ")
      .replace(/<\/\s*li\s*>/gi, "")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function detectMalaysiaRedFlags({ title = "", company = "", description = "", jobType = "" }) {
  const hay = `${title} ${description} ${jobType}`;
  const flags = [];

  if (
    /\b(mandarin[\s-]*(speaking|speaker|required|proficient|fluent)|fluent in mandarin|chinese[\s-]*speaking|must speak mandarin|able to (speak|read|write)[\w\s,/]*mandarin)\b/i.test(
      hay
    )
  ) {
    flags.push("Mandarin required");
  }
  if (/\b(contract|fixed[\s-]*term|1[\s-]*year contract|12[\s-]*month)\b/i.test(`${title} ${jobType}`)) {
    flags.push("Contract role");
  }
  if (
    /\b(6[\s-]*(working\s*)?days|5\.5[\s-]*days|alternate saturday|rotational shift|night shift|shift work)\b/i.test(
      hay
    )
  ) {
    flags.push("6-day / shift work");
  }
  if (/\b(own transport|possess own vehicle|own car)\b/i.test(hay)) {
    flags.push("Own transport required");
  }
  if (AGENCY_RE.test(company)) {
    flags.push("Recruitment agency");
  }

  return flags;
}

function inferWorkMode(text) {
  const s = String(text || "");
  if (/\b(hybrid|flexible work|flexi[\s-]?work)\b/i.test(s)) return "hybrid";
  if (/\b(remote|work from home|wfh|telecommute)\b/i.test(s)) return "remote";
  if (/\b(on[\s-]?site|onsite|in[\s-]?office)\b/i.test(s)) return "on-site";
  return "unspecified";
}

function extractLinkedInJobId(rawUrl) {
  const s = String(rawUrl || "");
  // Matches /jobs/view/1234567890 or /jobs/view/some-title-1234567890
  const m = s.match(/linkedin\.com\/(?:comm\/)?jobs\/view\/(?:[^/?#]*-)?(\d{6,})/i);
  return m ? m[1] : null;
}

export async function fetchLinkedInJobDetail(jobUrl) {
  const jobId = extractLinkedInJobId(jobUrl);
  if (!jobId) {
    throw new Error("Only LinkedIn job URLs are supported for on-demand detail loading.");
  }

  const endpoint = `https://www.linkedin.com/jobs-guest/jobs/api/jobPosting/${jobId}`;
  const resp = await fetch(endpoint, {
    headers: { ...BROWSER_HEADERS, Accept: "text/html,application/xhtml+xml" },
  });
  if (!resp.ok) {
    throw new Error(`LinkedIn returned HTTP ${resp.status}`);
  }

  const html = await resp.text();
  const descMatch = html.match(/class="show-more-less-html__markup[^"]*"[^>]*>([\s\S]*?)<\/div>/i);
  const titleMatch = html.match(/class="top-card-layout__title[^"]*"[^>]*>([\s\S]*?)<\/h[12]>/i);
  const compMatch = html.match(/class="topcard__org-name-link[^"]*"[^>]*>([\s\S]*?)<\/a>/i);

  const description = descMatch ? htmlToReadableText(descMatch[1]) : "";
  const title = titleMatch ? htmlToReadableText(titleMatch[1]) : "";
  const company = compMatch ? htmlToReadableText(compMatch[1]) : "";

  return {
    job_id: jobId,
    description,
    work_mode: inferWorkMode(`${title} ${description}`),
    red_flags: detectMalaysiaRedFlags({ title, company, description }),
  };
}

export async function onRequestGet(context) {
  const reqUrl = new URL(context.request.url);
  const targetUrl = (reqUrl.searchParams.get("url") || "").trim();

  if (!targetUrl) {
    return new Response(JSON.stringify({ error: "Missing url parameter." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const jobId = extractLinkedInJobId(targetUrl);
  if (!jobId) {
    return new Response(JSON.stringify({ error: "Unsupported job URL." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const cacheKey = new Request(`${reqUrl.origin}/api/job-detail?id=${jobId}`, { method: "GET" });
  let cache = null;
  try {
    cache = caches.default;
    const hit = await cache.match(cacheKey);
    if (hit) {
      const data = await hit.json();
      return new Response(JSON.stringify({ ...data, cached: true }), {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          "Cache-Control": "public, max-age=3600",
        },
      });
    }
  } catch {
    cache = null;
  }

  try {
    const detail = await fetchLinkedInJobDetail(targetUrl);
    const response = new Response(JSON.stringify({ ...detail, cached: false }), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "public, max-age=3600",
      },
    });
    if (cache && detail.description) {
      context.waitUntil(cache.put(cacheKey, response.clone()));
    }
    return response;
  } catch (err) {
    return new Response(JSON.stringify({ error: err.message || "Could not load description." }), {
      status: 502,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }
}
