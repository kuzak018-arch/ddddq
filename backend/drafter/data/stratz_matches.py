"""Per-match purchase and skill timelines from Stratz, cached per hero.

Candidates are our own OpenDota ranked matches with the hero, average rank Legend+ and at least
3 days old (Stratz parses most matches within days: ~8/12 at 4-5 days, ~11/12 at 2-3 weeks).
Each match is one request (`matches(ids)` is admin-only on Stratz); `stats.itemPurchases` and
`abilities` are cheap, unlike `playbackData` which Stratz rebuilds from the replay.

Every fetched match is appended to data/stratz/match_players/<hero>.jsonl, unparsed ones too, so
nothing is requested twice. Specialists come from Stratz's hero leaderboard: players with at least
SPECIALIST_MIN_GAMES games on the hero this season; their recent matches on it go to the same cache.
"""

from __future__ import annotations

import json
import threading
import time
from collections.abc import Callable
from functools import cache
from pathlib import Path

import polars as pl

from .. import config
from . import matches, stratz
from .constants import _load as load_const

CACHE = config.DATA / "stratz" / "match_players"
SPECIALISTS = config.DATA / "stratz" / "specialists"
TOP_LEADERBOARD = config.DATA / "stratz" / "top_leaderboard"
MIN_RANK_TIER = 50                 # Legend and above (average rank of the match)
HIGH_MMR_RANK = 70                 # Divine+ / Immortal high-MMR builds
MIN_AGE_DAYS = 3                   # younger matches are rarely parsed yet
SPECIALIST_MIN_GAMES = 30          # wins + losses on the hero this season (Stratz leaderboard)
SPECIALIST_MATCHES_EACH = 25
FOREGROUND_FLOOR = 40              # keep this many requests per hour for anything else
BACKGROUND_FLOOR = 400             # background prefetch stops earlier: on-demand loading has priority
MATCH_BATCH_SIZE = 10              # aliased matches per GraphQL request (well under Stratz complexity cap)
PLAYER_BATCH_SIZE = 3              # aliased leaderboard players x 10 matches per request
PLAYER_MATCHES_TAKE = 10
LEADERBOARD_TTL = 24 * 3600        # refresh Divine/Immortal leaderboard once per day
RECENT_FALLBACK_DAYS = 14          # if patch is brand new, also accept matches from the last 14 days

_locks: dict[int, threading.Lock] = {}
_locks_guard = threading.Lock()


_claimed: dict[object, set[int]] = {}   # per cache: match ids a load has taken, so two loads never fetch one twice


def _lock(hero_id: int) -> threading.Lock:
    with _locks_guard:
        return _locks.setdefault(hero_id, threading.Lock())


def _claim(cache_key, match_id: int) -> bool:
    with _locks_guard:
        taken = _claimed.setdefault(cache_key, set())
        if match_id in taken:
            return False
        taken.add(match_id)
        return True


def _unclaim(cache_key, match_id: int) -> None:
    """A fetch that failed: a later load may try that match again."""
    with _locks_guard:
        _claimed.get(cache_key, set()).discard(match_id)


def dedupe(records: list[dict]) -> list[dict]:
    """One record per match (the last one): two loads at once used to append the same match twice."""
    return list({r["m"]: r for r in records}.values())


def _path(hero_id: int) -> Path:
    return CACHE / f"{hero_id}.jsonl"


def load(hero_id: int) -> list[dict]:
    p = _path(hero_id)
    if not p.exists():
        return []
    out = []
    for line in p.read_text(encoding="utf-8").splitlines():
        if line.strip():
            try:
                out.append(json.loads(line))
            except ValueError:
                continue  # a half-written last line after a crash
    return dedupe(out)


def _append(hero_id: int, rec: dict) -> None:
    CACHE.mkdir(parents=True, exist_ok=True)
    with _lock(hero_id), _path(hero_id).open("a", encoding="utf-8") as f:
        f.write(json.dumps(rec, separators=(",", ":")) + "\n")


def candidates(hero_id: int, exclude: set[int]) -> list[int]:
    """Our ranked matches with the hero, Legend+, old enough to be parsed; newest first."""
    files = sorted(matches.PAGES.glob("*.parquet"))
    if not files:
        return []
    cutoff = int(time.time()) - MIN_AGE_DAYS * 86400
    cols = [f"r{i}" for i in range(5)] + [f"d{i}" for i in range(5)]
    df = (pl.scan_parquet(files)
          .filter((pl.col("avg_rank_tier") >= MIN_RANK_TIER) & (pl.col("start_time") <= cutoff)
                  & (pl.col("duration") >= matches.MIN_DURATION)
                  & pl.any_horizontal([pl.col(c) == hero_id for c in cols]))
          .select("match_id").unique().sort("match_id", descending=True).collect())
    return [m for m in df["match_id"].to_list() if m not in exclude]


_MATCH_FIELDS = """id startDateTime durationSeconds rank players { heroId steamAccountId isVictory position neutral0Id
  stats { itemPurchases { time itemId } } abilities { abilityId time level } }"""
_Q = "{ match(id: %d) { " + _MATCH_FIELDS + " } }"


@cache
def _id_maps() -> tuple[dict[int, str], dict[int, str]]:
    item_ids = {int(k): v for k, v in load_const("item_ids").items() if k.isdigit()}
    ability_ids = {int(i): v for k, v in load_const("ability_ids").items() for i in k.split(",") if i.isdigit()}
    return item_ids, ability_ids


def _record_from_match(m: dict | None, match_id: int, hero_id: int) -> dict:
    item_ids, ability_ids = _id_maps()
    m = m or {}
    p = next((p for p in m.get("players") or [] if p.get("heroId") == hero_id), None)
    purchases = ((p or {}).get("stats") or {}).get("itemPurchases")
    if not p or not purchases:
        return {"m": match_id, "unparsed": True}
    pos = p.get("position")
    rec = {
        "m": match_id, "t": m.get("startDateTime"), "dur": m.get("durationSeconds"), "rank": m.get("rank"),
        "acc": p.get("steamAccountId"), "w": bool(p.get("isVictory")),
        "pos": int(pos[-1]) if pos and str(pos).startswith("POSITION_") else None,
        "items": [[x["time"], item_ids.get(x["itemId"], str(x["itemId"]))] for x in purchases],
        "skills": [ability_ids.get(a["abilityId"], str(a["abilityId"])) for a in sorted(p.get("abilities") or [], key=lambda a: a.get("time") or 0)],
        "neutral": item_ids.get(p.get("neutral0Id") or 0),
    }
    if p.get("variant") is not None:
        rec["variant"] = p["variant"]
    return rec


def fetch_match(sz: stratz.Stratz, match_id: int, hero_id: int) -> dict:
    """One cache record for the hero's player in this match."""
    m = sz.q(_Q % match_id)["match"] or {}
    return _record_from_match(m, match_id, hero_id)


def fetch_matches_batch(sz: stratz.Stratz, match_ids: list[int], hero_id: int) -> list[dict]:
    """Fetch up to MATCH_BATCH_SIZE matches in a single aliased GraphQL request."""
    if not match_ids:
        return []
    parts = [f"m{i}: match(id: {mid}) {{ {_MATCH_FIELDS} }}" for i, mid in enumerate(match_ids)]
    data, _ = sz.q_all("{ " + " ".join(parts) + " }", retries=2)
    return [_record_from_match(data.get(f"m{i}"), mid, hero_id) for i, mid in enumerate(match_ids)]


def _append_many(hero_id: int, recs: list[dict]) -> None:
    if not recs:
        return
    CACHE.mkdir(parents=True, exist_ok=True)
    with _lock(hero_id), _path(hero_id).open("a", encoding="utf-8") as f:
        for rec in recs:
            f.write(json.dumps(rec, separators=(",", ":")) + "\n")


def _top_lb_path(hero_id: int) -> Path:
    return TOP_LEADERBOARD / f"{hero_id}.json"


def top_leaderboard(hero_id: int, sz: stratz.Stratz | None = None) -> list[dict]:
    """Top Divine/Immortal players on the hero with their position and season games (cached 24h)."""
    p = _top_lb_path(hero_id)
    try:
        cached = json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
    except ValueError:
        cached = None
    if cached and time.time() - cached.get("fetched", 0) < LEADERBOARD_TTL:
        return cached.get("players") or []
    own = sz is None
    client = sz or stratz.Stratz(min_interval=0.45, timeout=30.0, max_wait=6.0)
    try:
        lb = client.q(
            """{ leaderboard { hero(request: {heroIds: [%d], bracketIds: [DIVINE, IMMORTAL], take: 100})
               { steamAccountId position wins losses } } }""" % hero_id,
            retries=2,
        )["leaderboard"]["hero"] or []
    finally:
        if own:
            client.close()
    players = []
    for row in lb:
        pos = row.get("position")
        wins, losses = row.get("wins") or 0, row.get("losses") or 0
        players.append({
            "acc": row["steamAccountId"],
            "pos": int(pos[-1]) if pos and str(pos).startswith("POSITION_") else None,
            "games": wins + losses,
            "wins": wins,
        })
    players.sort(key=lambda r: -r["games"])
    TOP_LEADERBOARD.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps({"fetched": time.time(), "players": players}), encoding="utf-8")
    tmp.replace(p)
    return players


def fetch_player_matches_batch(sz: stratz.Stratz, accounts: list[int], hero_id: int,
                               take: int = PLAYER_MATCHES_TAKE) -> list[dict]:
    """Fetch recent matches of up to PLAYER_BATCH_SIZE players on `hero_id` in 1 aliased GraphQL call."""
    if not accounts:
        return []
    parts = [
        f"p{i}: player(steamAccountId: {acc}) {{ matches(request: {{heroIds: [{hero_id}], take: {take}}}) {{ {_MATCH_FIELDS} }} }}"
        for i, acc in enumerate(accounts)
    ]
    data, _ = sz.q_all("{ " + " ".join(parts) + " }", retries=2)
    out: list[dict] = []
    for i in range(len(accounts)):
        ms = ((data.get(f"p{i}") or {}).get("matches")) or []
        for m in ms:
            mid = m.get("id")
            if mid:
                out.append(_record_from_match(m, int(mid), hero_id))
    return out


def fetch_guide_match_ids(sz: stratz.Stratz, hero_id: int, pos: int) -> list[int]:
    """Top winning Immortal/Divine guide match ids from Stratz heroStats.guide for (hero, pos)."""
    pos_enum = stratz.POSITIONS[pos - 1]
    data, _ = sz.q_all(
        f"{{ heroStats {{ guide(heroId: {hero_id}, positionId: {pos_enum}, take: 10) {{ guides {{ matchId }} }} }} }}",
        retries=2,
    )
    glist = (data.get("heroStats") or {}).get("guide") or []
    if not glist:
        return []
    return list(dict.fromkeys(int(g["matchId"]) for g in (glist[0].get("guides") or []) if g.get("matchId")))


def high_mmr_accounts(hero_id: int, pos: int, specialists: bool = False) -> set[int] | None:
    """Accounts of Divine/Immortal specialists (>= SPECIALIST_MIN_GAMES) from cached leaderboard, if available."""
    if not specialists:
        return None
    p = _top_lb_path(hero_id)
    try:
        cached = json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
    except ValueError:
        cached = None
    if cached:
        accs = {r["acc"] for r in cached.get("players") or []
                if r.get("games", 0) >= SPECIALIST_MIN_GAMES and r.get("pos") in (pos, None)}
        if accs:
            return accs
    # fall back to legacy specialists file if present
    sp = _spec_path(hero_id)
    if sp.exists():
        try:
            return specialist_accounts(hero_id, pos)
        except RuntimeError:
            return set()
    return set()


def _recent_cutoff() -> int:
    from . import constants
    try:
        patch_ts = int(constants.current_patch()["ts"])
    except Exception:
        patch_ts = 0
    return min(patch_ts, int(time.time()) - RECENT_FALLBACK_DAYS * 86400) if patch_ts else int(time.time()) - 30 * 86400


def collect_high_mmr(hero_id: int, pos: int, target: int = 80, *, specialists: bool = False,
                     background: bool = False, stop: threading.Event | None = None,
                     progress: Callable[[int, int, int], None] | None = None) -> int:
    """Fast high-MMR (Divine+/Immortal) build match collector:
    1. Divine/Immortal hero leaderboard players matching `pos`, fetched 3 players x 10 matches per 1 request.
    2. Stratz heroStats.guide(hero, pos) + 1 batched match query if more matches are needed.
    3. Batched (10 per request) local OpenDota candidates as a last resort for rare off-role positions.
    Typically gathers 60-80 parsed high-MMR matches in 4-6 requests (~5 seconds)."""
    floor = BACKGROUND_FLOOR if background else FOREGROUND_FLOOR
    have = load(hero_id)
    seen = {r["m"] for r in have}
    cutoff = _recent_cutoff()
    spec_accs: set[int] | None = None

    def is_usable(r: dict, accs: set[int] | None) -> bool:
        if r.get("unparsed") or r.get("pos") != pos:
            return False
        if (r.get("rank") or 0) < HIGH_MMR_RANK:
            return False
        if r.get("t") and r["t"] < cutoff:
            return False
        return accs is None or r.get("acc") in accs

    sz = stratz.Stratz(min_interval=0.45, timeout=30.0, max_wait=6.0)
    requests = 0
    try:
        # Phase 1: Divine/Immortal leaderboard players
        players = []
        if _budget_ok(floor) and not (stop and stop.is_set()):
            try:
                players = top_leaderboard(hero_id, sz=sz)
                requests += 1
            except RuntimeError:
                players = []

        if specialists:
            spec_players = [r for r in players if r["games"] >= SPECIALIST_MIN_GAMES]
            spec_accs = {r["acc"] for r in spec_players if r["pos"] in (pos, None)}
            ordered = [r for r in spec_players if r["pos"] == pos] + [r for r in spec_players if r["pos"] is None]
        else:
            # Prefer players whose leaderboard position matches `pos`; also allow any/unknown if scarce
            same_pos = [r for r in players if r["pos"] == pos]
            other_pos = [r for r in players if r["pos"] != pos]
            ordered = same_pos + (other_pos[:12] if len(same_pos) < 8 else [])

        count = sum(1 for r in have if is_usable(r, spec_accs))
        if progress:
            progress(count, target, requests)
        if count >= target:
            return count

        # Fetch 3 players x 10 matches per GraphQL request (up to 12 batch requests max)
        max_player_batches = 12
        for bi in range(0, min(len(ordered), max_player_batches * PLAYER_BATCH_SIZE), PLAYER_BATCH_SIZE):
            if count >= target or (stop and stop.is_set()) or not _budget_ok(floor):
                break
            batch_accs = [r["acc"] for r in ordered[bi:bi + PLAYER_BATCH_SIZE]]
            try:
                recs = fetch_player_matches_batch(sz, batch_accs, hero_id, take=PLAYER_MATCHES_TAKE)
                requests += 1
            except RuntimeError:
                requests += 1
                continue
            fresh = []
            for rec in recs:
                mid = rec["m"]
                if mid in seen or not _claim(hero_id, mid):
                    continue
                seen.add(mid)
                if rec.get("unparsed"):
                    continue  # don't pollute cache with unparsed player matches from recent games
                fresh.append(rec)
                if is_usable(rec, spec_accs):
                    count += 1
            _append_many(hero_id, fresh)
            if progress:
                progress(count, target, requests)

        # Phase 2: Stratz heroStats.guide supplement (guaranteed parsed Immortal matches on this exact pos)
        if not specialists and count < target and _budget_ok(floor) and not (stop and stop.is_set()):
            try:
                gids = [m for m in fetch_guide_match_ids(sz, hero_id, pos) if m not in seen and _claim(hero_id, m)]
                requests += 1
                if gids:
                    recs = fetch_matches_batch(sz, gids[:MATCH_BATCH_SIZE], hero_id)
                    requests += 1
                    fresh = []
                    for rec in recs:
                        seen.add(rec["m"])
                        fresh.append(rec)
                        if is_usable(rec, None):
                            count += 1
                    _append_many(hero_id, fresh)
                    if progress:
                        progress(count, target, requests)
            except RuntimeError:
                pass

        # Phase 3: Batched local OpenDota candidates (10 matches per 1 request, capped to 4 batches)
        if not specialists and count < target and _budget_ok(floor) and not (stop and stop.is_set()):
            cand_ids = [m for m in candidates(hero_id, seen) if _claim(hero_id, m)][:MATCH_BATCH_SIZE * 4]
            for bi in range(0, len(cand_ids), MATCH_BATCH_SIZE):
                if count >= target or (stop and stop.is_set()) or not _budget_ok(floor):
                    break
                chunk = cand_ids[bi:bi + MATCH_BATCH_SIZE]
                try:
                    recs = fetch_matches_batch(sz, chunk, hero_id)
                    requests += 1
                except RuntimeError:
                    for mid in chunk:
                        _unclaim(hero_id, mid)
                    requests += 1
                    continue
                fresh = []
                for rec in recs:
                    seen.add(rec["m"])
                    fresh.append(rec)
                    if not rec.get("unparsed") and rec.get("pos") == pos:
                        count += 1
                _append_many(hero_id, fresh)
                if progress:
                    progress(count, target, requests)
    finally:
        sz.close()
    return count


def _budget_ok(floor: int) -> bool:
    left = stratz.limits.get("hour")
    return left is None or left > floor and stratz.limits.get("day", 10**6) > floor


def collect(hero_id: int, pos: int, target: int, *, specialists: bool = False, background: bool = False,
            stop: threading.Event | None = None, progress: Callable[[int, int, int], None] | None = None,
            max_requests: int | None = None) -> int:
    """Fetch matches until `target` usable games of the hero on `pos` are cached (or candidates,
    the request cap or the token's budget run out). Returns how many usable games there are."""
    floor = BACKGROUND_FLOOR if background else FOREGROUND_FLOOR
    have = load(hero_id)
    seen = {r["m"] for r in have}
    accounts = specialist_accounts(hero_id, pos) if specialists else None
    usable = lambda r: not r.get("unparsed") and r.get("pos") == pos and (accounts is None or r.get("acc") in accounts)
    count = sum(1 for r in have if usable(r))
    if count >= target:
        return count
    if specialists:
        ids = [m for m in specialist_match_ids(hero_id, pos) if m not in seen]
    else:
        ids = candidates(hero_id, seen)
    max_requests = max_requests or target * 4
    sz = stratz.Stratz(min_interval=0.45)
    try:
        for n, mid in enumerate(ids[:max_requests], 1):
            if (stop and stop.is_set()) or not _budget_ok(floor):
                break
            if not _claim(hero_id, mid):
                continue  # another load of this hero (another position or mode) has it
            try:
                rec = fetch_match(sz, mid, hero_id)
            except RuntimeError:
                _unclaim(hero_id, mid)
                continue  # one broken match must not stop the whole load
            _append(hero_id, rec)
            if usable(rec):
                count += 1
            if progress:
                progress(count, target, n)
            if count >= target:
                break
    finally:
        sz.close()
    return count


# ---------- specialists ----------------------------------------------------------------------

def _spec_path(hero_id: int) -> Path:
    return SPECIALISTS / f"{hero_id}.json"


def specialist_accounts(hero_id: int, pos: int) -> set[int]:
    data = _specialists(hero_id)
    return {p["acc"] for p in data["players"] if p["pos"] in (pos, None)}


def specialist_match_ids(hero_id: int, pos: int) -> list[int]:
    data = _specialists(hero_id)
    return [m for p in data["players"] if p["pos"] in (pos, None) for m in p["matches"]]


def _specialists(hero_id: int) -> dict:
    """Leaderboard players with >= SPECIALIST_MIN_GAMES games on the hero and their recent match ids
    (cached for a week)."""
    p = _spec_path(hero_id)
    try:
        data = json.loads(p.read_text(encoding="utf-8")) if p.exists() else None
    except ValueError:
        data = None  # broken file: fetched again
    if data and time.time() - data["fetched"] < 7 * 86400:
        return data
    sz = stratz.Stratz(min_interval=0.45)
    try:
        lb = sz.q("""{ leaderboard { hero(request: {heroIds: [%d], bracketIds: [LEGEND, ANCIENT, DIVINE, IMMORTAL], take: 100})
                   { steamAccountId position wins losses } } }""" % hero_id)["leaderboard"]["hero"] or []
        players = []
        for row in lb:
            if (row.get("wins") or 0) + (row.get("losses") or 0) < SPECIALIST_MIN_GAMES:
                continue
            acc = row["steamAccountId"]
            try:
                ms = sz.q("""{ player(steamAccountId: %d) { matches(request: {heroIds: [%d], take: %d}) { id } } }"""
                          % (acc, hero_id, SPECIALIST_MATCHES_EACH))["player"]["matches"] or []
            except RuntimeError:
                continue  # private profile
            pos = row.get("position")
            players.append({"acc": acc, "pos": int(pos[-1]) if pos and pos.startswith("POSITION_") else None,
                            "games": row["wins"] + row["losses"], "matches": [m["id"] for m in ms]})
    finally:
        sz.close()
    data = {"fetched": time.time(), "players": players}
    SPECIALISTS.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".tmp")
    tmp.write_text(json.dumps(data), encoding="utf-8")
    tmp.replace(p)
    return data
