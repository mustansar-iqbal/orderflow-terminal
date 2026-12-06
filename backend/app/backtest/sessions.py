"""Trading sessions in New York local time (DST-aware). Silver Bullet windows are the ICT one-hour windows; BROAD labels bucket every trade for reporting."""
from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

NY = ZoneInfo("America/New_York")
# name -> (start_hour, end_hour) NY local, end exclusive
SILVER_BULLET = {"london": (3, 4), "ny_am": (10, 11), "ny_pm": (14, 15)}
BROAD = {"asia": (20, 3), "london": (3, 8), "ny_am": (8, 12), "ny_pm": (12, 17)}  # hours wrap past midnight when start > end


def ny_hour(ts_ms: int) -> float:
    d = datetime.fromtimestamp(ts_ms / 1000, tz=timezone.utc).astimezone(NY)
    return d.hour + d.minute / 60


def _in(h: float, a: int, b: int) -> bool:
    return a <= h < b if a < b else (h >= a or h < b)


def silver_bullet_window(ts_ms: int, names: list[str] | tuple[str, ...]) -> str | None:
    """Name of the enabled Silver Bullet window containing `ts_ms`, else None."""
    h = ny_hour(ts_ms)
    return next((n for n in names if n in SILVER_BULLET and _in(h, *SILVER_BULLET[n])), None)


def broad_session(ts_ms: int) -> str:
    h = ny_hour(ts_ms)
    return next((n for n, (a, b) in BROAD.items() if _in(h, a, b)), "off_hours")


def session_allowed(ts_ms: int, session: str) -> bool:
    """Generic session filter for non-ICT strategies: 'all' or one BROAD name."""
    return session == "all" or broad_session(ts_ms) == session
