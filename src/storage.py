from __future__ import annotations

from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import sqlite3
from typing import Iterable

from src.config import AppConfig
from src.models import Job


SCHEMA_SQL = """
CREATE TABLE IF NOT EXISTS jobs (
    dedup_key TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    company TEXT NOT NULL,
    location TEXT NOT NULL,
    url TEXT NOT NULL,
    source TEXT NOT NULL,
    description TEXT,
    summary TEXT,
    salary_min INTEGER,
    salary_max INTEGER,
    salary_text TEXT,
    job_type TEXT,
    work_mode TEXT,
    posted_at TEXT,
    scraped_at TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    query TEXT,
    skills_json TEXT,
    extra_sources_json TEXT,
    score INTEGER DEFAULT 50,
    ai_score INTEGER,
    match_reasons_json TEXT,
    red_flags_json TEXT
);
"""


def deduplicate_batch(jobs: Iterable[Job]) -> list[Job]:
    """Merge duplicate listings across boards while preserving alternate apply links."""
    by_key: dict[str, Job] = {}
    for job in jobs:
        existing = by_key.get(job.dedup_key)
        if existing is None:
            by_key[job.dedup_key] = job
            continue

        # Merge alternate source URL if different board
        known_urls = {existing.url} | {s.get("url", "") for s in existing.extra_sources}
        if job.url and job.url not in known_urls:
            existing.extra_sources.append({"source": job.source, "url": job.url})

        # Keep richer description / salary / higher score
        if len(job.description) > len(existing.description):
            existing.description = job.description
        if not existing.summary and job.summary:
            existing.summary = job.summary
        if not existing.salary_text and job.salary_text:
            existing.salary_min = job.salary_min
            existing.salary_max = job.salary_max
            existing.salary_text = job.salary_text
        if existing.work_mode == "unspecified" and job.work_mode != "unspecified":
            existing.work_mode = job.work_mode
        if job.skills:
            existing.skills = sorted(set(existing.skills) | set(job.skills))[:10]
        if job.score > existing.score:
            existing.score = job.score
            existing.match_reasons = job.match_reasons
            existing.red_flags = job.red_flags

    return list(by_key.values())


class JobStore:
    def __init__(self, db_path: str | Path) -> None:
        self.db_path = Path(db_path)
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.conn = sqlite3.connect(self.db_path)
        self.conn.row_factory = sqlite3.Row
        self.conn.executescript(SCHEMA_SQL)
        self.conn.commit()

    def close(self) -> None:
        self.conn.close()

    def upsert_jobs(self, jobs: Iterable[Job]) -> tuple[int, int]:
        """Insert new jobs or update existing ones; returns (new_count, updated_count)."""
        merged = deduplicate_batch(jobs)
        now_iso = datetime.now(timezone.utc).isoformat()
        new_count = 0
        updated_count = 0

        for job in merged:
            row = self.conn.execute(
                "SELECT first_seen_at, extra_sources_json, description, salary_text FROM jobs WHERE dedup_key = ?",
                (job.dedup_key,),
            ).fetchone()

            if row is None:
                self.conn.execute(
                    """
                    INSERT INTO jobs (
                        dedup_key, title, company, location, url, source,
                        description, summary, salary_min, salary_max, salary_text,
                        job_type, work_mode, posted_at, scraped_at, first_seen_at,
                        query, skills_json, extra_sources_json, score, ai_score,
                        match_reasons_json, red_flags_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        job.dedup_key,
                        job.title,
                        job.company,
                        job.location,
                        job.url,
                        job.source,
                        job.description,
                        job.summary,
                        job.salary_min,
                        job.salary_max,
                        job.salary_text,
                        job.job_type,
                        job.work_mode,
                        job.posted_at,
                        job.scraped_at,
                        now_iso,
                        job.query,
                        json.dumps(job.skills),
                        json.dumps(job.extra_sources),
                        job.score,
                        job.ai_score,
                        json.dumps(job.match_reasons),
                        json.dumps(job.red_flags),
                    ),
                )
                new_count += 1
            else:
                prev_extras = json.loads(row["extra_sources_json"] or "[]")
                known_urls = {job.url} | {e.get("url", "") for e in prev_extras}
                merged_extras = list(prev_extras)
                for extra in job.extra_sources:
                    if extra.get("url") and extra["url"] not in known_urls:
                        merged_extras.append(extra)
                        known_urls.add(extra["url"])

                best_desc = job.description if len(job.description) >= len(row["description"] or "") else row["description"]
                best_salary = job.salary_text or row["salary_text"] or ""

                self.conn.execute(
                    """
                    UPDATE jobs SET
                        location = ?,
                        description = ?,
                        summary = CASE WHEN ? != '' THEN ? ELSE summary END,
                        salary_min = COALESCE(?, salary_min),
                        salary_max = COALESCE(?, salary_max),
                        salary_text = ?,
                        work_mode = CASE WHEN ? != 'unspecified' THEN ? ELSE work_mode END,
                        scraped_at = ?,
                        skills_json = ?,
                        extra_sources_json = ?,
                        score = ?,
                        ai_score = COALESCE(?, ai_score),
                        match_reasons_json = ?,
                        red_flags_json = ?
                    WHERE dedup_key = ?
                    """,
                    (
                        job.location,
                        best_desc,
                        job.summary,
                        job.summary,
                        job.salary_min,
                        job.salary_max,
                        best_salary,
                        job.work_mode,
                        job.work_mode,
                        now_iso,
                        json.dumps(job.skills),
                        json.dumps(merged_extras),
                        job.score,
                        job.ai_score,
                        json.dumps(job.match_reasons),
                        json.dumps(job.red_flags),
                        job.dedup_key,
                    ),
                )
                updated_count += 1

        self.conn.commit()
        return new_count, updated_count

    def prune_old_jobs(self, retention_days: int = 30) -> int:
        cutoff = (datetime.now(timezone.utc) - timedelta(days=retention_days)).isoformat()
        cur = self.conn.execute("DELETE FROM jobs WHERE scraped_at < ?", (cutoff,))
        self.conn.commit()
        return cur.rowcount

    def list_jobs(self, limit: int = 500) -> list[dict]:
        rows = self.conn.execute(
            """
            SELECT * FROM jobs
            ORDER BY score DESC, posted_at DESC, first_seen_at DESC
            LIMIT ?
            """,
            (limit,),
        ).fetchall()

        results: list[dict] = []
        for row in rows:
            results.append(
                {
                    "id": row["dedup_key"],
                    "title": row["title"],
                    "company": row["company"],
                    "location": row["location"],
                    "url": row["url"],
                    "source": row["source"],
                    "description": row["description"] or "",
                    "summary": row["summary"] or "",
                    "salary_min": row["salary_min"],
                    "salary_max": row["salary_max"],
                    "salary_text": row["salary_text"] or "",
                    "job_type": row["job_type"] or "",
                    "work_mode": row["work_mode"] or "unspecified",
                    "posted_at": row["posted_at"] or "",
                    "first_seen_at": row["first_seen_at"] or "",
                    "scraped_at": row["scraped_at"] or "",
                    "query": row["query"] or "",
                    "skills": json.loads(row["skills_json"] or "[]"),
                    "extra_sources": json.loads(row["extra_sources_json"] or "[]"),
                    "score": row["score"],
                    "ai_score": row["ai_score"],
                    "match_reasons": json.loads(row["match_reasons_json"] or "[]"),
                    "red_flags": json.loads(row["red_flags_json"] or "[]"),
                }
            )
        return results

    def export_web_json(self, output_path: str | Path, config: AppConfig, source_stats: dict[str, int]) -> Path:
        out_path = Path(output_path)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        jobs = self.list_jobs()

        source_counts: dict[str, int] = {}
        for job in jobs:
            src = job["source"]
            source_counts[src] = source_counts.get(src, 0) + 1

        payload = {
            "meta": {
                "generated_at": datetime.now(timezone.utc).isoformat(),
                "total_jobs": len(jobs),
                "queries": config.search.queries,
                "location": config.search.location,
                "profile_configured": config.profile.has_preferences(),
                "candidate_name": config.profile.candidate_name,
                "delivery_provider": config.delivery.provider,
                "source_counts": source_counts,
                "last_run_fetched": source_stats,
            },
            "jobs": jobs,
        }
        out_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
        return out_path
