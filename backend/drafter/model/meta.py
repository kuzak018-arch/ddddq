"""Tier list and hero matchup tables."""

from __future__ import annotations

import datetime as dt
import json

import numpy as np
import polars as pl

from ..data import constants, meta_sources, stratz
from . import aggregates

PRIOR_GAMES = 300      # winrate shrinkage toward 50% for the tier score
STRATZ_POS_MIN_SHARE = 0.08
STRATZ_POS_MIN_GAMES = 40
TIERS = [("S", 0.10), ("A", 0.30), ("B", 0.70), ("C", 0.90), ("D", 1.0)]  # cumulative quantiles
POS_SHARE = 0.40       # hero belongs to a position in the tier list from this share of its games


def _ban_share(bracket: str) -> dict[int, float]:
    """Each hero's share of all bans in the bracket (Stratz banDay). Shares sum to 1, so it ranks
    heroes exactly like a ban rate would, but it is not "banned in x% of matches"."""
    p = stratz.DIR / bracket / "bans.json"
    if not p.exists():
        return {}
    rows = json.loads(p.read_text(encoding="utf-8"))
    total = sum(r["matchCount"] for r in rows) or 1
    return {r["heroId"]: r["matchCount"] / total for r in rows}


def ban_place(hero: int, bracket: str | None) -> dict | None:
    """The hero's share of bans and its place among all banned heroes (1 = banned most), or None
    when the bracket's bans are not downloaded."""
    bans = _ban_share(bracket) if bracket else {}
    if not bans:
        return None
    order = sorted(bans, key=lambda h: -bans[h])
    share = bans.get(hero, 0.0)
    return {"share": share, "place": order.index(hero) + 1 if hero in bans else None, "of": len(order)}


def _stratz_pos_wr(bracket: str) -> dict[tuple[int, int], tuple[int, int]]:
    p = stratz.DIR / bracket / "positions.json"
    if not p.exists():
        return {}
    out = {}
    for r in json.loads(p.read_text(encoding="utf-8")):
        if r["position"] in stratz.POSITIONS:
            out[(r["heroId"], stratz.POSITIONS.index(r["position"]) + 1)] = (r["matchCount"], r["winCount"])
    return out


def tierlist(tiers: list[int], pos: int | None, pos_mat: np.ndarray, bracket: str | None,
             days: int = 14, trend_days: int = 7) -> dict:
    """Heroes for rank tiers (1=Herald..8=Immortal) and optionally a position, with tier letters.
    Winrate/pick rate from our matches (last `days` days); trend = daily winrate for `trend_days`;
    position winrate and ban share from Stratz for the bracket, when downloaded."""
    daily = aggregates.load()
    df = daily.filter(pl.col("tier").is_in(tiers))
    if df.is_empty() and 8 in tiers:
        # a match's average rank almost never reaches Immortal: those matches are in the Divine tier
        df = daily.filter(pl.col("tier").is_in([min(t, 7) for t in tiers]))
    if df.is_empty():
        return {"tiers": tiers, "pos": pos, "days": days, "until": None, "matches": 0, "bracket": bracket, "heroes": []}
    last = df["day"].max()
    period = df.filter(pl.col("day") > last - dt.timedelta(days=days))
    matches_total = period["games"].sum() / 10
    per_hero = period.group_by("hero").agg(pl.col("games").sum(), pl.col("wins").sum())
    trend = (df.filter(pl.col("day") > last - dt.timedelta(days=trend_days))
             .group_by("hero", "day").agg(pl.col("games").sum(), pl.col("wins").sum()).sort("day"))
    trend_by = {}
    for (h,), g in trend.group_by("hero"):
        trend_by[h] = [{"day": str(d), "wr": w / n if n else None, "games": n}
                       for d, n, w in zip(g["day"], g["games"], g["wins"])]
    bans = _ban_share(bracket) if bracket else {}
    pos_wr = _stratz_pos_wr(bracket) if bracket else {}
    heroes = constants.hero_by_id()
    rows = []
    for h, games, wins in per_hero.iter_rows():
        if h not in heroes:
            continue
        share = float(pos_mat[h, pos - 1]) if pos else 1.0
        if pos and share < POS_SHARE:
            continue
        t = trend_by.get(h, [])
        half = len(t) // 2
        def wr_of(xs):
            n = sum(x["games"] for x in xs)
            return sum(x["wr"] * x["games"] for x in xs) / n if n else None
        recent, before = wr_of(t[half:]), wr_of(t[:half])
        pw = pos_wr.get((h, pos)) if pos else None
        rows.append({
            "hero": h, "games": int(games), "wr": wins / games, "pick_rate": games / matches_total,
            "score": (wins + PRIOR_GAMES / 2) / (games + PRIOR_GAMES),
            "ban_share": bans.get(h), "pos_share": share,
            "pos_wr": pw[1] / pw[0] if pw and pw[0] else None, "pos_games": pw[0] if pw else None,
            "trend": t, "trend_delta": (recent - before) if recent is not None and before is not None else None,
        })
    rows.sort(key=lambda r: -r["score"])
    for i, r in enumerate(rows):
        q = (i + 0.5) / len(rows)
        r["tier"] = next(letter for letter, cut in TIERS if q <= cut)
    return {"tiers": tiers, "pos": pos, "days": days, "until": str(last), "matches": int(matches_total),
            "bracket": bracket, "heroes": rows}


def matchups(hero: int, S: np.ndarray, C: np.ndarray, pair_games: tuple[np.ndarray, np.ndarray],
             cal_a: float, min_games: int = 500, top: int = 8) -> dict:
    """Best/worst opponents and allies for a hero, in percentage points near 50%."""
    heroes = constants.hero_by_id()
    g_syn, g_cnt = pair_games
    pp = lambda z: float((1 / (1 + np.exp(-cal_a * z)) - 0.5) * 100)

    def table(M, G):
        rows = [{"hero": int(o), "delta": pp(M[hero, o]), "games": int(G[hero, o])}
                for o in heroes if o != hero and G[hero, o] >= min_games]
        rows.sort(key=lambda r: -r["delta"])
        return rows[:top], rows[::-1][:top]

    good_vs, bad_vs = table(C, g_cnt)
    good_with, bad_with = table(S, g_syn)
    return {"counters": good_vs, "countered_by": bad_vs, "synergy": good_with, "anti_synergy": bad_with}


def _assign_tiers(rows: list[dict]) -> None:
    rows.sort(key=lambda r: -r["score"])
    n = len(rows) or 1
    for i, r in enumerate(rows):
        q = (i + 0.5) / n
        r["tier"] = next(letter for letter, cut in TIERS if q <= cut)


def _quick_matchups(pred, hero_ids: list[int], top: int = 3) -> dict[int, tuple[list[dict], list[dict]]]:
    """Top 3 counters and top 3 countered-by for each hero from the model's C matrix (for Meta hover cards)."""
    if pred is None:
        return {}
    heroes = constants.hero_by_id()
    C, g_cnt, cal_a = pred.C, pred.pair_games[1], pred.cal_a
    pp = lambda z: round(float((1 / (1 + np.exp(-cal_a * z)) - 0.5) * 100), 1)
    out: dict[int, tuple[list[dict], list[dict]]] = {}
    for h in hero_ids:
        pairs = [(pp(C[h, o]), int(o)) for o in heroes if o != h and g_cnt[h, o] >= 300]
        if not pairs:
            continue
        pairs.sort(reverse=True)
        out[h] = (
            [{"hero": o, "delta": d} for d, o in pairs[:top]],
            [{"hero": o, "delta": d} for d, o in pairs[-top:][::-1]],
        )
    return out


def _enrich_rows(rows: list[dict], pos_mat: np.ndarray, *, pred=None,
                 stratz_data: dict | None = None, od_stats: dict | None = None) -> None:
    """Attach hover-card details to each TierRow: 5-position breakdown, pro picks/bans, top counters."""
    mu = _quick_matchups(pred, [r["hero"] for r in rows])
    od_heroes = (od_stats or {}).get("heroes") or {}
    by_pos = (stratz_data or {}).get("by_pos") or {}
    for r in rows:
        h = r["hero"]
        hs = str(h)
        # Position breakdown (1..5): exact Stratz games & WR when available, else model pos_mat
        if by_pos:
            per_p = [(p, by_pos.get(str(p), {}).get(hs)) for p in range(1, 6)]
            tot_p = sum(v[0] for _, v in per_p if v) or 1
            r["positions"] = [
                {
                    "pos": p,
                    "share": round((v[0] / tot_p) if v else 0.0, 3),
                    "games": v[0] if v else 0,
                    "wr": round(v[1] / v[0], 4) if v and v[0] else None,
                }
                for p, v in per_p
            ]
        else:
            r["positions"] = [
                {"pos": p, "share": round(float(pos_mat[h, p - 1]), 3), "games": None, "wr": None}
                for p in range(1, 6)
            ]
        # Pro tournament overlay
        oh = od_heroes.get(hs)
        if oh and (oh["pro_pick"] or oh["pro_ban"]):
            r["pro"] = {
                "picks": oh["pro_pick"],
                "bans": oh["pro_ban"],
                "wr": round(oh["pro_win"] / oh["pro_pick"], 4) if oh["pro_pick"] else None,
            }
        else:
            r["pro"] = None
        if h in mu:
            r["good_vs"], r["bad_vs"] = mu[h]
        else:
            r["good_vs"], r["bad_vs"] = [], []


def _od_trend_for(od_hero: dict | None) -> tuple[list[dict], float | None]:
    if not od_hero:
        return [], None
    picks = od_hero.get("pub_pick_trend") or []
    wins = od_hero.get("pub_win_trend") or []
    n = min(len(picks), len(wins))
    if n < 2:
        return [], None
    pts = [{"day": f"D-{n - i}", "wr": (wins[i] / picks[i]) if picks[i] else None, "games": picks[i]} for i in range(n)]
    half = n // 2
    p1, w1 = sum(picks[:half]), sum(wins[:half])
    p2, w2 = sum(picks[half:n]), sum(wins[half:n])
    delta = (w2 / p2 - w1 / p1) if (p1 and p2) else None
    return pts, delta


def tierlist_for_source(source: str, tiers: list[int], pos: int | None, pos_mat: np.ndarray,
                        bracket: str | None, days: int = 14, *, pred=None, force: bool = False) -> dict:
    """Multi-source meta tierlist:
    - 'opendota': local ranked matches DB (supports rank tier filter + 7/14/30d window + daily sparklines)
    - 'stratz': exact per-position weekly stats from Stratz for the chosen rank bracket
    - 'immortal': pure Immortal per-position stats from Stratz (ProTracker-grade high-MMR meta)
    - 'pro': pro tournament meta from OpenDota /heroStats (picks, bans, contest rate, WR)
    Every row is enriched with hover details: 5-role breakdown, pro stats, top 3 counters/countered-by.
    """
    heroes = constants.hero_by_id()
    od_stats = meta_sources.opendota_hero_stats(force=force and source == "pro")

    if source == "opendota":
        base = tierlist(tiers, pos, pos_mat, bracket, days)
        st = meta_sources.stratz_meta(bracket or "LEGEND_ANCIENT") if bracket else None
        _enrich_rows(base["heroes"], pos_mat, pred=pred, stratz_data=st, od_stats=od_stats)
        base.update(source="opendota", source_label="База матчей OpenDota", note=None, fetched=None)
        return base

    if source in ("stratz", "immortal"):
        target_bracket = "IMMORTAL" if source == "immortal" else (bracket or "DIVINE_IMMORTAL")
        st = meta_sources.stratz_meta(target_bracket, force=force)
        if not st:
            return {
                "source": source, "source_label": "Immortal (Stratz)" if source == "immortal" else "Stratz",
                "tiers": [8] if source == "immortal" else tiers, "pos": pos, "days": 7, "until": None,
                "matches": 0, "bracket": target_bracket, "heroes": [], "fetched": None,
                "note": "Нужен STRATZ_TOKEN в настройках (или сеть недоступна).",
            }
        by_pos = st.get("by_pos") or {}
        bans_raw = st.get("bans") or {}
        total_bans = sum(bans_raw.values()) or 1
        # Compute match total for pick_rate
        if pos:
            pos_dict = by_pos.get(str(pos)) or {}
            # 2 players play this position per match (one Radiant, one Dire)
            matches_total = max(1, sum(v[0] for v in pos_dict.values()) // 2)
        else:
            all_games = sum(v[0] for pd in by_pos.values() for v in pd.values())
            matches_total = max(1, all_games // 10)

        od_heroes = (od_stats or {}).get("heroes") or {}
        rows = []
        prior = 150 if source == "immortal" else PRIOR_GAMES
        for h in heroes:
            hs = str(h)
            per_p = {p: by_pos.get(str(p), {}).get(hs) for p in range(1, 6)}
            hero_tot = sum(v[0] for v in per_p.values() if v)
            hero_wins = sum(v[1] for v in per_p.values() if v)
            if not hero_tot:
                continue
            if pos:
                pv = per_p.get(pos)
                if not pv or pv[0] < STRATZ_POS_MIN_GAMES:
                    continue
                games, wins = pv[0], pv[1]
                share = games / hero_tot
                if share < STRATZ_POS_MIN_SHARE:
                    continue
                pos_wr, pos_games = wins / games, games
            else:
                games, wins = hero_tot, hero_wins
                share = 1.0
                pos_wr, pos_games = None, None
            trend_pts, trend_delta = _od_trend_for(od_heroes.get(hs))
            pick_rate = min(1.0, games / matches_total)
            wr = wins / games
            # Score blends shrunk winrate with modest popularity bonus (so 55% WR 10k-game meta picks beat 55% 60-game niche)
            shrunk = (wins + prior / 2) / (games + prior)
            score = shrunk + 0.015 * min(pick_rate, 0.30)
            rows.append({
                "hero": h, "games": games, "wr": wr, "pick_rate": pick_rate, "score": score,
                "ban_share": (bans_raw.get(hs, 0) / total_bans) if bans_raw else None,
                "pos_share": round(share, 3), "pos_wr": pos_wr, "pos_games": pos_games,
                "trend": trend_pts, "trend_delta": trend_delta,
            })
        _assign_tiers(rows)
        _enrich_rows(rows, pos_mat, pred=pred, stratz_data=st, od_stats=od_stats)
        until = dt.datetime.fromtimestamp(st["fetched"]).strftime("%Y-%m-%d") if st.get("fetched") else None
        note = "Нет токена Stratz — показан локальный кэш." if st.get("stale") else None
        label = "Immortal · Топ MMR (Stratz)" if source == "immortal" else f"Stratz ({st.get('bracket', target_bracket)})"
        return {
            "source": source, "source_label": label,
            "tiers": [8] if source == "immortal" else tiers, "pos": pos, "days": 7, "until": until,
            "matches": int(matches_total), "bracket": st.get("bracket", target_bracket),
            "heroes": rows, "fetched": st.get("fetched"), "note": note,
        }

    # source == "pro": OpenDota pro tournament stats
    if not od_stats:
        return {
            "source": "pro", "source_label": "Про-сцена (OpenDota)", "tiers": [8], "pos": pos, "days": 30,
            "until": None, "matches": 0, "bracket": None, "heroes": [], "fetched": None,
            "note": "Не удалось загрузить статистику про-сцены с OpenDota.",
        }
    od_heroes = od_stats.get("heroes") or {}
    total_pro_picks = sum(v["pro_pick"] for v in od_heroes.values())
    total_pro_bans = sum(v["pro_ban"] for v in od_heroes.values()) or 1
    pro_matches = max(1, total_pro_picks // 10)
    st_imm = meta_sources.stratz_meta("IMMORTAL")
    rows = []
    for h in heroes:
        oh = od_heroes.get(str(h))
        if not oh:
            continue
        picks, wins, bans = oh["pro_pick"], oh["pro_win"], oh["pro_ban"]
        if picks + bans < 5:
            continue
        share = float(pos_mat[h, pos - 1]) if pos else 1.0
        if pos and share < 0.20:
            continue
        wr = (wins / picks) if picks else 0.5
        pick_rate = min(1.0, picks / pro_matches)
        contest = min(1.0, (picks + bans) / pro_matches)
        trend_pts, trend_delta = _od_trend_for(oh)
        # Pro tier score emphasizes contest rate (picks + bans) alongside winrate
        shrunk_wr = (wins + 20) / (picks + 40)
        score = 0.65 * shrunk_wr + 0.35 * min(contest, 1.0)
        rows.append({
            "hero": h, "games": picks, "wr": wr, "pick_rate": pick_rate, "score": score,
            "ban_share": bans / total_pro_bans, "contest_rate": contest,
            "pos_share": round(share, 3), "pos_wr": None, "pos_games": None,
            "trend": trend_pts, "trend_delta": trend_delta,
        })
    _assign_tiers(rows)
    _enrich_rows(rows, pos_mat, pred=pred, stratz_data=st_imm, od_stats=od_stats)
    until = dt.datetime.fromtimestamp(od_stats["fetched"]).strftime("%Y-%m-%d") if od_stats.get("fetched") else None
    return {
        "source": "pro", "source_label": "Про-сцена (OpenDota)", "tiers": [8], "pos": pos, "days": 30,
        "until": until, "matches": int(pro_matches), "bracket": None, "heroes": rows,
        "fetched": od_stats.get("fetched"), "note": None,
    }
