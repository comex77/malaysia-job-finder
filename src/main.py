from __future__ import annotations

import argparse
import logging
from pathlib import Path

from src.config import load_config
from src.models import Job
from src.notifier import deliver_notifications
from src.scoring import filter_and_score_jobs
from src.scrapers.gmail_alerts import fetch_gmail_alert_jobs
from src.scrapers.hiredly_scraper import fetch_hiredly_jobs
from src.scrapers.jobspy_scraper import fetch_jobspy_jobs
from src.scrapers.jobstreet_scraper import fetch_jobstreet_jobs
from src.scrapers.recruiters_scraper import fetch_recruiter_jobs
from src.scrapers.talentvis_scraper import fetch_talentvis_jobs
from src.storage import JobStore, deduplicate_batch

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s | %(levelname)-7s | %(message)s",
    datefmt="%H:%M:%S",
)
logger = logging.getLogger(__name__)


def run_pipeline(config_path: str | Path = "config.yaml", skip_ai: bool = False) -> dict[str, int]:
    config = load_config(config_path)
    logger.info(
        "Starting Malaysia Job Finder | queries=%s | delivery=%s | profile_configured=%s",
        config.search.queries,
        config.delivery.provider,
        config.profile.has_preferences(),
    )

    raw_jobs: list[Job] = []
    source_stats: dict[str, int] = {}

    fetchers = [
        ("jobspy", fetch_jobspy_jobs),
        ("hiredly", fetch_hiredly_jobs),
        ("recruiters", fetch_recruiter_jobs),
        ("talentvis", fetch_talentvis_jobs),
        ("jobstreet", fetch_jobstreet_jobs),
        ("gmail_alerts", fetch_gmail_alert_jobs),
    ]

    for name, fn in fetchers:
        found = fn(config)
        source_stats[name] = len(found)
        raw_jobs.extend(found)

    deduped = deduplicate_batch(raw_jobs)
    scored = filter_and_score_jobs(deduped, config=config, skip_ai=skip_ai)

    store = JobStore(config.storage.sqlite_path)
    try:
        new_count, updated_count = store.upsert_jobs(scored)
        pruned = store.prune_old_jobs(config.storage.retention_days)
        out_path = store.export_web_json(
            config.storage.web_json_path,
            config=config,
            source_stats=source_stats,
        )
    finally:
        store.close()

    deliver_notifications(scored, config=config)

    logger.info(
        "Done! fetched=%d | unique=%d | new=%d | updated=%d | pruned=%d | exported=%s",
        len(raw_jobs),
        len(scored),
        new_count,
        updated_count,
        pruned,
        out_path,
    )
    return {
        "fetched": len(raw_jobs),
        "unique": len(scored),
        "new": new_count,
        "updated": updated_count,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description="Malaysia Job Finder (Zero-Cost Pipeline)")
    parser.add_argument("--config", default="config.yaml", help="Path to config.yaml")
    parser.add_argument("--skip-ai", action="store_true", help="Skip optional Gemini AI scoring")
    args = parser.parse_args()
    run_pipeline(config_path=args.config, skip_ai=args.skip_ai)


if __name__ == "__main__":
    main()
