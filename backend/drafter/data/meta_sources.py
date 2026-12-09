"""Cached meta-statistics fetchers for multiple sources:
- Stratz per-position stats by rank bracket (HERALD_GUARDIAN .. DIVINE_IMMORTAL)
- Stratz pure IMMORTAL per-position stats (high-MMR meta equivalent to ProTracker)
- OpenDota /heroStats (pro tournament picks/bans/wins + global pub bracket trends)
"""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

import httpx

from .. import config
from . import stratz

CACHE_DIR = config.DATA / "meta_sources"
TTL = 6 * 3600  # 6 hours

STRATZ_BRACKET_ENUMS: dict[str, tuple[list[str], str]] = {
    "HERALD_GUARDIAN": (["HERALD", "GUARDIAN"], "HERALD_GUARDIAN"),
    "CRUSADER_ARCHON": (["CRUSADER", "ARCHON"], "CRUSADER_ARCHON"),
    "LEGEND_ANCIENT": (["LEGEND", "ANCIENT"], "LEGEND_ANCIENT"),
    "DIVINE_IMMORTAL": (["DIVINE", "IMMORTAL"], "DIVINE_IMMORTAL"),
    "IMMORTAL": (["IMMORTAL"], "DIVINE_IMMORTAL"),
}


def _read_cache(path: Path) -> dict | None:
    try:
        return json.loads(path.read_text(encoding="utf-8")) if path.exists() else None
    except (OSError, ValueError):
        return None


def _write_cache(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    import tempfile
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False, suffix=".tmp") as f:
        tmp = Path(f.name)
    try:
        tmp.write_text(json.dumps(data, separators=(",", ":")), encoding="utf-8")
        tmp.replace(path)
    finally:
        tmp.unlink(missing_ok=True)


def stratz_meta(bracket_key: str, *, force: bool = False) -> dict | None:
    """Per-position weekly stats + bans from Stratz for `bracket_key` (e.g. 'LEGEND_ANCIENT',
    'DIVINE_IMMORTAL', or pure 'IMMORTAL'). Single GraphQL request, cached 6 hours."""
    if bracket_key not in STRATZ_BRACKET_ENUMS:
        bracket_key = "DIVINE_IMMORTAL"
    path = CACHE_DIR / f"stratz_{bracket_key}.json"
    cached = _read_cache(path)
    fresh = cached and (time.time() - cached.get("fetched", 0) < TTL)
    if fresh and not force:
        return cached
    if os.environ.get("DRAFTER_NO_NET") == "1" or not config.settings().stratz_token:
        return cached or _fallback_local_stratz(bracket_key)

    brackets, ban_basic = STRATZ_BRACKET_ENUMS[bracket_key]
    b_arg = ", ".join(brackets)
    query = f"""{{
      heroStats {{
        p1: winWeek(take: 1, bracketIds: [{b_arg}], positionIds: [POSITION_1]) {{ heroId matchCount winCount }}
        p2: winWeek(take: 1, bracketIds: [{b_arg}], positionIds: [POSITION_2]) {{ heroId matchCount winCount }}
        p3: winWeek(take: 1, bracketIds: [{b_arg}], positionIds: [POSITION_3]) {{ heroId matchCount winCount }}
        p4: winWeek(take: 1, bracketIds: [{b_arg}], positionIds: [POSITION_4]) {{ heroId matchCount winCount }}
        p5: winWeek(take: 1, bracketIds: [{b_arg}], positionIds: [POSITION_5]) {{ heroId matchCount winCount }}
        ban: banDay(heroId: 1, bracketBasicIds: [{ban_basic}]) {{ heroId matchCount }}
      }}
    }}"""
    sz = stratz.Stratz(min_interval=0.45, timeout=30.0, max_wait=6.0)
    try:
        hs = sz.q(query, retries=2)["heroStats"]
    except Exception:
        return cached or _fallback_local_stratz(bracket_key)
    finally:
        sz.close()

    by_pos: dict[str, dict[str, list[int]]] = {}
    for p in range(1, 6):
        rows = hs.get(f"p{p}") or []
        by_pos[str(p)] = {str(r["heroId"]): [int(r["matchCount"]), int(r["winCount"])] for r in rows}
    bans = {str(r["heroId"]): int(r["matchCount"]) for r in (hs.get("ban") or [])}
    out = {"bracket": bracket_key, "fetched": int(time.time()), "by_pos": by_pos, "bans": bans}
    _write_cache(path, out)
    return out


def _fallback_local_stratz(bracket_key: str) -> dict | None:
    """Use already-downloaded data/stratz/<bracket>/positions.json + bans.json when offline or no token."""
    for candidate in (bracket_key, "DIVINE_IMMORTAL", "LEGEND_ANCIENT"):
        pos_file = stratz.DIR / candidate / "positions.json"
        if not pos_file.exists():
            continue
        try:
            pos_rows = json.loads(pos_file.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        by_pos: dict[str, dict[str, list[int]]] = {str(p): {} for p in range(1, 6)}
        for r in pos_rows:
            if r.get("position") in stratz.POSITIONS:
                p = str(stratz.POSITIONS.index(r["position"]) + 1)
                by_pos[p][str(r["heroId"])] = [int(r["matchCount"]), int(r["winCount"])]
        ban_file = stratz.DIR / candidate / "bans.json"
        bans: dict[str, int] = {}
        if ban_file.exists():
            try:
                for r in json.loads(ban_file.read_text(encoding="utf-8")):
                    bans[str(r["heroId"])] = int(r["matchCount"])
            except (OSError, ValueError):
                pass
        return {"bracket": candidate, "fetched": int(pos_file.stat().st_mtime), "by_pos": by_pos, "bans": bans, "stale": True}
    return None


def opendota_hero_stats(*, force: bool = False) -> dict | None:
    """Global hero stats from OpenDota /api/heroStats (pro picks/bans/wins + 7d pub trends), cached 6h."""
    path = CACHE_DIR / "opendota_herostats.json"
    cached = _read_cache(path)
    if cached and (time.time() - cached.get("fetched", 0) < TTL) and not force:
        return cached
    if os.environ.get("DRAFTER_NO_NET") == "1":
        return cached
    try:
        r = httpx.get(
            f"{config.OPENDOTA}/heroStats",
            timeout=20.0,
            headers={"User-Agent": config.USER_AGENT},
        )
        r.raise_for_status()
        rows = r.json()
    except Exception:
        return cached
    heroes: dict[str, dict] = {}
    for row in rows:
        hid = row.get("id")
        if hid is None:
            continue
        heroes[str(hid)] = {
            "pro_pick": int(row.get("pro_pick") or 0),
            "pro_win": int(row.get("pro_win") or 0),
            "pro_ban": int(row.get("pro_ban") or 0),
            "pub_pick": int(row.get("pub_pick") or 0),
            "pub_win": int(row.get("pub_win") or 0),
            "pub_pick_trend": list(row.get("pub_pick_trend") or []),
            "pub_win_trend": list(row.get("pub_win_trend") or []),
            "brackets": {
                str(b): [int(row.get(f"{b}_pick") or 0), int(row.get(f"{b}_win") or 0)]
                for b in range(1, 9)
            },
        }
    out = {"fetched": int(time.time()), "heroes": heroes}
    _write_cache(path, out)
    return out
