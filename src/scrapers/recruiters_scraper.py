from __future__ import annotations

from datetime import datetime, timedelta, timezone
import logging
import re
from urllib.parse import quote_plus, urlencode

from bs4 import BeautifulSoup
import requests

from src.config import AppConfig
from src.models import Job, infer_work_mode, parse_salary_myr

logger = logging.getLogger(__name__)

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-MY,en;q=0.9",
}

OUT_OF_AREA_RE = re.compile(
    r"\b(penang|pulau pinang|george town|bayan lepas|butterworth|johor bahru|johor|iskandar puteri|"
    r"ipoh|perak|melaka|malacca|sabah|kota kinabalu|sarawak|kuching|miri|kuantan|pahang|kedah|"
    r"alor setar|kulim|singapore|vietnam|thailand|indonesia|international|overseas)\b",
    re.I,
)
KL_RE = re.compile(r"\b(kuala lumpur|wilayah persekutuan|klcc|bangsar|mont kiara|cheras|mid valley|kl sentral|bukit bintang|bukit jalil)\b", re.I)
SELANGOR_RE = re.compile(
    r"\b(selangor|petaling jaya|subang jaya|subang|shah alam|puchong|cyberjaya|damansara|klang|ampang|kajang|bangi|sunway|setia alam)\b",
    re.I,
)


def _slugify(query: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", (query or "").lower()).strip("-")


def _parse_relative_posted(text: str) -> str:
    """Convert 'Posted about 3 hours ago', 'Posted 2 days ago', etc. to YYYY-MM-DD."""
    low = (text or "").lower()
    now = datetime.now(timezone.utc)
    if any(w in low for w in ("minute", "hour", "today", "just now")):
        return now.date().isoformat()
    m_days = re.search(r"(\d+)\s+day", low)
    if m_days:
        return (now - timedelta(days=int(m_days.group(1)))).date().isoformat()
    m_weeks = re.search(r"(\d+)\s+week", low)
    if m_weeks:
        return (now - timedelta(days=int(m_weeks.group(1)) * 7)).date().isoformat()
    m_months = re.search(r"(\d+)\s+month", low)
    if m_months:
        return (now - timedelta(days=int(m_months.group(1)) * 30)).date().isoformat()
    return now.date().isoformat()


def _normalize_recruiter_location(raw_loc: str, title_desc: str = "") -> str:
    loc = (raw_loc or "").strip()
    if KL_RE.search(loc):
        return "Kuala Lumpur, Malaysia"
    if SELANGOR_RE.search(loc):
        return "Selangor, Malaysia"
    if OUT_OF_AREA_RE.search(loc):
        return loc
    if loc.lower() in ("", "malaysia"):
        if KL_RE.search(title_desc):
            return "Kuala Lumpur, Malaysia"
        if SELANGOR_RE.search(title_desc):
            return "Selangor, Malaysia"
        m_out = OUT_OF_AREA_RE.search(title_desc)
        if m_out:
            return f"{m_out.group(1).title()}, Malaysia"
        return "Kuala Lumpur / Selangor, Malaysia"
    return loc


def parse_randstad_html(html: str, query: str, limit: int = 12) -> list[Job]:
    """Parse Randstad Malaysia (randstad.com.my) job search results."""
    soup = BeautifulSoup(html or "", "html.parser")
    jobs: list[Job] = []

    for link in soup.select("a.cards__link[href]"):
        href = str(link.get("href") or "").strip()
        if not href.startswith("/jobs/"):
            continue
        card = link.find_parent("li") or link.find_parent("article") or link.find_parent("div", class_="cards__item")
        if card is None:
            continue

        title = re.sub(r"\s+", " ", link.get_text(" ", strip=True)).strip()
        if not title:
            continue

        meta_items = [re.sub(r"\s+", " ", li.get_text(" ", strip=True)) for li in card.select("li.cards__meta-item")]
        raw_loc = meta_items[0] if len(meta_items) > 0 else "Malaysia"
        job_type = meta_items[1] if len(meta_items) > 1 else "Permanent"
        salary_raw = meta_items[2] if len(meta_items) > 2 else ""

        desc_el = card.select_one(".cards__description")
        desc = re.sub(r"\s+", " ", desc_el.get_text(" ", strip=True)) if desc_el else ""

        location = _normalize_recruiter_location(raw_loc, f"{title} {desc}")
        s_min, s_max, s_text = parse_salary_myr(salary_raw)

        jobs.append(
            Job(
                title=title.title() if title.islower() else title,
                company="Randstad Malaysia",
                location=location,
                url=f"https://www.randstad.com.my{href}",
                source="randstad",
                description=desc,
                summary=desc[:260],
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type=job_type.title() if job_type else "Permanent",
                work_mode=infer_work_mode(f"{title} {desc}"),
                posted_at=datetime.now(timezone.utc).date().isoformat(),
                query=query,
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def parse_michaelpage_html(html: str, query: str, limit: int = 12) -> list[Job]:
    """Parse Michael Page Malaysia (michaelpage.com.my) job tiles."""
    soup = BeautifulSoup(html or "", "html.parser")
    jobs: list[Job] = []

    for tile in soup.select(".search-job-tile, .job-tile"):
        link = tile.select_one(".job-title a[href], h3 a[href]")
        if not link:
            continue
        href = str(link.get("href") or "").strip()
        title = re.sub(r"\s+", " ", link.get_text(" ", strip=True)).strip()
        if not title or not href:
            continue

        loc_el = tile.select_one(".job-location")
        raw_loc = re.sub(r"\s+", " ", loc_el.get_text(" ", strip=True)) if loc_el else "Malaysia"

        type_el = tile.select_one(".job-contract-type")
        job_type = re.sub(r"\s+", " ", type_el.get_text(" ", strip=True)) if type_el else "Permanent"

        sal_el = tile.select_one(".job-salary")
        salary_raw = re.sub(r"\s+", " ", sal_el.get_text(" ", strip=True)) if sal_el else ""

        sum_el = tile.select_one(".job-summary")
        summary = re.sub(r"\s+", " ", sum_el.get_text(" ", strip=True)) if sum_el else ""
        bullets = [re.sub(r"\s+", " ", li.get_text(" ", strip=True)) for li in tile.select(".bullet_points li")]
        desc = "\n".join([summary] + [f"• {b}" for b in bullets if b]).strip()

        location = _normalize_recruiter_location(raw_loc, f"{title} {desc}")
        s_min, s_max, s_text = parse_salary_myr(salary_raw)
        url = href if href.startswith("http") else f"https://www.michaelpage.com.my{href}"

        jobs.append(
            Job(
                title=title,
                company="Michael Page Malaysia",
                location=location,
                url=url,
                source="michaelpage",
                description=desc,
                summary=summary[:260],
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type=job_type,
                work_mode=infer_work_mode(f"{title} {desc}"),
                posted_at=datetime.now(timezone.utc).date().isoformat(),
                query=query,
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def parse_venn_recruiter_html(
    html: str,
    query: str,
    source: str,
    company_name: str,
    base_url: str,
    limit: int = 12,
) -> list[Job]:
    """Parse Ambition Malaysia & JAC Recruitment Malaysia (shared job-result-item markup)."""
    soup = BeautifulSoup(html or "", "html.parser")
    jobs: list[Job] = []

    for item in soup.select("li.job-result-item"):
        link = item.select_one(".job-title a[href]")
        if not link:
            continue
        href = str(link.get("href") or "").strip()
        title = re.sub(r"\s+", " ", link.get_text(" ", strip=True)).strip()
        if not title or not href:
            continue

        loc_el = item.select_one(".results-job-location")
        raw_loc = re.sub(r"\s+", " ", loc_el.get_text(" ", strip=True)) if loc_el else "Malaysia"

        sal_el = item.select_one(".results-salary")
        salary_raw = re.sub(r"\s+", " ", sal_el.get_text(" ", strip=True)) if sal_el else ""

        posted_el = item.select_one(".results-posted-at")
        posted_text = posted_el.get_text(" ", strip=True) if posted_el else ""

        desc_el = item.select_one(".job-description")
        desc = re.sub(r"\s+", " ", desc_el.get_text(" ", strip=True)) if desc_el else ""

        location = _normalize_recruiter_location(raw_loc, f"{title} {desc}")
        s_min, s_max, s_text = parse_salary_myr(salary_raw)
        url = href if href.startswith("http") else f"{base_url.rstrip('/')}{href}"

        jobs.append(
            Job(
                title=title,
                company=company_name,
                location=location,
                url=url,
                source=source,
                description=desc,
                summary=desc[:260],
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type="Permanent",
                work_mode=infer_work_mode(f"{title} {desc}"),
                posted_at=_parse_relative_posted(posted_text),
                query=query,
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def parse_hays_html(html: str, query: str, limit: int = 12) -> list[Job]:
    """Parse Hays Malaysia (hays.com.my) job-container cards."""
    soup = BeautifulSoup(html or "", "html.parser")
    jobs: list[Job] = []

    for card in soup.select(".job-container"):
        link = card.select_one("a#gtm_job_redirecttodetail[href], h3 a[href]")
        if not link:
            continue
        href = str(link.get("href") or "").strip().split("?")[0]
        title = re.sub(r"\s+", " ", link.get_text(" ", strip=True)).strip()
        if not title or not href:
            continue

        desc_p = card.select_one(".job-descp p")
        desc = re.sub(r"\s+", " ", desc_p.get_text(" ", strip=True)) if desc_p else ""

        loc_el = card.select_one(".location span, .location")
        raw_loc = re.sub(r"\s+", " ", loc_el.get_text(" ", strip=True)) if loc_el else "Malaysia"

        sal_el = card.select_one(".salary span, .salary")
        salary_raw = re.sub(r"\s+", " ", sal_el.get_text(" ", strip=True)) if sal_el else ""
        if not salary_raw:
            salary_raw = desc

        location = _normalize_recruiter_location(raw_loc, f"{title} {desc}")
        s_min, s_max, s_text = parse_salary_myr(salary_raw)

        jobs.append(
            Job(
                title=title,
                company="Hays Malaysia",
                location=location,
                url=href,
                source="hays",
                description=desc,
                summary=desc[:260],
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type="Permanent",
                work_mode=infer_work_mode(f"{title} {desc}"),
                posted_at=datetime.now(timezone.utc).date().isoformat(),
                query=query,
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def fetch_recruiter_jobs(config: AppConfig) -> list[Job]:
    """Fetch jobs across major Malaysia recruitment agencies (Randstad, Michael Page, Ambition, JAC, Hays)."""
    if not config.sources.recruiters:
        return []

    collected: list[Job] = []
    session = requests.Session()
    session.headers.update(HEADERS)
    limit = min(12, config.search.results_per_source)

    for query in config.search.queries:
        slug = _slugify(query)
        if not slug:
            continue

        targets = [
            (
                "randstad",
                f"https://www.randstad.com.my/jobs/q-{slug}/",
                lambda html, q=query: parse_randstad_html(html, q, limit=limit),
            ),
            (
                "michaelpage",
                f"https://www.michaelpage.com.my/jobs/{slug}",
                lambda html, q=query: parse_michaelpage_html(html, q, limit=limit),
            ),
            (
                "ambition",
                f"https://www.ambition.com.my/jobs?{urlencode({'search': query})}",
                lambda html, q=query: parse_venn_recruiter_html(
                    html, q, "ambition", "Ambition Malaysia", "https://www.ambition.com.my", limit=limit
                ),
            ),
            (
                "jac",
                f"https://www.jac-recruitment.my/jobs?{urlencode({'search': query})}",
                lambda html, q=query: parse_venn_recruiter_html(
                    html, q, "jac", "JAC Recruitment Malaysia", "https://www.jac-recruitment.my", limit=limit
                ),
            ),
            (
                "hays",
                f"https://www.hays.com.my/job-search/{quote_plus(slug)}-jobs",
                lambda html, q=query: parse_hays_html(html, q, limit=limit),
            ),
            (
                "monroe",
                f"https://www.monroeconsulting.com/jobs?{urlencode({'search': query, 'location': 'Malaysia'})}",
                lambda html, q=query: parse_venn_recruiter_html(
                    html, q, "monroe", "Monroe Consulting Malaysia", "https://www.monroeconsulting.com", limit=limit
                ),
            ),
        ]

        for name, url, parser in targets:
            try:
                resp = session.get(url, timeout=15)
                if resp.status_code != 200:
                    logger.warning("[%s] HTTP %s for '%s'", name, resp.status_code, query)
                    continue
                parsed = parser(resp.text)
                collected.extend(parsed)
                logger.info("[%s] Fetched %d jobs for '%s'", name, len(parsed), query)
            except Exception as exc:
                logger.warning("[%s] Skipped query '%s' due to error: %s", name, query, exc)

    return collected
