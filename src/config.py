from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path
from typing import Any
import json

try:
    import yaml
except ImportError:  # pragma: no cover
    yaml = None


@dataclass
class SearchConfig:
    queries: list[str] = field(default_factory=lambda: ["project manager", "operations executive"])
    location: str = "Kuala Lumpur, Malaysia"
    country: str = "Malaysia"
    allowed_locations: list[str] = field(default_factory=lambda: ["Kuala Lumpur", "Selangor"])
    hours_old: int = 72
    results_per_source: int = 15


@dataclass
class GmailAlertsConfig:
    enabled: bool = False
    imap_host: str = "imap.gmail.com"
    label: str = "JobAlerts"
    max_emails: int = 30


@dataclass
class SourcesConfig:
    linkedin: bool = True
    indeed: bool = True
    google_jobs: bool = True
    glassdoor: bool = False
    jobstreet: bool = True
    hiredly: bool = True
    talentvis: bool = True
    recruiters: bool = True
    gmail_alerts: GmailAlertsConfig = field(default_factory=GmailAlertsConfig)


@dataclass
class ProfileConfig:
    """All fields are optional so the app works immediately without a configured profile."""

    candidate_name: str = ""
    target_roles: list[str] = field(default_factory=list)
    preferred_locations: list[str] = field(default_factory=list)
    work_modes: list[str] = field(default_factory=list)
    must_have_keywords: list[str] = field(default_factory=list)
    nice_to_have_keywords: list[str] = field(default_factory=list)
    exclude_keywords: list[str] = field(default_factory=list)
    exclude_companies: list[str] = field(default_factory=list)
    min_salary_myr: int | None = None
    resume_summary: str = ""

    def has_preferences(self) -> bool:
        return bool(
            self.target_roles
            or self.must_have_keywords
            or self.nice_to_have_keywords
            or self.work_modes
            or self.min_salary_myr
            or self.resume_summary.strip()
        )


@dataclass
class AIScoringConfig:
    enabled: bool = True
    provider: str = "gemini"
    model: str = "gemini-2.5-flash"
    max_jobs_per_run: int = 25
    min_rule_score_for_ai: int = 40


@dataclass
class DeliveryConfig:
    provider: str = "none"
    min_score: int = 70


@dataclass
class StorageConfig:
    sqlite_path: str = "data/jobs.db"
    web_json_path: str = "docs/data/jobs.json"
    retention_days: int = 30


@dataclass
class AppConfig:
    search: SearchConfig = field(default_factory=SearchConfig)
    sources: SourcesConfig = field(default_factory=SourcesConfig)
    profile: ProfileConfig = field(default_factory=ProfileConfig)
    ai_scoring: AIScoringConfig = field(default_factory=AIScoringConfig)
    delivery: DeliveryConfig = field(default_factory=DeliveryConfig)
    storage: StorageConfig = field(default_factory=StorageConfig)


def _as_list(value: Any) -> list[str]:
    if not value:
        return []
    if isinstance(value, str):
        return [value.strip()] if value.strip() else []
    return [str(item).strip() for item in value if str(item).strip()]


def load_config(path: str | Path = "config.yaml") -> AppConfig:
    cfg_path = Path(path)
    if not cfg_path.exists():
        return AppConfig()

    raw_text = cfg_path.read_text(encoding="utf-8")
    if cfg_path.suffix.lower() == ".json":
        data = json.loads(raw_text) or {}
    else:
        if yaml is None:
            raise RuntimeError("PyYAML is required to parse config.yaml. Run: pip install -r requirements.txt")
        data = yaml.safe_load(raw_text) or {}

    search_raw = data.get("search") or {}
    sources_raw = data.get("sources") or {}
    gmail_raw = sources_raw.get("gmail_alerts") or {}
    profile_raw = data.get("profile") or {}
    ai_raw = data.get("ai_scoring") or {}
    delivery_raw = data.get("delivery") or {}
    storage_raw = data.get("storage") or {}

    return AppConfig(
        search=SearchConfig(
            queries=_as_list(search_raw.get("queries")) or ["project manager"],
            location=str(search_raw.get("location") or "Kuala Lumpur, Malaysia"),
            country=str(search_raw.get("country") or "Malaysia"),
            allowed_locations=_as_list(search_raw.get("allowed_locations")),
            hours_old=int(search_raw.get("hours_old") or 72),
            results_per_source=int(search_raw.get("results_per_source") or 15),
        ),
        sources=SourcesConfig(
            linkedin=bool(sources_raw.get("linkedin", True)),
            indeed=bool(sources_raw.get("indeed", True)),
            google_jobs=bool(sources_raw.get("google_jobs", True)),
            glassdoor=bool(sources_raw.get("glassdoor", False)),
            jobstreet=bool(sources_raw.get("jobstreet", True)),
            hiredly=bool(sources_raw.get("hiredly", True)),
            talentvis=bool(sources_raw.get("talentvis", True)),
            recruiters=bool(sources_raw.get("recruiters", True)),
            gmail_alerts=GmailAlertsConfig(
                enabled=bool(gmail_raw.get("enabled", False)),
                imap_host=str(gmail_raw.get("imap_host") or "imap.gmail.com"),
                label=str(gmail_raw.get("label") or "JobAlerts"),
                max_emails=int(gmail_raw.get("max_emails") or 30),
            ),
        ),
        profile=ProfileConfig(
            candidate_name=str(profile_raw.get("candidate_name") or "").strip(),
            target_roles=_as_list(profile_raw.get("target_roles")),
            preferred_locations=_as_list(profile_raw.get("preferred_locations")),
            work_modes=[m.lower() for m in _as_list(profile_raw.get("work_modes"))],
            must_have_keywords=_as_list(profile_raw.get("must_have_keywords")),
            nice_to_have_keywords=_as_list(profile_raw.get("nice_to_have_keywords")),
            exclude_keywords=_as_list(profile_raw.get("exclude_keywords")),
            exclude_companies=_as_list(profile_raw.get("exclude_companies")),
            min_salary_myr=(
                int(profile_raw["min_salary_myr"])
                if profile_raw.get("min_salary_myr") not in (None, "")
                else None
            ),
            resume_summary=str(profile_raw.get("resume_summary") or "").strip(),
        ),
        ai_scoring=AIScoringConfig(
            enabled=bool(ai_raw.get("enabled", True)),
            provider=str(ai_raw.get("provider") or "gemini").lower(),
            model=str(ai_raw.get("model") or "gemini-2.5-flash"),
            max_jobs_per_run=int(ai_raw.get("max_jobs_per_run") or 25),
            min_rule_score_for_ai=int(ai_raw.get("min_rule_score_for_ai") or 40),
        ),
        delivery=DeliveryConfig(
            provider=str(delivery_raw.get("provider") or "none").lower(),
            min_score=int(delivery_raw.get("min_score") or 70),
        ),
        storage=StorageConfig(
            sqlite_path=str(storage_raw.get("sqlite_path") or "data/jobs.db"),
            web_json_path=str(storage_raw.get("web_json_path") or "docs/data/jobs.json"),
            retention_days=int(storage_raw.get("retention_days") or 30),
        ),
    )
