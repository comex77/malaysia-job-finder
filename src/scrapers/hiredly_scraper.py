from __future__ import annotations

import html as html_lib
import json
import logging
import re
from urllib.parse import urlencode

import requests

from src.config import AppConfig
from src.models import Job, infer_work_mode, parse_salary_myr

logger = logging.getLogger(__name__)

HIREDLY_BASE = "https://my.hiredly.com"
NEXT_DATA_RE = re.compile(r'<script id="__NEXT_DATA__"[^>]*>(.*?)</script>', re.S)

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-MY,en;q=0.9",
}


def parse_hiredly_html(html: str, query: str, limit: int = 15) -> list[Job]:
    """Parse structured job listings from Hiredly Malaysia's SSR __NEXT_DATA__ payload."""
    match = NEXT_DATA_RE.search(html or "")
    if not match:
        return []

    try:
        payload = json.loads(match.group(1))
    except json.JSONDecodeError:
        return []

    raw_jobs = payload.get("props", {}).get("pageProps", {}).get("jobs") or []
    if not isinstance(raw_jobs, list):
        return []

    query_tokens = [tok for tok in re.findall(r"[a-z0-9]+", query.lower()) if len(tok) >= 3]
    jobs: list[Job] = []

    for item in raw_jobs:
        if not isinstance(item, dict) or item.get("expired") or item.get("active") is False:
            continue

        title = (item.get("title") or "").strip()
        slug = (item.get("slug") or "").strip()
        if not title or not slug:
            continue

        summary = html_lib.unescape((item.get("gptSummary") or "").strip())
        # Hiredly injects sponsored/boosted listings at the top regardless of search terms.
        if item.get("boosted") and query_tokens:
            haystack = f"{title} {summary}".lower()
            if not any(tok in haystack for tok in query_tokens):
                continue

        company_obj = item.get("company") or {}
        company_name = (
            (company_obj.get("name") if isinstance(company_obj, dict) else "")
            or item.get("aggregatedCompanyName")
            or "Unknown Company"
        ).strip()

        state = (item.get("stateRegion") or "").strip()
        raw_loc = (item.get("location") or "").strip()
        location = f"{state}, Malaysia" if state else (raw_loc or "Malaysia")

        raw_salary = (item.get("salary") or "").strip()
        s_min, s_max, s_text = parse_salary_myr(raw_salary)

        skills_raw = item.get("skills") or []
        skills: list[str] = []
        for sk in skills_raw:
            if isinstance(sk, str) and sk.strip():
                skills.append(sk.strip())
            elif isinstance(sk, dict) and sk.get("name"):
                skills.append(str(sk["name"]).strip())

        external_url = (item.get("externalJobUrl") or "").strip()
        job_url = external_url if external_url.startswith("http") else f"{HIREDLY_BASE}/jobs/{slug}"

        posted_at = (item.get("activeAt") or "").strip()
        if "T" in posted_at:
            posted_at = posted_at.split("T")[0]

        jobs.append(
            Job(
                title=title,
                company=company_name,
                location=location,
                url=job_url,
                source="hiredly",
                description=summary,
                summary=summary,
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type=(item.get("jobType") or "").strip(),
                work_mode=infer_work_mode(f"{title} {raw_loc} {summary}"),
                posted_at=posted_at,
                query=query,
                skills=skills[:10],
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def fetch_hiredly_jobs(config: AppConfig) -> list[Job]:
    """Fetch live listings from Hiredly Malaysia (my.hiredly.com) for allowed states."""
    if not config.sources.hiredly:
        return []

    collected: list[Job] = []
    session = requests.Session()
    session.headers.update(DEFAULT_HEADERS)

    states = [
        re.sub(r"[^a-z0-9]+", "-", loc.lower()).strip("-")
        for loc in (config.search.allowed_locations or ["kuala-lumpur", "selangor"])
        if loc.strip()
    ]

    for query in config.search.queries:
        slug_query = re.sub(r"[^a-z0-9]+", "-", query.lower()).strip("-")
        if not slug_query:
            continue

        query_total = 0
        for state_slug in states:
            url = f"{HIREDLY_BASE}/jobs/{state_slug}/{slug_query}-jobs"
            try:
                resp = session.get(url, timeout=15)
                if resp.status_code != 200:
                    continue
                parsed = parse_hiredly_html(
                    resp.text,
                    query=query,
                    limit=config.search.results_per_source,
                )
                collected.extend(parsed)
                query_total += len(parsed)
            except Exception as exc:
                logger.warning("[hiredly] Skipped %s (%s) due to error: %s", query, state_slug, exc)

        logger.info("[hiredly] Fetched %d jobs for '%s'", query_total, query)

    return collected
