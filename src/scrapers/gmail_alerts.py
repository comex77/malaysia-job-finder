from __future__ import annotations

from email import message_from_bytes
from email.header import decode_header
from email.utils import parsedate_to_datetime
import imaplib
import logging
import os
import re
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from src.config import AppConfig
from src.models import Job, infer_work_mode, parse_salary_myr

logger = logging.getLogger(__name__)

# Known Malaysian job board URL patterns inside job alert emails
JOB_LINK_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("jobstreet", re.compile(r"jobstreet\.com(\.my)?/(en/)?job/", re.I)),
    ("linkedin", re.compile(r"linkedin\.com/(comm/)?jobs/view/", re.I)),
    ("hiredly", re.compile(r"hiredly\.com/jobs/", re.I)),
    ("indeed", re.compile(r"indeed\.com/(rc/clk|viewjob|pagead)", re.I)),
    ("myfuturejobs", re.compile(r"myfuturejobs\.gov\.my/.*job", re.I)),
    ("ricebowl", re.compile(r"ricebowl\.my/(job|jobs)/", re.I)),
    ("maukerja", re.compile(r"maukerja\.my/(job|jobs)/", re.I)),
    ("glints", re.compile(r"glints\.com/.*/opportunities/jobs/", re.I)),
    ("fastjobs", re.compile(r"fastjobs\.my/malaysia-jobs/", re.I)),
]

GENERIC_LINK_TEXT = {
    "apply now",
    "apply",
    "view job",
    "view all",
    "see more",
    "see all jobs",
    "see more jobs",
    "read more",
    "view details",
    "mohon sekarang",
}

MY_LOCATION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("Kuala Lumpur, Malaysia", re.compile(r"\b(kuala lumpur|klcc|bangsar|mont kiara|cheras|kepong|mid valley|kl sentral|bukit bintang|ttdi|bukit jalil)\b", re.I)),
    ("Selangor, Malaysia", re.compile(r"\b(selangor|petaling jaya|subang jaya|shah alam|puchong|cyberjaya|damansara|klang|ampang|kajang|bangi|seri kembangan|sunway|setia alam|rawang|sepang)\b", re.I)),
    ("Penang, Malaysia", re.compile(r"\b(penang|pulau pinang|george town|bayan lepas|butterworth)\b", re.I)),
    ("Johor, Malaysia", re.compile(r"\b(johor bahru|johor|iskandar puteri|skudai|senai)\b", re.I)),
    ("Perak, Malaysia", re.compile(r"\b(perak|ipoh)\b", re.I)),
    ("Melaka, Malaysia", re.compile(r"\b(melaka|malacca)\b", re.I)),
    ("Sabah, Malaysia", re.compile(r"\b(sabah|kota kinabalu)\b", re.I)),
    ("Sarawak, Malaysia", re.compile(r"\b(sarawak|kuching|miri)\b", re.I)),
    ("Negeri Sembilan, Malaysia", re.compile(r"\b(negeri sembilan|seremban)\b", re.I)),
    ("Kedah, Malaysia", re.compile(r"\b(kedah|alor setar|kulim)\b", re.I)),
    ("Pahang, Malaysia", re.compile(r"\b(pahang|kuantan)\b", re.I)),
]

SALARY_SNIPPET_RE = re.compile(
    r"(?:RM|MYR)\s*\d[\d,]*(?:\.\d+)?(?:\s*(?:-|–|to)\s*(?:RM|MYR)?\s*\d[\d,]*(?:\.\d+)?)?(?:\s*(?:per\s*month|/mo|monthly|per\s*annum|/yr))?",
    re.I,
)


def _decode_mime(raw: str | None) -> str:
    if not raw:
        return ""
    parts = decode_header(raw)
    decoded = []
    for chunk, charset in parts:
        if isinstance(chunk, bytes):
            decoded.append(chunk.decode(charset or "utf-8", errors="replace"))
        else:
            decoded.append(str(chunk))
    return "".join(decoded).strip()


def _parse_email_date(raw_date: str | None) -> str:
    if not raw_date:
        return ""
    try:
        return parsedate_to_datetime(raw_date).date().isoformat()
    except Exception:
        return ""


def _extract_location_from_text(text: str) -> str:
    for label, pattern in MY_LOCATION_PATTERNS:
        if pattern.search(text or ""):
            return label
    return "Malaysia"


def _extract_card_context(anchor, title: str) -> tuple[str, str, str, str]:
    """Inspect enclosing table row / card div to extract company, location, salary, and snippet."""
    container = anchor.find_parent(["tr", "div", "li", "td"])
    if container is None:
        return "See listing", "Malaysia", "", ""

    lines = [
        re.sub(r"\s+", " ", ln).strip()
        for ln in container.get_text("\n", strip=True).splitlines()
        if ln.strip()
    ]
    full_text = " | ".join(lines[:8])

    location = _extract_location_from_text(full_text)

    sal_match = SALARY_SNIPPET_RE.search(full_text)
    salary_raw = sal_match.group(0) if sal_match else ""

    company_hint_re = re.compile(
        r"\b(sdn|bhd|berhad|group|holdings|hub|enterprise|solutions|tech|technologies|services|pte|ltd|inc|corp|bank|foods|pharmacy|media|consult)\b",
        re.I,
    )

    # Company is usually the first short non-title line that isn't a salary, pure location, or button label
    company = "See listing"
    title_low = title.lower()
    for ln in lines[:6]:
        low = ln.lower()
        if low == title_low or low in GENERIC_LINK_TEXT:
            continue
        if SALARY_SNIPPET_RE.search(ln):
            continue
        if not company_hint_re.search(ln) and _extract_location_from_text(ln) != "Malaysia" and len(ln) < 35:
            continue
        if 2 <= len(ln) <= 80 and not low.startswith(("posted", "new", "urgent", "featured")):
            company = ln
            break

    return company, location, salary_raw, full_text[:450]


def extract_jobs_from_alert_html(html: str, subject: str = "", date_str: str = "") -> list[Job]:
    """Parse job links, companies, locations, and salaries from Malaysian job alert emails."""
    soup = BeautifulSoup(html or "", "html.parser")
    seen_urls: set[str] = set()
    jobs: list[Job] = []

    for anchor in soup.find_all("a", href=True):
        href = str(anchor["href"]).strip()
        if not href.startswith("http"):
            continue

        matched_source = None
        for src_name, pattern in JOB_LINK_PATTERNS:
            if pattern.search(href):
                matched_source = src_name
                break
        if not matched_source:
            continue

        parsed = urlparse(href)
        clean_url = href if matched_source == "indeed" else f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
        if clean_url in seen_urls:
            continue

        title = re.sub(r"\s+", " ", anchor.get_text(" ", strip=True))
        if len(title) < 4 or title.lower() in GENERIC_LINK_TEXT:
            continue

        seen_urls.add(clean_url)
        company, location, salary_raw, card_snippet = _extract_card_context(anchor, title)
        if location == "Malaysia" and subject:
            location = _extract_location_from_text(subject)

        s_min, s_max, s_text = parse_salary_myr(salary_raw)
        desc_parts = [part for part in (card_snippet, f"From email alert: {subject}" if subject else "") if part]

        jobs.append(
            Job(
                title=title[:140],
                company=company,
                location=location,
                url=clean_url,
                source=f"{matched_source}_alert",
                description="\n".join(desc_parts),
                salary_min=s_min,
                salary_max=s_max,
                salary_text=s_text,
                work_mode=infer_work_mode(f"{title} {card_snippet}"),
                posted_at=date_str,
                query="email_alert",
            )
        )

    return jobs


def fetch_gmail_alert_jobs(config: AppConfig) -> list[Job]:
    """
    Zero-block job ingestion from Gmail alert emails via IMAP.
    Supports JobStreet, MyFutureJobs, RiceBowl, Maukerja, FastJobs, Glints, LinkedIn, and Hiredly.
    Requires GMAIL_ADDRESS and GMAIL_APP_PASSWORD environment variables; skips cleanly if unset.
    """
    gmail_cfg = config.sources.gmail_alerts
    if not gmail_cfg.enabled:
        return []

    address = os.getenv("GMAIL_ADDRESS", "").strip()
    app_password = os.getenv("GMAIL_APP_PASSWORD", "").strip()
    if not address or not app_password:
        logger.info(
            "[gmail_alerts] Ready — add GMAIL_ADDRESS and GMAIL_APP_PASSWORD in GitHub Secrets "
            "to automatically import JobStreet, MyFutureJobs, and RiceBowl email alerts."
        )
        return []

    collected: list[Job] = []
    try:
        with imaplib.IMAP4_SSL(gmail_cfg.imap_host) as imap:
            imap.login(address, app_password)
            status, _ = imap.select(f'"{gmail_cfg.label}"', readonly=True)
            if status != "OK":
                logger.warning("[gmail_alerts] Could not open Gmail label '%s'", gmail_cfg.label)
                return []

            _, data = imap.search(None, "ALL")
            msg_ids = (data[0] or b"").split()[-gmail_cfg.max_emails :]

            for msg_id in reversed(msg_ids):
                _, msg_data = imap.fetch(msg_id, "(RFC822)")
                if not msg_data or not isinstance(msg_data[0], tuple):
                    continue
                msg = message_from_bytes(msg_data[0][1])
                subject = _decode_mime(msg.get("Subject"))
                date_str = _parse_email_date(msg.get("Date"))
                html_body = ""
                if msg.is_multipart():
                    for part in msg.walk():
                        if part.get_content_type() == "text/html":
                            payload = part.get_payload(decode=True)
                            if payload:
                                html_body += payload.decode(
                                    part.get_content_charset() or "utf-8", errors="replace"
                                )
                else:
                    payload = msg.get_payload(decode=True)
                    if payload:
                        html_body = payload.decode(
                            msg.get_content_charset() or "utf-8", errors="replace"
                        )

                collected.extend(extract_jobs_from_alert_html(html_body, subject=subject, date_str=date_str))

        logger.info("[gmail_alerts] Parsed %d jobs from label '%s'", len(collected), gmail_cfg.label)
    except Exception as exc:
        logger.warning("[gmail_alerts] Failed to read Gmail IMAP: %s", exc)

    return collected
