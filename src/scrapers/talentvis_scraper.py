from __future__ import annotations

from datetime import datetime
import html as html_lib
import logging
import re
from urllib.parse import urlencode

import requests

from src.config import AppConfig
from src.models import Job, infer_work_mode

logger = logging.getLogger(__name__)

TALENTVIS_API = "https://talentvis.com/site/job-lists"
TALENTVIS_BASE = "https://talentvis.com"

HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Accept-Language": "en-MY,en;q=0.9",
}

OUT_OF_AREA_RE = re.compile(
    r"\b(penang|pulau pinang|george town|bayan lepas|butterworth|johor bahru|johor|iskandar puteri|"
    r"ipoh|perak|melaka|malacca|sabah|kota kinabalu|sarawak|kuching|miri|kuantan|pahang|kedah|alor setar|kulim)\b",
    re.I,
)
KL_RE = re.compile(r"\b(kuala lumpur|klcc|bangsar|mont kiara|cheras|mid valley|kl sentral|bukit bintang|bukit jalil)\b", re.I)
SELANGOR_RE = re.compile(
    r"\b(selangor|petaling jaya|subang jaya|subang|shah alam|puchong|cyberjaya|damansara|klang|ampang|kajang|bangi|sunway|setia alam)\b",
    re.I,
)


def _html_to_text(raw_html: str) -> str:
    if not raw_html:
        return ""
    text = re.sub(r"<\s*br\s*/?>", "\n", raw_html, flags=re.I)
    text = re.sub(r"</\s*(p|div|li|h[1-6])\s*>", "\n", text, flags=re.I)
    text = re.sub(r"<\s*li[^>]*>", "• ", text, flags=re.I)
    text = re.sub(r"<[^>]+>", "", text)
    text = html_lib.unescape(text)
    text = re.sub(r"[ \t]+\n", "\n", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()


def _parse_talentvis_date(raw: str | None) -> str:
    """Convert 'Jun 22, 2023, 1:46:15 AM - 3 years ago' to '2023-06-22'."""
    if not raw:
        return ""
    head = str(raw).split(" - ")[0].strip()
    m = re.match(r"([A-Za-z]{3,9}\s+\d{1,2},\s+\d{4})", head)
    if not m:
        return ""
    for fmt in ("%b %d, %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(m.group(1), fmt).date().isoformat()
        except ValueError:
            continue
    return ""


def _infer_talentvis_location(blob: str) -> str:
    if KL_RE.search(blob):
        return "Kuala Lumpur, Malaysia"
    if SELANGOR_RE.search(blob):
        return "Selangor, Malaysia"
    m_out = OUT_OF_AREA_RE.search(blob)
    if m_out:
        return f"{m_out.group(1).title()}, Malaysia"
    # Talentvis Malaysia HQ primarily places Klang Valley roles when state is omitted
    return "Kuala Lumpur / Selangor, Malaysia"


def parse_talentvis_payload(payload: dict, query: str, limit: int = 15) -> list[Job]:
    """Parse Talentvis Malaysia (/site/job-lists?country=2) JSON payload into Job objects."""
    items = payload.get("data") or []
    jobs: list[Job] = []

    for item in items:
        if not isinstance(item, dict):
            continue
        title = (item.get("job_title") or "").strip()
        id_hashed = (item.get("idHashed") or "").strip()
        if not title or not id_hashed:
            continue

        country_obj = item.get("country") or {}
        if isinstance(country_obj, dict):
            c_name = str(country_obj.get("name") or "").lower()
            if c_name and c_name != "malaysia":
                continue

        desc = _html_to_text(item.get("description") or "")
        resp_text = _html_to_text(item.get("responsibilities") or "")
        req_text = _html_to_text(item.get("requirement") or "")

        sections = []
        if desc:
            sections.append(desc)
        if resp_text:
            sections.append(f"Responsibilities:\n{resp_text}")
        if req_text:
            sections.append(f"Requirements:\n{req_text}")
        full_description = "\n\n".join(sections).strip()

        location = _infer_talentvis_location(f"{title}\n{full_description}")

        def _to_int(v) -> int | None:
            try:
                num = int(float(str(v).replace(",", "").strip()))
                return num if num >= 500 else None
            except (TypeError, ValueError):
                return None

        raw_from = _to_int(item.get("salary_from"))
        raw_to = _to_int(item.get("salary_to"))
        nums = [n for n in (raw_from, raw_to) if n is not None]
        s_min = min(nums) if nums else None
        s_max = max(nums) if nums else None
        if s_min and s_max:
            s_text = f"RM {s_min:,}/mo" if s_min == s_max else f"RM {s_min:,} – RM {s_max:,}/mo"
        else:
            s_text = ""

        url_detail = (item.get("url_detail") or "").strip()
        if url_detail.startswith("http"):
            job_url = url_detail
        elif url_detail.startswith("/"):
            job_url = f"{TALENTVIS_BASE}{url_detail}"
        else:
            job_url = f"{TALENTVIS_BASE}/en/jobs/{id_hashed}"

        categories = item.get("category_detail") or []
        skills = [str(c).strip() for c in categories if str(c).strip()][:8]

        jobs.append(
            Job(
                title=title,
                company="Talentvis Malaysia",
                location=location,
                url=job_url,
                source="talentvis",
                description=full_description,
                summary=desc[:280] if desc else "",
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                job_type=(item.get("type_text") or "Full-Time").strip(),
                work_mode=infer_work_mode(f"{title} {full_description}"),
                posted_at=_parse_talentvis_date(item.get("posted")),
                query=query,
                skills=skills,
            )
        )
        if len(jobs) >= limit:
            break

    return jobs


def fetch_talentvis_jobs(config: AppConfig) -> list[Job]:
    """Fetch Malaysia job listings from Talentvis (/site/job-lists?country=2)."""
    if not config.sources.talentvis:
        return []

    collected: list[Job] = []
    session = requests.Session()
    session.headers.update(HEADERS)

    for query in config.search.queries:
        params = {
            "q": query,
            "offset": 0,
            "sortDescending": 1,
            "country": 2,  # Malaysia
        }
        try:
            resp = session.get(f"{TALENTVIS_API}?{urlencode(params)}", timeout=15)
            resp.raise_for_status()
            parsed = parse_talentvis_payload(
                resp.json(),
                query=query,
                limit=config.search.results_per_source,
            )
            collected.extend(parsed)
            logger.info("[talentvis] Fetched %d jobs for '%s'", len(parsed), query)
        except Exception as exc:
            logger.warning("[talentvis] Skipped query '%s' due to error: %s", query, exc)

    return collected
