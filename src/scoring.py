from __future__ import annotations

import json
import logging
import os
import re
from typing import Iterable

import requests

from src.config import AppConfig, ProfileConfig
from src.models import Job

logger = logging.getLogger(__name__)

# Common Malaysian city/district aliases so jobs listed as "Petaling Jaya" or "Puchong"
# still match when allowed_locations is ["Kuala Lumpur", "Selangor"].
LOCATION_ALIASES: dict[str, tuple[str, ...]] = {
    "kuala lumpur": (
        "kuala lumpur",
        "wp kuala lumpur",
        "w.p. kuala lumpur",
        "federal territory of kuala lumpur",
        "klcc",
        "bangsar",
        "mont kiara",
        "bukit bintang",
        "cheras",
        "kepong",
        "setapak",
        "wangsa maju",
        "brickfields",
        "mid valley",
        "kl sentral",
        "sri hartamas",
        "taman tun dr ismail",
        "ttdi",
        "m14",
    ),
    "selangor": (
        "selangor",
        "petaling jaya",
        "subang jaya",
        "subang",
        "shah alam",
        "puchong",
        "cyberjaya",
        "damansara",
        "klang",
        "ampang",
        "kajang",
        "bangi",
        "seri kembangan",
        "sunway",
        "bandar sunway",
        "setia alam",
        "rawang",
        "sepang",
        "sungai buloh",
        "batu caves",
        "gombak",
        "puncak alam",
        "usj",
        "kota damansara",
        "mutiara damansara",
        "ara damansara",
        "m10",
    ),
}


def matches_allowed_locations(job: Job, allowed_locations: list[str]) -> bool:
    """Return True if allowed_locations is empty or the job's location matches one of them."""
    if not allowed_locations:
        return True

    loc_low = (job.location or "").strip().lower()
    # User-subscribed email alerts that omit a city default to "Malaysia" — keep them,
    # while still dropping any alert explicitly located in another state (e.g. Penang, Johor).
    if job.query == "email_alert" and loc_low == "malaysia":
        return True

    for allowed in allowed_locations:
        key = allowed.strip().lower()
        if not key:
            continue
        aliases = LOCATION_ALIASES.get(key, (key,))
        if any(alias in loc_low for alias in aliases):
            return True
    return False


AGENCY_RE = re.compile(
    r"\b(hays|robert walters|randstad|michael page|adecco|persolkelly|agensi pekerjaan|"
    r"manpowergroup|recruit express|jac recruitment|kelly services|ambition malaysia|page personnel)\b",
    re.I,
)


def detect_malaysia_red_flags(job: Job) -> list[str]:
    """Detect common Malaysia job-listing cautions without needing an LLM API key."""
    hay = f"{job.title} {job.description} {job.summary} {job.job_type}"
    flags: list[str] = []

    if re.search(
        r"\b(mandarin[\s-]*(speaking|speaker|required|proficient|fluent)|fluent in mandarin|"
        r"chinese[\s-]*speaking|must speak mandarin|able to (speak|read|write)[\w\s,/]*mandarin)\b",
        hay,
        re.I,
    ):
        flags.append("Mandarin required")
    if re.search(r"\b(contract|fixed[\s-]*term|1[\s-]*year contract|12[\s-]*month)\b", f"{job.title} {job.job_type}", re.I):
        flags.append("Contract role")
    if re.search(
        r"\b(6[\s-]*(working\s*)?days|5\.5[\s-]*days|alternate saturday|rotational shift|night shift|shift work)\b",
        hay,
        re.I,
    ):
        flags.append("6-day / shift work")
    if re.search(r"\b(own transport|possess own vehicle|own car)\b", hay, re.I):
        flags.append("Own transport required")
    if AGENCY_RE.search(job.company or ""):
        flags.append("Recruitment agency")

    return flags


def is_excluded(job: Job, profile: ProfileConfig) -> bool:
    """Return True if a job violates explicit title or company exclusions."""
    title_low = job.title.lower()
    company_low = job.company.lower()

    for kw in profile.exclude_keywords:
        if kw.lower() in title_low:
            return True

    for comp in profile.exclude_companies:
        if comp.lower() in company_low:
            return True

    return False


def score_job_rules(job: Job, profile: ProfileConfig) -> Job:
    """
    Score a job from 0 to 100 using lightweight, zero-cost rules.
    Works gracefully even when the user hasn't configured a target profile yet.
    """
    score = 50
    reasons: list[str] = []
    red_flags: list[str] = []

    title_low = job.title.lower()
    desc_low = f"{job.title} {job.description} {job.summary} {' '.join(job.skills)}".lower()
    loc_low = job.location.lower()

    # 1. Target role match
    if profile.target_roles:
        matched_roles = [r for r in profile.target_roles if r.lower() in title_low]
        if matched_roles:
            score += 22
            reasons.append(f"Role match: {matched_roles[0]}")

    # 2. Preferred locations
    if profile.preferred_locations:
        matched_loc = next(
            (loc for loc in profile.preferred_locations if loc.lower() in f"{loc_low} {job.work_mode}"),
            None,
        )
        if matched_loc:
            score += 10
            reasons.append(f"Location: {matched_loc}")

    # 3. Work mode preference
    if profile.work_modes:
        if job.work_mode in profile.work_modes:
            score += 10
            reasons.append(f"Work mode: {job.work_mode}")
        elif job.work_mode != "unspecified":
            score -= 8
            red_flags.append(f"Work mode is {job.work_mode}")

    # 4. Must-have keywords
    if profile.must_have_keywords:
        hits = [kw for kw in profile.must_have_keywords if kw.lower() in desc_low]
        ratio = len(hits) / len(profile.must_have_keywords)
        score += int(round(ratio * 22))
        if hits:
            reasons.append(f"Key skills: {', '.join(hits[:4])}")
        else:
            score -= 10
            red_flags.append("Missing must-have keywords")

    # 5. Nice-to-have keywords
    if profile.nice_to_have_keywords:
        hits = [kw for kw in profile.nice_to_have_keywords if kw.lower() in desc_low]
        if hits:
            score += min(12, len(hits) * 4)
            reasons.append(f"Bonus: {', '.join(hits[:3])}")

    # 6. Salary transparency & MYR floor
    if job.salary_min or job.salary_max:
        score += 3
        if profile.min_salary_myr:
            top_sal = job.salary_max or job.salary_min or 0
            if top_sal >= profile.min_salary_myr:
                score += 10
                reasons.append(f"Meets RM {profile.min_salary_myr:,} floor")
            else:
                score -= 18
                red_flags.append(f"Below RM {profile.min_salary_myr:,} target")
        else:
            reasons.append("Salary listed")

    # 7. Listing completeness & freshness bonus (helpful when profile is empty)
    if not profile.has_preferences():
        if job.description and len(job.description) > 120:
            score += 2
        if job.work_mode in ("remote", "hybrid"):
            score += 5
            reasons.append(f"{job.work_mode.title()} option")
        if job.query and any(tok in title_low for tok in job.query.lower().split() if len(tok) >= 3):
            score += 12
            reasons.append(f"Matches search '{job.query}'")
        if job.posted_at:
            score += 4
            reasons.append("Recently posted")

    for flag in detect_malaysia_red_flags(job):
        if flag not in red_flags:
            red_flags.append(flag)

    job.score = max(0, min(100, score))
    job.match_reasons = reasons[:5]
    job.red_flags = red_flags[:5]
    return job


def _call_gemini_score(job: Job, profile: ProfileConfig, api_key: str, model: str) -> dict | None:
    """Call Google AI Studio's free-tier Gemini API using plain requests (zero extra SDK)."""
    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent?key={api_key}"
    )

    profile_blob = {
        "target_roles": profile.target_roles,
        "preferred_locations": profile.preferred_locations,
        "work_modes": profile.work_modes,
        "must_have_keywords": profile.must_have_keywords,
        "nice_to_have_keywords": profile.nice_to_have_keywords,
        "min_salary_myr": profile.min_salary_myr,
        "resume_summary": profile.resume_summary[:1500],
    }

    prompt = (
        "You are a concise career assistant for jobs in Malaysia. "
        "Evaluate how well this job matches the candidate profile (if profile is sparse, "
        "rate overall clarity and quality of the role). Return ONLY valid JSON with keys:\n"
        '{"score": <integer 0-100>, "summary": "<1-2 sentence plain summary>", '
        '"reasons": ["<short pro>"], "red_flags": ["<short caution>"]}\n\n'
        f"Candidate profile:\n{json.dumps(profile_blob)}\n\n"
        f"Job:\nTitle: {job.title}\nCompany: {job.company}\nLocation: {job.location}\n"
        f"Salary: {job.salary_text or 'Not listed'}\nWork mode: {job.work_mode}\n"
        f"Description:\n{(job.description or job.summary)[:2200]}"
    )

    resp = requests.post(
        endpoint,
        json={
            "contents": [{"parts": [{"text": prompt}]}],
            "generationConfig": {
                "temperature": 0.2,
                "responseMimeType": "application/json",
            },
        },
        timeout=20,
    )
    resp.raise_for_status()
    data = resp.json()
    text = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
    )
    if not text:
        return None

    # Strip code fences if any
    cleaned = re.sub(r"^```(?:json)?\s*|\s*```$", "", text.strip(), flags=re.S)
    return json.loads(cleaned)


def filter_and_score_jobs(
    jobs: Iterable[Job],
    config: AppConfig,
    skip_ai: bool = False,
) -> list[Job]:
    """Filter by location and exclusions, compute rule scores, and optionally enrich via Gemini."""
    scored: list[Job] = []
    for job in jobs:
        if not matches_allowed_locations(job, config.search.allowed_locations):
            continue
        if is_excluded(job, config.profile):
            continue
        scored.append(score_job_rules(job, config.profile))

    scored.sort(key=lambda j: j.score, reverse=True)

    gemini_key = os.getenv("GEMINI_API_KEY", "").strip()
    if (
        not skip_ai
        and config.ai_scoring.enabled
        and config.ai_scoring.provider == "gemini"
        and gemini_key
    ):
        ai_count = 0
        for job in scored:
            if ai_count >= config.ai_scoring.max_jobs_per_run:
                break
            if job.score < config.ai_scoring.min_rule_score_for_ai:
                continue
            try:
                result = _call_gemini_score(
                    job,
                    profile=config.profile,
                    api_key=gemini_key,
                    model=config.ai_scoring.model,
                )
                if not isinstance(result, dict):
                    continue
                ai_val = int(result.get("score", job.score))
                job.ai_score = max(0, min(100, ai_val))
                job.score = int(round((job.score * 0.35) + (job.ai_score * 0.65)))
                if result.get("summary"):
                    job.summary = str(result["summary"]).strip()
                if isinstance(result.get("reasons"), list) and result["reasons"]:
                    job.match_reasons = [str(r).strip() for r in result["reasons"][:4] if str(r).strip()]
                if isinstance(result.get("red_flags"), list):
                    job.red_flags = [str(r).strip() for r in result["red_flags"][:3] if str(r).strip()]
                ai_count += 1
            except Exception as exc:
                logger.warning("[ai_scoring] Gemini call failed for '%s': %s", job.title, exc)
                break
        if ai_count:
            logger.info("[ai_scoring] Enriched %d jobs via free Gemini API", ai_count)
    else:
        logger.info("[ai_scoring] Running in 100% rule-based mode (no GEMINI_API_KEY configured)")

    scored.sort(key=lambda j: (j.score, j.posted_at), reverse=True)
    return scored
