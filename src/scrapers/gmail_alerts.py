from __future__ import annotations

from email import message_from_bytes
from email.header import decode_header
import imaplib
import logging
import os
import re
from urllib.parse import urlparse

from bs4 import BeautifulSoup

from src.config import AppConfig
from src.models import Job

logger = logging.getLogger(__name__)

# Known Malaysian job board URL patterns inside job alert emails
JOB_LINK_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("linkedin", re.compile(r"linkedin\.com/(comm/)?jobs/view/", re.I)),
    ("jobstreet", re.compile(r"jobstreet\.com(\.my)?/(en/)?job/", re.I)),
    ("hiredly", re.compile(r"hiredly\.com/jobs/", re.I)),
    ("indeed", re.compile(r"indeed\.com/(rc/clk|viewjob|pagead)", re.I)),
    ("myfuturejobs", re.compile(r"myfuturejobs\.gov\.my/.*job", re.I)),
    ("ricebowl", re.compile(r"ricebowl\.my/job/", re.I)),
    ("maukerja", re.compile(r"maukerja\.my/job/", re.I)),
    ("glints", re.compile(r"glints\.com/.*/opportunities/jobs/", re.I)),
]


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


def extract_jobs_from_alert_html(html: str, subject: str = "", date_str: str = "") -> list[Job]:
    """Parse job links and titles from LinkedIn/JobStreet/MyFutureJobs/Hiredly email alerts."""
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

        # Normalize tracking query strings for dedup where safe
        parsed = urlparse(href)
        clean_url = f"{parsed.scheme}://{parsed.netloc}{parsed.path}"
        if matched_source == "indeed":
            clean_url = href
        if clean_url in seen_urls:
            continue

        title = re.sub(r"\s+", " ", anchor.get_text(" ", strip=True))
        if len(title) < 4 or title.lower() in {"apply now", "view job", "see more", "view all"}:
            continue

        seen_urls.add(clean_url)
        jobs.append(
            Job(
                title=title[:140],
                company="See listing",
                location="Malaysia",
                url=clean_url,
                source=f"{matched_source}_alert",
                description=f"Imported from email alert: {subject}" if subject else "",
                posted_at=date_str,
                query="email_alert",
            )
        )

    return jobs


def fetch_gmail_alert_jobs(config: AppConfig) -> list[Job]:
    """
    Optional zero-block job ingestion from Gmail alert emails via IMAP.
    Requires GMAIL_ADDRESS and GMAIL_APP_PASSWORD environment variables.
    """
    gmail_cfg = config.sources.gmail_alerts
    if not gmail_cfg.enabled:
        return []

    address = os.getenv("GMAIL_ADDRESS", "").strip()
    app_password = os.getenv("GMAIL_APP_PASSWORD", "").strip()
    if not address or not app_password:
        logger.warning(
            "[gmail_alerts] Enabled in config.yaml, but GMAIL_ADDRESS / GMAIL_APP_PASSWORD not set; skipping."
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

                collected.extend(extract_jobs_from_alert_html(html_body, subject=subject))

        logger.info("[gmail_alerts] Parsed %d jobs from label '%s'", len(collected), gmail_cfg.label)
    except Exception as exc:
        logger.warning("[gmail_alerts] Failed to read Gmail IMAP: %s", exc)

    return collected
