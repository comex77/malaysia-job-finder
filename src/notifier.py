from __future__ import annotations

import logging
from typing import Iterable

from src.config import AppConfig
from src.models import Job

logger = logging.getLogger(__name__)


def deliver_notifications(jobs: Iterable[Job], config: AppConfig) -> int:
    """
    Pluggable delivery hook.
    Defaults to `provider: none` so jobs are simply written to the web UI & SQLite.
    Easy to extend with Telegram Bot or Gmail digest later once delivery preference is decided.
    """
    provider = (config.delivery.provider or "none").lower()

    if provider == "none":
        logger.info("[delivery] Provider is 'none' — skipping notifications.")
        return 0

    eligible = [j for j in jobs if j.score >= config.delivery.min_score]
    if not eligible:
        logger.info("[delivery] No jobs met min_score=%d", config.delivery.min_score)
        return 0

    if provider == "telegram":
        logger.info(
            "[delivery] Telegram delivery placeholder (%d eligible jobs). "
            "Configure TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID when ready.",
            len(eligible),
        )
        return 0

    if provider == "email":
        logger.info(
            "[delivery] Email digest placeholder (%d eligible jobs). "
            "Configure SMTP credentials when ready.",
            len(eligible),
        )
        return 0

    logger.warning("[delivery] Unknown delivery provider '%s'; skipping.", provider)
    return 0
