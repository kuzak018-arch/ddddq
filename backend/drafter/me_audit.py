"""Honest personal MMR-leak audit computed strictly from the player's own recent ranked matches."""

from __future__ import annotations

import time
from collections import defaultdict

from .data import constants, me


def _won(m: dict) -> bool:
    return bool(m.get("radiant_win")) == ((m.get("player_slot") or 0) < 128)


def audit(limit: int = 80) -> dict:
    data = me.load()
    if not data or not data.get("matches"):
        return {"available": False, "reason": "Укажи Steam ID в «Настройки → Аккаунт» и обнови историю матчей."}

    raw = [m for m in data["matches"] if (m.get("duration") or 0) >= 600]
    raw.sort(key=lambda m: -(m.get("start_time") or 0))
    recent = raw[: max(20, min(200, limit))]
    if len(recent) < 10:
        return {"available": False, "reason": f"Слишком мало ранговых игр ({len(recent)}): нужно хотя бы 10."}

    by_id = constants.hero_by_id()
    n = len(recent)
    wins = sum(1 for m in recent if _won(m))
    wr = wins / n

    # 1. Per-hero net MMR impact (climbing heroes vs bleeding heroes)
    per_hero: dict[int, dict] = defaultdict(lambda: {"games": 0, "wins": 0, "k": 0, "d": 0, "a": 0})
    for m in recent:
        hid = int(m.get("hero_id") or 0)
        if not hid:
            continue
        h = per_hero[hid]
        h["games"] += 1
        if _won(m):
            h["wins"] += 1
        h["k"] += int(m.get("kills") or 0)
        h["d"] += int(m.get("deaths") or 0)
        h["a"] += int(m.get("assists") or 0)

    hero_rows = []
    for hid, h in per_hero.items():
        if h["games"] < 3:
            continue
        net = h["wins"] - (h["games"] - h["wins"])
        info = by_id.get(hid) or {}
        hero_rows.append({
            "hero": hid,
            "name": str(info.get("name") or f"#{hid}"),
            "games": h["games"],
            "wins": h["wins"],
            "wr": round(h["wins"] / h["games"], 3),
            "net": net,
            "mmr_est": net * 25,
            "avg_deaths": round(h["d"] / h["games"], 1),
            "kda": round((h["k"] + h["a"]) / max(1, h["d"]), 2),
        })

    climbers = sorted([r for r in hero_rows if r["net"] > 0], key=lambda r: (-r["net"], -r["wr"]))[:5]
    leakers = sorted([r for r in hero_rows if r["net"] < 0], key=lambda r: (r["net"], r["wr"]))[:5]

    # 2. Game duration buckets (early <32m / mid 32-44m / late 44+m)
    dur_buckets = [
        {"key": "early", "label": "Быстрые (<32 мин)", "games": 0, "wins": 0},
        {"key": "mid", "label": "Средние (32–44 мин)", "games": 0, "wins": 0},
        {"key": "late", "label": "Лейт (44+ мин)", "games": 0, "wins": 0},
    ]
    for m in recent:
        mins = (m.get("duration") or 0) / 60.0
        b = dur_buckets[0] if mins < 32 else dur_buckets[1] if mins < 44 else dur_buckets[2]
        b["games"] += 1
        if _won(m):
            b["wins"] += 1
    for b in dur_buckets:
        b["wr"] = round(b["wins"] / b["games"], 3) if b["games"] else None

    # 3. Deaths discipline (wins vs losses, and high-death games >= 9)
    win_deaths = [int(m.get("deaths") or 0) for m in recent if _won(m)]
    loss_deaths = [int(m.get("deaths") or 0) for m in recent if not _won(m)]
    avg_d_win = round(sum(win_deaths) / max(1, len(win_deaths)), 1)
    avg_d_loss = round(sum(loss_deaths) / max(1, len(loss_deaths)), 1)
    high_d = [m for m in recent if int(m.get("deaths") or 0) >= 9]
    high_d_wr = round(sum(1 for m in high_d if _won(m)) / len(high_d), 3) if high_d else None

    # 4. Solo vs Party & Time of day (day / evening / late night 00:00-06:00)
    solo = [m for m in recent if (m.get("party_size") or 1) == 1]
    party = [m for m in recent if (m.get("party_size") or 1) > 1]
    solo_wr = round(sum(1 for m in solo if _won(m)) / len(solo), 3) if solo else None
    party_wr = round(sum(1 for m in party if _won(m)) / len(party), 3) if party else None

    tod = [
        {"key": "day", "label": "День (06–18)", "games": 0, "wins": 0},
        {"key": "evening", "label": "Вечер (18–00)", "games": 0, "wins": 0},
        {"key": "night", "label": "Ночь (00–06)", "games": 0, "wins": 0},
    ]
    for m in recent:
        ts = m.get("start_time")
        if not ts:
            continue
        hr = time.localtime(int(ts)).tm_hour
        slot = tod[2] if hr < 6 else tod[0] if hr < 18 else tod[1]
        slot["games"] += 1
        if _won(m):
            slot["wins"] += 1
    for slot in tod:
        slot["wr"] = round(slot["wins"] / slot["games"], 3) if slot["games"] else None

    # 5. Synthesize 2-4 concrete, data-backed MMR leaks (no generic fluff)
    leaks: list[dict] = []
    if leakers:
        top_leak = leakers[0]
        leaks.append({
            "kind": "hero",
            "title": f"Главный слив MMR — {top_leak['name']}",
            "detail": f"{top_leak['wins']}W–{top_leak['games'] - top_leak['wins']}L ({round(top_leak['wr'] * 100)}%) за последние {n} игр · примерно {top_leak['mmr_est']} MMR. Временно убери из пула или откатай в анранкеде.",
            "severity": "high" if top_leak["net"] <= -3 else "mid",
        })
    if high_d and len(high_d) >= 6 and (high_d_wr is not None and high_d_wr < wr - 0.14):
        leaks.append({
            "kind": "deaths",
            "title": f"Фид в части игр (9+ смертей): {len(high_d)} из {n} матчей",
            "detail": f"В победах у тебя в среднем {avg_d_win} смертей, в поражениях — {avg_d_loss}. Когда умираешь 9+ раз, винрейт падает до {round(high_d_wr * 100)}%.",
            "severity": "high" if high_d_wr < 0.28 else "mid",
        })
    late_b = dur_buckets[2]
    early_b = dur_buckets[0]
    if late_b["games"] >= 8 and late_b["wr"] is not None and late_b["wr"] < wr - 0.08:
        leaks.append({
            "kind": "late",
            "title": f"Просадка в лейте (44+ мин): {round(late_b['wr'] * 100)}% побед",
            "detail": f"Из {late_b['games']} затянутых игр выиграно только {late_b['wins']}. Чаще оставляй золото на байбек и закрывай игру через второго Рошана.",
            "severity": "mid",
        })
    elif early_b["games"] >= 8 and early_b["wr"] is not None and early_b["wr"] < wr - 0.08:
        leaks.append({
            "kind": "early",
            "title": f"Сложный старт (<32 мин): {round(early_b['wr'] * 100)}% побед",
            "detail": f"Из {early_b['games']} быстрых игр выиграно {early_b['wins']}. Внимание на первые 10 минут: добивания, стики/ботл и защита вышек.",
            "severity": "mid",
        })
    night_slot = tod[2]
    if night_slot["games"] >= 8 and night_slot["wr"] is not None and night_slot["wr"] < wr - 0.09:
        leaks.append({
            "kind": "night",
            "title": f"Ночные катки (00:00–06:00): {round(night_slot['wr'] * 100)}% побед",
            "detail": f"Ночью за {night_slot['games']} игр винрейт на {round((wr - night_slot['wr']) * 100)}% ниже твоего обычного ({round(wr * 100)}%).",
            "severity": "low",
        })
    if not leaks and climbers:
        best = climbers[0]
        leaks.append({
            "kind": "good",
            "title": f"Стабильная игра · главный драйвер MMR — {best['name']}",
            "detail": f"{best['wins']}W–{best['games'] - best['wins']}L ({round(best['wr'] * 100)}%), примерно +{best['mmr_est']} MMR за последние {n} игр.",
            "severity": "good",
        })

    return {
        "available": True,
        "games": n,
        "wins": wins,
        "wr": round(wr, 3),
        "mmr_net_est": (wins - (n - wins)) * 25,
        "avg_deaths_win": avg_d_win,
        "avg_deaths_loss": avg_d_loss,
        "high_death_games": len(high_d),
        "high_death_wr": high_d_wr,
        "solo": {"games": len(solo), "wr": solo_wr},
        "party": {"games": len(party), "wr": party_wr},
        "durations": dur_buckets,
        "time_of_day": tod,
        "climbers": climbers,
        "leakers": leakers,
        "leaks": leaks[:4],
    }
