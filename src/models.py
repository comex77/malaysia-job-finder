from __future__ import annotations

from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import hashlib
import re
from typing import Any


MALAYSIA_WORK_MODE_PATTERNS = {
    "remote": re.compile(r"\b(remote|work from home|wfh|telecommute|fully remote)\b", re.I),
    "hybrid": re.compile(r"\b(hybrid|flexible work|flexi[\s-]?work|2 days in office|3 days in office)\b", re.I),
    "on-site": re.compile(r"\b(on[\s-]?site|onsite|in[\s-]?office|office[\s-]?based)\b", re.I),
}

COMPANY_SUFFIX_RE = re.compile(
    r"\b(sdn\.?\s*bhd\.?|bhd\.?|berhad|pte\.?\s*ltd\.?|ltd\.?|inc\.?|llc|corp\.?|malaysia)\b",
    re.I,
)


def normalize_text(value: str) -> str:
    cleaned = re.sub(r"[^a-z0-9\s]", " ", (value or "").lower())
    return re.sub(r"\s+", " ", cleaned).strip()


def normalize_company(company: str) -> str:
    stripped = COMPANY_SUFFIX_RE.sub(" ", company or "")
    return normalize_text(stripped) or normalize_text(company)


def compute_dedup_key(title: str, company: str, url: str = "") -> str:
    norm_title = normalize_text(title)
    norm_company = normalize_company(company)
    if norm_title and norm_company:
        basis = f"{norm_company}::{norm_title}"
    else:
        basis = normalize_text(url) or f"{norm_title}::{norm_company}"
    return hashlib.sha1(basis.encode("utf-8")).hexdigest()[:16]


def infer_work_mode(text: str, explicit_remote: bool | None = None) -> str:
    if explicit_remote is True:
        return "remote"
    haystack = text or ""
    if MALAYSIA_WORK_MODE_PATTERNS["hybrid"].search(haystack):
        return "hybrid"
    if MALAYSIA_WORK_MODE_PATTERNS["remote"].search(haystack):
        return "remote"
    if MALAYSIA_WORK_MODE_PATTERNS["on-site"].search(haystack):
        return "on-site"
    return "unspecified"


def parse_salary_myr(raw: str | None) -> tuple[int | None, int | None, str]:
    """Extract monthly MYR min/max from freeform strings like 'RM 4,500 - RM 6,000' or '3500 - 4000'."""
    if not raw:
        return None, None, ""
    text = str(raw).strip()
    if not text or text.lower() in {"undisclosed", "negotiable", "competitive", "n/a", "none", "tbd"}:
        return None, None, ""

    # Match numbers like 3,500 or 4500 or 4.5k
    nums: list[int] = []
    for match in re.finditer(r"(\d+(?:[.,]\d+)?)\s*(k)?", text, re.I):
        num_str = match.group(1).replace(",", "")
        is_k = bool(match.group(2))
        try:
            val = float(num_str)
            if is_k:
                val *= 1000
            int_val = int(round(val))
            # Filter out noise like "1 year" or "5 days"
            if int_val >= 800:
                nums.append(int_val)
        except ValueError:
            continue

    is_yearly = bool(re.search(r"\b(year|yearly|annum|annual|p\.a\.)\b", text, re.I))
    if is_yearly:
        nums = [int(round(n / 12)) for n in nums]

    if not nums:
        return None, None, text

    sal_min = min(nums)
    sal_max = max(nums) if len(nums) > 1 else sal_min
    if sal_min == sal_max:
        formatted = f"RM {sal_min:,}/mo"
    else:
        formatted = f"RM {sal_min:,} – RM {sal_max:,}/mo"
    return sal_min, sal_max, formatted


@dataclass
class Job:
    title: str
    company: str
    location: str
    url: str
    source: str
    description: str = ""
    summary: str = ""
    salary_min: int | None = None
    salary_max: int | None = None
    salary_text: str = ""
    job_type: str = ""
    work_mode: str = "unspecified"
    posted_at: str = ""
    scraped_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    query: str = ""
    skills: list[str] = field(default_factory=list)
    extra_sources: list[dict[str, str]] = field(default_factory=list)
    score: int = 50
    ai_score: int | None = None
    match_reasons: list[str] = field(default_factory=list)
    red_flags: list[str] = field(default_factory=list)
    dedup_key: str = ""

    def __post_init__(self) -> None:
        self.title = (self.title or "").strip()
        self.company = (self.company or "Unknown Company").strip()
        self.location = (self.location or "Malaysia").strip()
        self.url = (self.url or "").strip()
        self.source = (self.source or "unknown").strip().lower()
        if not self.dedup_key:
            self.dedup_key = compute_dedup_key(self.title, self.company, self.url)
        if self.work_mode == "unspecified":
            self.work_mode = infer_work_mode(f"{self.title} {self.location} {self.description}")
        if self.salary_text and self.salary_min is None:
            s_min, s_max, formatted = parse_salary_myr(self.salary_text)
            self.salary_min = s_min
            self.salary_max = s_max
            if formatted:
                self.salary_text = formatted

    def to_dict(self) -> dict[str, Any]:
        return asdict(self)
