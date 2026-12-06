"""Saved strategy scripts with version history (SQLite, same database as the backtest cache) + the read-only built-in library (files in ./library)."""
from __future__ import annotations

import re
import sqlite3
import time
import uuid
from pathlib import Path

LIB_DIR = Path(__file__).parent / "library"
LIB_TITLES = {"ict_silver_bullet": "ICT Silver Bullet", "ema_crossover": "EMA Crossover", "ema_retest": "EMA Retest", "rsi_reversal": "RSI Reversal",
              "macd_strategy": "MACD Strategy", "bollinger_bands": "Bollinger Bands", "custom_strategy": "Custom Python Strategy", "outside_bar_continuation": "Outside Bar Continuation (One Candle)"}
NAME_RE = re.compile(r"^[\w\- ./]{1,60}$")
MAX_SOURCE = 200_000
SCHEMA = """
CREATE TABLE IF NOT EXISTS lab_scripts(id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, created INTEGER, updated INTEGER, version INTEGER);
CREATE TABLE IF NOT EXISTS lab_script_versions(script_id TEXT, version INTEGER, source TEXT, created INTEGER, note TEXT, PRIMARY KEY(script_id, version));
"""


class ScriptError(ValueError):
    """User-fixable problem (bad name, too large, name taken)."""


def library() -> list[dict]:
    return [{"id": f"lib:{k}", "name": f"strategies/{k}.py", "title": t, "builtin": True, "version": 1} for k, t in LIB_TITLES.items() if (LIB_DIR / f"{k}.py").exists()]


def _lib_source(sid: str) -> str:
    key = sid.removeprefix("lib:")
    if key not in LIB_TITLES:
        raise KeyError(sid)
    return (LIB_DIR / f"{key}.py").read_text()


class Scripts:
    def __init__(self, db: sqlite3.Connection):
        self.db = db
        db.executescript(SCHEMA)

    def list(self) -> list[dict]:
        rows = self.db.execute("SELECT id,name,updated,version FROM lab_scripts ORDER BY name").fetchall()
        return library() + [{"id": i, "name": n, "title": n, "builtin": False, "updated": u, "version": v} for i, n, u, v in rows]

    def get(self, sid: str, version: int | None = None) -> dict:
        if sid.startswith("lib:"):
            lib = next((x for x in library() if x["id"] == sid), None)
            if not lib:
                raise KeyError(sid)
            return {**lib, "source": _lib_source(sid)}
        row = self.db.execute("SELECT id,name,updated,version FROM lab_scripts WHERE id=?", (sid,)).fetchone()
        if not row:
            raise KeyError(sid)
        v = version or row[3]
        src = self.db.execute("SELECT source FROM lab_script_versions WHERE script_id=? AND version=?", (sid, v)).fetchone()
        if not src:
            raise KeyError(f"{sid} v{v}")
        return {"id": row[0], "name": row[1], "title": row[1], "builtin": False, "updated": row[2], "version": v, "latest": row[3], "source": src[0]}

    def versions(self, sid: str) -> list[dict]:
        self.get(sid)
        return [{"version": v, "created": c, "note": n} for v, c, n in self.db.execute("SELECT version,created,note FROM lab_script_versions WHERE script_id=? ORDER BY version DESC", (sid,))]

    def save(self, name: str, source: str, sid: str | None = None, note: str = "") -> dict:
        """Create (sid None) or append a new version (only when the source changed). Renames when `name` differs."""
        if not NAME_RE.match(name) or ".." in name:
            raise ScriptError("name must be 1-60 characters: letters, digits, space, _ - . /")
        if len(source) > MAX_SOURCE:
            raise ScriptError("script larger than 200 kB")
        now = int(time.time() * 1000)
        try:
            with self.db:
                if sid is None:
                    sid = uuid.uuid4().hex[:12]
                    self.db.execute("INSERT INTO lab_scripts VALUES(?,?,?,?,1)", (sid, name, now, now))
                    self.db.execute("INSERT INTO lab_script_versions VALUES(?,?,?,?,?)", (sid, 1, source, now, note[:200]))
                else:
                    cur = self.get(sid)
                    if cur["builtin"]:
                        raise ScriptError("built-in scripts are read-only; duplicate it first")
                    v = cur["latest"]
                    if cur["source"] != source:
                        v += 1
                        self.db.execute("INSERT INTO lab_script_versions VALUES(?,?,?,?,?)", (sid, v, source, now, note[:200]))
                    self.db.execute("UPDATE lab_scripts SET name=?, updated=?, version=? WHERE id=?", (name, now, v, sid))
        except sqlite3.IntegrityError as e:
            raise ScriptError(f"a script named {name!r} already exists") from e
        return self.get(sid)

    def duplicate(self, sid: str, name: str) -> dict:
        return self.save(name, self.get(sid)["source"], None, f"copy of {sid}")

    def delete(self, sid: str) -> int:
        if sid.startswith("lib:"):
            raise ScriptError("built-in scripts cannot be deleted")
        with self.db:
            self.db.execute("DELETE FROM lab_script_versions WHERE script_id=?", (sid,))
            return self.db.execute("DELETE FROM lab_scripts WHERE id=?", (sid,)).rowcount
