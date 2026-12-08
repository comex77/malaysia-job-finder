from __future__ import annotations

import logging
import math
import time
from typing import Any

from src.config import AppConfig
from src.models import Job, infer_work_mode

logger = logging.getLogger(__name__)


def _clean_val(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, float) and math.isnan(val):
        return ""
    text = str(val).strip()
    return "" if text.lower() in ("nan", "none", "nat") else text


def _build_salary_text(row: dict[str, Any]) -> tuple[int | None, int | None, str]:
    min_amt = row.get("min_amount")
    max_amt = row.get("max_amount")
    currency = _clean_val(row.get("currency")) or "MYR"
    interval = _clean_val(row.get("interval")).lower()

    def _to_int(v: Any) -> int | None:
        if v is None or (isinstance(v, float) and math.isnan(v)):
            return None
        try:
            num = float(v)
            if num <= 0:
                return None
            if "year" in interval or "annum" in interval:
                num /= 12.0
            return int(round(num))
        except (TypeError, ValueError):
            return None

    s_min = _to_int(min_amt)
    s_max = _to_int(max_amt)
    if s_min is None and s_max is None:
        return None, None, ""
    if s_min is None:
        s_min = s_max
    if s_max is None:
        s_max = s_min

    prefix = "RM" if currency.upper() in ("MYR", "RM") else currency.upper()
    if s_min == s_max:
        formatted = f"{prefix} {s_min:,}/mo"
    else:
        formatted = f"{prefix} {s_min:,} – {prefix} {s_max:,}/mo"
    return s_min, s_max, formatted


def fetch_jobspy_jobs(config: AppConfig) -> list[Job]:
    """Fetch jobs from LinkedIn, Indeed Malaysia, Google Jobs, and Glassdoor via python-jobspy."""
    try:
        from jobspy import scrape_jobs
    except ImportError:
        logger.warning("python-jobspy not installed; skipping LinkedIn/Indeed/Google Jobs.")
        return []

    site_names: list[str] = []
    if config.sources.linkedin:
        site_names.append("linkedin")
    if config.sources.indeed:
        site_names.append("indeed")
    if config.sources.google_jobs:
        site_names.append("google")
    if config.sources.glassdoor:
        site_names.append("glassdoor")

    if not site_names:
        return []

    collected: list[Job] = []
    for q_idx, query in enumerate(config.search.queries):
        for site in site_names:
            try:
                if site == "linkedin" and q_idx > 0:
                    time.sleep(2.5)
                kwargs: dict[str, Any] = {
                    "site_name": [site],
                    "search_term": query,
                    "location": config.search.location,
                    "results_wanted": config.search.results_per_source,
                    "hours_old": config.search.hours_old,
                    "country_indeed": config.search.country,
                    "linkedin_fetch_description": False,
                    "verbose": 0,
                }
                if site == "google":
                    kwargs["google_search_term"] = f"{query} jobs in {config.search.location}"

                df = scrape_jobs(**kwargs)
                if df is None or df.empty:
                    logger.info("[%s] 0 results for '%s'", site, query)
                    continue

                count = 0
                for record in df.to_dict(orient="records"):
                    title = _clean_val(record.get("title"))
                    url = _clean_val(record.get("job_url_direct")) or _clean_val(record.get("job_url"))
                    if not title or not url:
                        continue

                    company = _clean_val(record.get("company")) or "Unknown Company"
                    location = _clean_val(record.get("location")) or config.search.location
                    description = _clean_val(record.get("description"))
                    job_type = _clean_val(record.get("job_type"))
                    posted_at = _clean_val(record.get("date_posted"))
                    is_remote_raw = record.get("is_remote")
                    explicit_remote = True if is_remote_raw is True else None

                    s_min, s_max, s_text = _build_salary_text(record)
                    source_label = "google_jobs" if site == "google" else site

                    collected.append(
                        Job(
                            title=title,
                            company=company,
                            location=location,
                            url=url,
                            source=source_label,
                            description=description,
                            salary_min=s_min,
                            salary_max=s_max,
                            salary_text=s_text,
                            job_type=job_type,
                            work_mode=infer_work_mode(
                                f"{title} {location} {description}",
                                explicit_remote=explicit_remote,
                            ),
                            posted_at=posted_at,
                            query=query,
                        )
                    )
                    count += 1
                logger.info("[%s] Fetched %d jobs for '%s'", site, count, query)
            except Exception as exc:
                logger.warning("[%s] Skipped query '%s' due to error: %s", site, query, exc)

    return collected
