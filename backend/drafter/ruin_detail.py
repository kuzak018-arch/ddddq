"""The second half of «Кто заруинил»: what happened in the match, minute by minute. Everything here
needs OpenDota's parsed replay (a match without one gets only the ratings of ruin.py):

  - lanes: each lane's players at 10 minutes — last hits, denies, net worth and experience — and
    which side came out ahead;
  - fights: OpenDota's teamfights with the deaths of each side, the gold that changed hands, and
    the players of the side that lost it who were not there (no damage, no death, no kill);
  - items: every player's big items (cost >= MAJOR_COST) with the minute bought, against the median
    minute of top players on the hero this patch (the «Игры топов» cache, when it holds the hero);
  - mistakes: per player, the moments with a minute that cost the most — deaths before 10 minutes,
    big items far later than the top players, a lost lane by last hits, fights missed, a fight lost
    with a death in it — sorted by time;
  - map: where heroes died (from the fights) and where wards were placed.

OpenDota's coordinates are its map cells (about 64..192 each way, y up); they are passed on as
they are and the page scales them.
"""

from __future__ import annotations

import statistics

from . import defense
from .data import constants

MAJOR_COST = 1800
BOOTS_KEYS = {"boots", "power_treads", "phase_boots", "arcane_boots", "tranquil_boots", "travel_boots",
              "travel_boots_2", "guardian_greaves", "boots_of_bearing", "berserkers_sabatons", "force_boots"}
LATE_BOOTS_MIN = 8.0       # boots bought after 8:00 on a core is a laning mistake
LATE_ITEM_MIN = 5          # minutes later than the top players' median that counts as a mistake
EARLY = 600                # «early» deaths: before 10:00
ABSENT_SHARE = 0.5         # missing at least this share of the fights the team lost
LOST_FIGHT_GOLD = 1500     # a fight is lost when the team's gold changed by at least this against it


def _items_const() -> dict:
    try:
        return constants._load("items")
    except Exception:  # noqa: BLE001
        return {}


def _item_name(key: str, items: dict) -> str:
    return (items.get(key) or {}).get("dname") or key.replace("_", " ").title()


def _top_norms(hero: int) -> dict[str, float]:
    """Median minute top players buy each big item on the hero (cached «Игры топов», no download)."""
    try:
        from . import topgames
        pool, _, _ = topgames._pool(hero, load=False)
    except Exception:  # noqa: BLE001
        return {}
    firsts: dict[str, list[int]] = {}
    for rec, _source in pool.values():
        seen: set[str] = set()
        for t, key in rec.get("items") or []:
            if key in seen or not isinstance(t, (int, float)) or t < 0:
                continue
            seen.add(key)
            firsts.setdefault(key, []).append(int(t))
    return {k: round(statistics.median(ts) / 60, 1) for k, ts in firsts.items() if len(ts) >= 3}


def _at(arr, minute: int):
    return arr[minute] if isinstance(arr, list) and len(arr) > minute else None


def lanes(od: dict, players: list[dict]) -> list[dict]:
    """Each lane at 10 minutes, its players by side."""
    out = []
    by_hero = {p.get("hero_id"): p for p in od.get("players") or []}
    for lane in ("top", "mid", "bot"):
        sides = {"radiant": [], "dire": []}
        for p in players:
            if p.get("lane") != lane:
                continue
            o = by_hero.get(p["hero"]) or {}
            sides["radiant" if p["radiant"] else "dire"].append({
                "hero": p["hero"], "pos": p.get("pos"),
                "lh": _at(o.get("lh_t"), 10), "dn": _at(o.get("dn_t"), 10),
                "nw": _at(o.get("gold_t"), 10), "xp": _at(o.get("xp_t"), 10),
            })
        if not sides["radiant"] and not sides["dire"]:
            continue
        nw = {k: sum(x["nw"] or 0 for x in v) for k, v in sides.items()}
        known = all(x["nw"] is not None for v in sides.values() for x in v)
        lead = (nw["radiant"] - nw["dire"]) if known else None
        out.append({"lane": lane, **sides, "nw_lead": lead,
                    "ahead": None if lead is None or abs(lead) < 500 else ("radiant" if lead > 0 else "dire")})
    return out


def fights(od: dict, players: list[dict]) -> list[dict]:
    """OpenDota's teamfights: deaths per side, the gold swing, who of the losing side was not there."""
    order = [p.get("hero_id") for p in od.get("players") or []]
    side = {p["hero"]: p["radiant"] for p in players}
    out = []
    for f in od.get("teamfights") or []:
        fp = f.get("players") or []
        if len(fp) != len(order):
            continue
        died = {"radiant": [], "dire": []}
        swing = 0.0       # radiant's gold gained minus dire's
        present = set()
        for hero, x in zip(order, fp):
            if hero not in side:
                continue
            key = "radiant" if side[hero] else "dire"
            if x.get("deaths"):
                died[key].append(hero)
            gold = x.get("gold_delta") or 0
            swing += gold if side[hero] else -gold
            if x.get("damage") or x.get("deaths") or x.get("killed") or x.get("healing"):
                present.add(hero)
        lost = "dire" if swing >= LOST_FIGHT_GOLD else "radiant" if swing <= -LOST_FIGHT_GOLD else None
        absent = [h for h in order if h in side and h not in present and lost is not None
                  and (side[h] if lost == "radiant" else not side[h])]
        out.append({"start": f.get("start"), "end": f.get("end"), "died": died, "swing": round(swing),
                    "lost": lost, "absent": absent})
    return out


def items(od: dict, players: list[dict]) -> dict[int, list[dict]]:
    """Each player's big items with the minute and the top players' usual minute."""
    consts = _items_const()
    by_hero = {p.get("hero_id"): p for p in od.get("players") or []}
    out = {}
    for p in players:
        o = by_hero.get(p["hero"]) or {}
        log = o.get("purchase_log") or []
        if not log:
            continue
        norms = _top_norms(p["hero"])
        seen, row = set(), []
        for x in log:
            key = x.get("key") or ""
            if key in seen or key.startswith("recipe_") or (consts.get(key) or {}).get("cost", 0) < MAJOR_COST:
                continue
            seen.add(key)
            minute = round((x.get("time") or 0) / 60, 1)
            norm = norms.get(key)
            row.append({"key": key, "name": _item_name(key, consts), "minute": minute, "norm": norm,
                        "late": round(minute - norm, 1) if norm is not None else None})
        out[p["hero"]] = row
    return out


def mistakes(p: dict, ctx: dict) -> list[dict]:
    """The player's costliest moments, each with a minute (seconds `t`), earliest first."""
    out = []
    early = [t for t in p.get("deaths_t") or [] if t < EARLY]
    if len(early) >= 2:
        out.append({"t": early[0], "kind": "early_deaths",
                    "text": f"{len(early)} смерти до 10-й минуты ({', '.join(_mmss(t) for t in early[:4])})"
                    if len(early) < 5 else f"{len(early)} смертей до 10-й минуты"})
    boots_s = (ctx.get("boots") or {}).get(p["hero"])
    if (p.get("pos") or 5) <= 3 and boots_s is not None and boots_s / 60.0 >= LATE_BOOTS_MIN:
        out.append({"t": int(boots_s), "kind": "late_boots",
                    "text": f"первый сапог только на {_mmss(boots_s)} — слишком поздно для линии"})
    for it in ctx["items"].get(p["hero"], []):
        if it["late"] is not None and it["late"] >= LATE_ITEM_MIN:
            out.append({"t": int(it["minute"] * 60), "kind": "late_item",
                        "text": f"{it['name']} на {it['minute']:.0f}-й минуте — у топов около {it['norm']:.0f}-й"})
    for lane in ctx["lanes"]:
        mine = lane["radiant" if p["radiant"] else "dire"]
        theirs = lane["dire" if p["radiant"] else "radiant"]
        me = next((x for x in mine if x["hero"] == p["hero"]), None)
        if not me or me["lh"] is None or (p.get("pos") or 5) > 3 or not theirs:
            continue
        opp = max(theirs, key=lambda x: x["lh"] or 0)
        if opp["lh"] and me["lh"] < 0.7 * opp["lh"] and opp["lh"] - me["lh"] >= 10:
            out.append({"t": 600, "kind": "lane_cs",
                        "text": f"к 10-й минуте {me['lh']} добиваний против {opp['lh']} у {_hero_name(opp['hero'])}"})
    lost = [f for f in ctx["fights"] if f["lost"] == ("radiant" if p["radiant"] else "dire")]
    missed = [f for f in lost if p["hero"] in f["absent"]]
    if len(lost) >= 3 and len(missed) >= ABSENT_SHARE * len(lost):
        out.append({"t": missed[0]["start"] or 0, "kind": "missed_fights",
                    "text": f"не пришёл на {len(missed)} из {len(lost)} проигранных драк"})
    died_in = [f for f in lost if p["hero"] in f["died"]["radiant" if p["radiant"] else "dire"]]
    for f in died_in[:3]:
        out.append({"t": f["start"] or 0, "kind": "lost_fight",
                    "text": f"умер в проигранной драке на {_mmss(f['start'] or 0)}: разница по золоту в ней {abs(f['swing']) / 1000:.1f}k"})
    out.sort(key=lambda m: m["t"])
    return out


def _mmss(t: float) -> str:
    t = int(t)
    return f"{t // 60}:{t % 60:02d}"


def _hero_name(h: int) -> str:
    return (constants.hero_by_id().get(h) or {}).get("name") or str(h)


def map_points(od: dict, players: list[dict]) -> dict:
    """Deaths (from the fights) and wards on OpenDota's map cells."""
    order = [p.get("hero_id") for p in od.get("players") or []]
    side = {p["hero"]: p["radiant"] for p in players}
    deaths = []
    for f in od.get("teamfights") or []:
        for hero, x in zip(order, f.get("players") or []):
            for xs, ys in (x.get("deaths_pos") or {}).items():
                for y, n in (ys or {}).items():
                    try:
                        deaths.append({"hero": hero, "radiant": side.get(hero), "x": float(xs), "y": float(y),
                                       "n": int(n), "t": f.get("start")})
                    except (TypeError, ValueError):
                        continue
    wards = []
    for o in od.get("players") or []:
        hero = o.get("hero_id")
        for kind, key in (("obs", "obs_log"), ("sen", "sen_log")):
            for w in o.get(key) or []:
                if w.get("x") is None or w.get("y") is None:
                    continue
                wards.append({"hero": hero, "radiant": side.get(hero), "kind": kind, "x": w["x"], "y": w["y"], "t": w.get("time")})
    return {"deaths": deaths, "wards": wards}


def objectives(od: dict) -> list[dict]:
    """Roshan kills and towers for the gold chart."""
    out = []
    for o in od.get("objectives") or []:
        kind = o.get("type") or ""
        if kind == "CHAT_MESSAGE_ROSHAN_KILL":
            out.append({"t": o.get("time"), "kind": "roshan", "radiant": o.get("team") == 2})
        elif kind == "building_kill" and "tower" in (o.get("key") or ""):
            out.append({"t": o.get("time"), "kind": "tower", "radiant": "badguys" in (o.get("key") or "")})
    return out


def _first_boots(od: dict) -> dict[int, float]:
    out: dict[int, float] = {}
    for o in od.get("players") or []:
        hid = o.get("hero_id")
        if not hid:
            continue
        for x in o.get("purchase_log") or []:
            if x.get("key") in BOOTS_KEYS and isinstance(x.get("time"), (int, float)):
                out[int(hid)] = float(x["time"])
                break
    return out


def player_replay_digest(od: dict, players: list[dict], hero_id: int) -> dict | None:
    """Rich per-player replay digest for post-match AI coaching («Ты сделал → Надо было»)."""
    p = next((x for x in players if x.get("hero") == hero_id), None)
    if not p:
        return None
    by_hero = {o.get("hero_id"): o for o in od.get("players") or []}
    o = by_hero.get(hero_id) or {}
    parsed = bool(od.get("version"))
    consts = _items_const()
    ab_ids = constants._load("ability_ids") or {}
    h_by_id = constants.hero_by_id()
    hname = lambda hid: str((h_by_id.get(hid) or {}).get("name") or f"#{hid}")  # noqa: E731

    duration = int(od.get("duration") or 0)
    my_side = bool(p.get("radiant"))
    enemies = [x for x in players if bool(x.get("radiant")) != my_side]
    enemy_ids = [int(x["hero"]) for x in enemies]

    # Purchase timeline: boots, early items (<= 14m), major items (>= 1600g), and longest gap after 18m
    plog = o.get("purchase_log") or []
    boots_s: float | None = None
    early_items: list[str] = []
    major_items: list[dict] = []
    bkb_s: float | None = None
    seen_major: set[str] = set()
    for x in plog:
        k = str(x.get("key") or "")
        t = x.get("time")
        if not k or not isinstance(t, (int, float)):
            continue
        if boots_s is None and k in BOOTS_KEYS:
            boots_s = float(t)
        if k == "black_king_bar" and bkb_s is None:
            bkb_s = float(t)
        if t <= 840 and not k.startswith("recipe_") and len(early_items) < 16:
            early_items.append(f"{_mmss(max(0, t))}:{_item_name(k, consts)}")
        cost = int((consts.get(k) or {}).get("cost") or 0)
        if k not in seen_major and not k.startswith("recipe_") and cost >= 1600 and k not in BOOTS_KEYS:
            seen_major.add(k)
            major_items.append({"key": k, "name": _item_name(k, consts), "time_s": int(t), "mmss": _mmss(max(0, t))})

    # Longest gap without a major item after 18:00
    item_gap_min = 0.0
    if parsed and duration >= 1500:
        marks = [1080] + [m["time_s"] for m in major_items if m["time_s"] > 1080] + [duration]
        gaps = [marks[i + 1] - marks[i] for i in range(len(marks) - 1)]
        if gaps:
            item_gap_min = round(max(gaps) / 60.0, 1)

    # Skill build (first 8 levels)
    skill_build = [str(ab_ids.get(str(aid), f"#{aid}")) for aid in (o.get("ability_upgrades_arr") or [])[:8]]

    # Minute progression & 2-min LH stalls (4..20m)
    lh_t = o.get("lh_t") or []
    gold_t = o.get("gold_t") or []
    xp_t = o.get("xp_t") or []
    progression = {}
    for m in (5, 10, 15, 20, 25):
        if len(lh_t) > m and len(gold_t) > m:
            progression[f"{m}m"] = {"lh": lh_t[m], "gold": gold_t[m], "xp": xp_t[m] if len(xp_t) > m else None}

    lh_stalls: list[str] = []
    if len(lh_t) >= 12 and (p.get("pos") or 5) <= 3:
        for m in range(6, min(21, len(lh_t))):
            if lh_t[m] - lh_t[m - 2] <= 1:
                label = f"{m - 2}–{m} мин ({lh_t[m - 2]}→{lh_t[m]} LH)"
                if not lh_stalls or int(lh_stalls[-1].split("–")[0]) + 2 <= m - 2:
                    lh_stalls.append(label)

    # Lane opponent at 10m
    lane_opp = None
    if parsed and p.get("lane"):
        same_lane_enemies = [e for e in enemies if e.get("lane") == p.get("lane")]
        if same_lane_enemies:
            opp = max(same_lane_enemies, key=lambda e: e.get("nw") or 0)
            oo = by_hero.get(opp["hero"]) or {}
            lane_opp = {
                "hero": opp["hero"],
                "name": hname(opp["hero"]),
                "lh10": _at(oo.get("lh_t"), 10),
                "dn10": _at(oo.get("dn_t"), 10),
                "nw10": _at(oo.get("gold_t"), 10),
                "xp10": _at(oo.get("xp_t"), 10),
            }

    # Exact deaths with killers + BKB unused deaths in teamfights
    my_npc = f"npc_dota_hero_{(h_by_id.get(hero_id) or {}).get('key', '')}"
    deaths_log: list[dict] = []
    killer_counts: dict[str, int] = {}
    for op in od.get("players") or []:
        ohid = op.get("hero_id")
        if not ohid or ohid not in enemy_ids:
            continue
        kname = hname(ohid)
        for k in op.get("kills_log") or []:
            if k.get("key") == my_npc:
                t = int(k.get("time") or 0)
                deaths_log.append({"t": t, "mmss": _mmss(max(0, t)), "killer": kname})
                killer_counts[kname] = killer_counts.get(kname, 0) + 1
    deaths_log.sort(key=lambda x: x["t"])
    top_killers = sorted(killer_counts.items(), key=lambda x: -x[1])[:3]

    # Check teamfights where player owned BKB and died without pressing it
    bkb_unused_deaths: list[str] = []
    if bkb_s is not None and parsed:
        order = [op.get("hero_id") for op in od.get("players") or []]
        my_idx = order.index(hero_id) if hero_id in order else None
        if my_idx is not None:
            for tf in od.get("teamfights") or []:
                st = tf.get("start") or 0
                fps = tf.get("players") or []
                if st >= bkb_s and my_idx < len(fps):
                    me_tf = fps[my_idx]
                    if (me_tf.get("deaths") or 0) > 0 and not (me_tf.get("item_uses") or {}).get("black_king_bar"):
                        bkb_unused_deaths.append(_mmss(max(0, st)))

    # Enemy actual major builds (prevents hallucinating items enemies never bought!)
    enemy_builds: list[dict] = []
    for e in enemies:
        eo = by_hero.get(e["hero"]) or {}
        e_items: list[str] = []
        seen_e: set[str] = set()
        for x in eo.get("purchase_log") or []:
            k = str(x.get("key") or "")
            if k in seen_e or k.startswith("recipe_") or k in BOOTS_KEYS:
                continue
            if int((consts.get(k) or {}).get("cost") or 0) >= 1800:
                seen_e.add(k)
                e_items.append(_item_name(k, consts))
        if not e_items:
            # Fallback to final inventory slots when unparsed
            id_map = constants._load("item_ids") or {}
            for slot in range(6):
                ik = id_map.get(str(eo.get(f"item_{slot}") or ""))
                if ik and ik not in BOOTS_KEYS:
                    e_items.append(_item_name(ik, consts))
        enemy_builds.append({"hero": e["hero"], "name": hname(e["hero"]), "items": e_items[:6]})

    item_uses = o.get("item_uses") or {}
    gold_reasons = o.get("gold_reasons") or {}
    gold_lost_deaths = abs(int(gold_reasons.get("1") or 0))
    def_mat = defense.analyze_enemies(enemy_ids, hero_id=hero_id)

    return {
        "parsed": parsed,
        "hero": hero_id,
        "hero_name": hname(hero_id),
        "pos": p.get("pos"),
        "lane": p.get("lane"),
        "win": p.get("win"),
        "duration_min": round(duration / 60.0, 1) if duration else 0,
        "kda": f"{p.get('k', 0)}/{p.get('d', 0)}/{p.get('a', 0)}",
        "kills": p.get("k", 0),
        "deaths": p.get("d", 0),
        "assists": p.get("a", 0),
        "gpm": p.get("gpm", 0),
        "xpm": p.get("xpm", 0),
        "lh": p.get("lh", 0),
        "dn": p.get("dn", 0),
        "hero_damage": p.get("hd", 0),
        "tower_damage": p.get("td", 0),
        "boots_min": round(boots_s / 60.0, 1) if boots_s is not None else None,
        "boots_mmss": _mmss(max(0, boots_s)) if boots_s is not None else None,
        "early_items": early_items,
        "major_items": major_items,
        "item_gap_min": item_gap_min,
        "skill_build": skill_build,
        "progression": progression,
        "lh_stalls": lh_stalls[:4],
        "lane_opp": lane_opp,
        "deaths_log": deaths_log[:12],
        "top_killers": top_killers,
        "gold_lost_deaths": gold_lost_deaths,
        "buybacks": len(o.get("buyback_log") or []),
        "bkb_min": round(bkb_s / 60.0, 1) if bkb_s is not None else None,
        "bkb_uses": int(item_uses.get("black_king_bar") or 0),
        "bkb_unused_deaths": bkb_unused_deaths,
        "obs_placed": int(o.get("obs_placed") or 0) if "obs_placed" in o else None,
        "sen_placed": int(o.get("sen_placed") or 0) if "sen_placed" in o else None,
        "enemy_builds": enemy_builds,
        "defense": {
            "bkb_pierce": [f"{x['hero_name']} ({x['ability_name']})" for x in def_mat["bkb_pierce"][:4]],
            "linken_verdict": def_mat["linken_verdict"]["label"],
            "linken_count": def_mat["linken_count"],
            "tree_breakers": [x["hero_name"] for x in def_mat["tree_breakers"][:4]],
        },
    }


def detail(raw: dict, players: list[dict]) -> dict | None:
    od = raw.get("opendota") or {}
    if not od.get("version"):
        return None      # not parsed: no minutes, positions or fights
    ctx = {"lanes": lanes(od, players), "fights": fights(od, players), "items": items(od, players), "boots": _first_boots(od)}
    return {
        "lanes": ctx["lanes"], "fights": ctx["fights"],
        "items": {str(h): v for h, v in ctx["items"].items()},
        "mistakes": {str(p["hero"]): mistakes(p, ctx) for p in players},
        "map": map_points(od, players), "objectives": objectives(od),
    }
