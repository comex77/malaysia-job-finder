from __future__ import annotations

import json
import logging
import re
from urllib.parse import quote_plus, urlencode

import requests

from src.config import AppConfig
from src.models import Job, infer_work_mode, parse_salary_myr

logger = logging.getLogger(__name__)

JOBSTREET_API = "https://my.jobstreet.com/api/jobsearch/v5/search"
JOBSTREET_BASE = "https://my.jobstreet.com"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-MY,en;q=0.9",
    "Referer": "https://my.jobstreet.com/",
    "Origin": "https://my.jobstreet.com",
}


def parse_jobstreet_api_payload(payload: dict, query: str) -> list[Job]:
    """Parse JobStreet Malaysia (SEEK v5 search API) JSON response into Job records."""
    items = payload.get("data") or []
    jobs: list[Job] = []

    for item in items:
        if not isinstance(item, dict):
            continue
        job_id = str(item.get("id") or "").strip()
        title = (item.get("title") or "").strip()
        if not title or not job_id:
            continue

        company = (
            item.get("companyName")
            or (item.get("advertiser") or {}).get("description")
            or "Unknown Company"
        ).strip()

        locations = item.get("locations") or []
        if locations and isinstance(locations[0], dict):
            location = (locations[0].get("label") or "Malaysia").strip()
        else:
            location = (item.get("location") or "Malaysia").strip()

        salary_raw = (item.get("salaryLabel") or "").strip()
        s_min, s_max, s_text = parse_salary_myr(salary_raw)

        teaser = (item.get("teaser") or "").strip()
        bullets = item.get("bulletPoints") or []
        bullet_text = "\n".join(f"• {b}" for b in bullets if isinstance(b, str) and b.strip())
        description = "\n".join(part for part in (teaser, bullet_text) if part)

        work_arr = item.get("workArrangements", {}).get("data") or []
        work_labels = " ".join(
            str(w.get("label", {}).get("text", "")) for w in work_arr if isinstance(w, dict)
        )
        work_types = item.get("workTypes") or []
        job_type = ", ".join(str(w) for w in work_types if w)

        posted_at = (item.get("listingDate") or "").strip()
        if "T" in posted_at:
            posted_at = posted_at.split("T")[0]

        jobs.append(
            Job(
                title=title,
                company=company,
                location=location,
                url=f"{JOBSTREET_BASE}/job/{job_id}",
                source="jobstreet",
                description=description,
                summary=teaser,
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type=job_type,
                work_mode=infer_work_mode(f"{title} {work_labels} {description}"),
                posted_at=posted_at,
                query=query,
            )
        )

    return jobs


def parse_jobstreet_html_fallback(html: str, query: str) -> list[Job]:
    """Fallback parser extracting embedded SEEK_REDUX_DATA or JSON-LD from JobStreet HTML."""
    jobs: list[Job] = []

    # Try SEEK_REDUX_DATA embedded JSON
    redux_match = re.search(r"window\.SEEK_REDUX_DATA\s*=\s*(\{.*?\});\s*</script>", html or "", re.S)
    if redux_match:
        try:
            redux = json.loads(redux_match.group(1))
            results = redux.get("results", {}).get("results", {}).get("jobs") or []
            if results:
                return parse_jobstreet_api_payload({"data": results}, query=query)
        except json.JSONDecodeError:
            pass

    # Try JSON-LD JobPosting blocks
    for ld_match in re.finditer(
        r'<script[^>]*type="application/ld\+json"[^>]*>(.*?)</script>', html or "", re.S | re.I
    ):
        try:
            obj = json.loads(ld_match.group(1))
        except json.JSONDecodeError:
            continue
        entries = obj if isinstance(obj, list) else [obj]
        for entry in entries:
            if not isinstance(entry, dict) or entry.get("@type") != "JobPosting":
                continue
            title = (entry.get("title") or "").strip()
            url = (entry.get("url") or "").strip()
            if not title or not url:
                continue
            org = entry.get("hiringOrganization") or {}
            company = (org.get("name") if isinstance(org, dict) else "") or "Unknown Company"
            jobs.append(
                Job(
                    title=title,
                    company=company,
                    location="Malaysia",
                    url=url,
                    source="jobstreet",
                    description=re.sub(r"<[^>]+>", " ", entry.get("description") or "").strip()[:1000],
                    posted_at=(entry.get("datePosted") or "")[:10],
                    query=query,
                )
            )
    return jobs


def fetch_jobstreet_jobs(config: AppConfig) -> list[Job]:
    """
    Fetch jobs from JobStreet Malaysia (my.jobstreet.com).

    Note: JobStreet/SEEK sits behind Cloudflare and may return HTTP 403 from
    cloud/GitHub Actions IPs. When that happens, we log a clear hint and continue
    so the rest of the pipeline succeeds — you can enable `gmail_alerts` in
    config.yaml for 100% reliable JobStreet ingestion via free email alerts.
    """
    if not config.sources.jobstreet:
        return []

    collected: list[Job] = []
    session = requests.Session()
    session.headers.update(HEADERS)

    for query in config.search.queries:
        params = {
            "siteKey": "MY-Main",
            "sourcesystem": "houston",
            "page": 1,
            "keywords": query,
            "where": config.search.location.replace(", Malaysia", ""),
            "pageSize": config.search.results_per_source,
            "locale": "en-MY",
        }
        try:
            resp = session.get(f"{JOBSTREET_API}?{urlencode(params)}", timeout=15)
            if resp.status_code == 200:
                parsed = parse_jobstreet_api_payload(resp.json(), query=query)
                collected.extend(parsed)
                logger.info("[jobstreet] Fetched %d jobs for '%s'", len(parsed), query)
                continue

            # Fallback to HTML listing page
            slug = quote_plus(query.replace(" ", "-"))
            html_resp = session.get(
                f"{JOBSTREET_BASE}/{slug}-jobs",
                headers={**HEADERS, "Accept": "text/html,application/xhtml+xml"},
                timeout=15,
            )
            if html_resp.status_code == 200:
                parsed = parse_jobstreet_html_fallback(html_resp.text, query=query)
                collected.extend(parsed)
                logger.info("[jobstreet] Fetched %d jobs (HTML) for '%s'", len(parsed), query)
            else:
                logger.warning(
                    "[jobstreet] Blocked (HTTP %s) for '%s' — normal on datacenter IPs. "
                    "Tip: enable `sources.gmail_alerts` to ingest JobStreet email alerts reliably.",
                    resp.status_code,
                    query,
                )
        except Exception as exc:
            logger.warning("[jobstreet] Skipped query '%s' due to error: %s", query, exc)

    return collected
