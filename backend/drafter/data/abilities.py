"""Hero abilities for the build view: Russian name and a short description (Valve's hero feed,
OpenDota's English constants as the fallback), the ability a talent upgrades, and the icons,
kept in a local cache (data/icons/abilities) and downloaded the first time they are needed."""

from __future__ import annotations

import re
import threading
from functools import cache

import httpx

from .. import config
from . import constants

ICONS = constants.ICONS / "abilities"
VIDEOS = constants.ICONS / "ability_videos"
CDN_PATH = "/apps/dota2/images/dota_react/abilities/{}.png"
VIDEO_CDN_PATH = "/apps/dota2/videos/dota_react/abilities/{hero}/{ability}.webm"
ICON_PX = 64
SHORT_DESC = 220  # characters: the tooltip shows the gist, not the whole tooltip text from the game

_lock = threading.Lock()
_failed: set[str] = set()  # icons the CDN does not have: not asked again until restart
_failed_videos: set[str] = set()


def ability_video(hero_key: str, ability_key: str):
    """Cached official dota2.com ability preview (.webm) from Steam CDN; None if Valve has none."""
    if not re.fullmatch(r"[a-z0-9_]{1,40}", hero_key) or not re.fullmatch(r"[a-z0-9_]{1,80}", ability_key):
        return None
    dest = VIDEOS / f"{ability_key}.webm"
    if dest.is_file() and dest.stat().st_size > 1000:
        return dest
    cache_key = f"{hero_key}/{ability_key}"
    if cache_key in _failed_videos:
        return None
    with _lock:
        if dest.is_file() and dest.stat().st_size > 1000:
            return dest
        if cache_key in _failed_videos:
            return None
        url = constants.CDN + VIDEO_CDN_PATH.format(hero=hero_key, ability=ability_key)
        try:
            with httpx.Client(timeout=8, headers={"User-Agent": config.USER_AGENT}, follow_redirects=True) as http:
                r = http.get(url)
            if r.is_success and r.headers.get("content-type", "").startswith("video/") and len(r.content) > 1000:
                VIDEOS.mkdir(parents=True, exist_ok=True)
                tmp = dest.with_suffix(".webm.tmp")
                tmp.write_bytes(r.content)
                tmp.replace(dest)
                return dest
        except httpx.HTTPError:
            pass
        _failed_videos.add(cache_key)
        return None


def _num(v: float) -> str:
    return f"{v:g}".replace(".", ",")


def _fill(text: str, values: dict[str, list[float]]) -> str:
    """Valve's %name% placeholders -> the ability's numbers ("10 / 20 / 30 / 40"), %% -> %."""
    def sub(m: re.Match) -> str:
        name = m.group(1)
        if not name:
            return "%"
        vals = values.get(name) or values.get(name.removeprefix("bonus_"))
        if not vals:
            return "?"
        uniq = list(dict.fromkeys(vals))
        return " / ".join(_num(v) for v in (uniq if len(uniq) > 1 else vals[:1]))
    return re.sub(r"%(\w*)%", sub, text)


def short_desc(text: str, values: dict[str, list[float]] | None = None) -> str:
    """First paragraph, markup and placeholders cleaned, cut at a sentence end near SHORT_DESC."""
    text = re.sub(r"<[^>]+>", "", text or "").replace("\\n", "\n")
    text = _fill(text, values or {}).split("\n")[0].strip()
    if len(text) <= SHORT_DESC:
        return text
    cut = text[:SHORT_DESC]
    end = max(cut.rfind(". "), cut.rfind("! "))
    return cut[: end + 1] if end > 60 else cut.rstrip() + "…"


def _values(ab: dict) -> dict[str, list[float]]:
    return {sv["name"]: sv["values_float"] for sv in ab.get("special_values", []) if sv.get("values_float")}


@cache
def _hero(hero_id: int) -> dict:
    """{key: {key, name, desc, innate}} for the hero's abilities and the talent -> ability map."""
    vh = constants.valve_hero(hero_id)
    out: dict[str, dict] = {}
    talent_ability: dict[str, str] = {}
    if vh:
        for ab in vh["abilities"] + vh.get("facet_abilities", []):
            out[ab["name"]] = {"key": ab["name"], "name": ab.get("name_loc") or ab["name"],
                               "desc": short_desc(ab.get("desc_loc", ""), _values(ab)),
                               "innate": str(ab.get("ability_is_innate")) == "True"}
            # a unique talent is stored as a bonus on the ability it upgrades
            for sv in ab.get("special_values", []):
                for b in sv.get("bonuses", []):
                    if str(b.get("name", "")).startswith("special_bonus"):
                        talent_ability.setdefault(b["name"], ab["name"])
    else:
        od = constants._load("abilities")
        key = constants.hero_by_id()[hero_id]["key"]
        names = constants._load("hero_abilities").get(f"npc_dota_hero_{key}", {}).get("abilities", [])
        for k in names:
            a = od.get(k) or {}
            if a.get("dname"):
                out[k] = {"key": k, "name": a["dname"], "desc": short_desc(a.get("desc", "")), "innate": False}
    return {"abilities": out, "talent_ability": talent_ability}


def hero_abilities(hero_id: int, keys: set[str] | None = None, download: bool = True) -> dict[str, dict]:
    """Ability info with an icon path for the build view; `keys` limits it to what the build shows."""
    abilities = _hero(hero_id)["abilities"]
    if keys is not None:
        abilities = {k: v for k, v in abilities.items() if k in keys}
    have = ensure_icons(abilities, download)
    return {k: {**v, "icon": f"/icons/abilities/{k}.png" if k in have else None} for k, v in abilities.items()}


def talent_ability(hero_id: int, talent: str) -> str | None:
    return _hero(hero_id)["talent_ability"].get(talent)


def _shrink(png: bytes) -> bytes:
    """The CDN serves 128 px; the build view shows 20-30 px, so 64 px is plenty even at 200%
    display scaling and keeps the cache (and the installer) ~4 times smaller."""
    try:
        import cv2
        import numpy as np
        im = cv2.imdecode(np.frombuffer(png, np.uint8), cv2.IMREAD_UNCHANGED)
        if im is None or im.shape[0] <= ICON_PX:
            return png
        ok, out = cv2.imencode(".png", cv2.resize(im, (ICON_PX, ICON_PX), interpolation=cv2.INTER_AREA),
                               [cv2.IMWRITE_PNG_COMPRESSION, 9])
        return out.tobytes() if ok else png
    except Exception:
        return png


def ensure_icons(keys, download: bool = True) -> set[str]:
    """Download missing ability icons (a few per hero, once); returns the keys that have an icon."""
    keys = list(keys)
    missing = [k for k in keys if not (ICONS / f"{k}.png").exists() and k not in _failed] if download else []
    if missing:
        with _lock, httpx.Client(timeout=6, headers={"User-Agent": config.USER_AGENT}) as http:
            ICONS.mkdir(parents=True, exist_ok=True)
            for k in missing:
                dest = ICONS / f"{k}.png"
                if dest.exists():
                    continue
                try:
                    r = http.get(constants.CDN + CDN_PATH.format(k))
                except httpx.HTTPError:
                    _failed.add(k)
                    continue
                if r.is_success and r.headers.get("content-type", "").startswith("image"):
                    dest.write_bytes(_shrink(r.content))
                else:
                    _failed.add(k)
    return {k for k in keys if (ICONS / f"{k}.png").exists()}


def all_ability_keys() -> list[str]:
    """Every hero's abilities (for a full icon download after a patch)."""
    keys: list[str] = []
    for h in constants.hero_by_id():
        keys += list(_hero(h)["abilities"])
    return keys


# ---------- the hero page's «Способности»: everything the game's tooltip says ----------------------

ULTIMATE = 1
HEADING_SKIP = {"AbilityCastRange", "AbilityCastPoint", "AbilityManaCost", "AbilityCooldown", "AbilityDuration",
                "AbilityChannelTime", "AbilityDamage", "AbilityHealthCost", "AbilityCharges", "AbilityChargeRestoreTime"}


def _all_values(ab: dict, kind: str = "values_float") -> dict[str, list[float]]:
    out = {}
    for sv in ab.get("special_values", []):
        vals = sv.get(kind) or sv.get("values_float") or []
        if vals:
            out[sv["name"]] = vals
    return out


def _text(text: str, values: dict[str, list[float]]) -> str:
    """The whole text, markup cleaned and Valve's %placeholders% filled in."""
    text = re.sub(r"<[^>]+>", "", text or "").replace("\\n", "\n")
    return re.sub(r"(\d)s сек", r"\1 сек", _fill(text, values)).strip()


def _levels(vals) -> str | None:
    vals = [v for v in (vals or []) if v]
    if not vals:
        return None
    uniq = list(dict.fromkeys(vals))
    return " / ".join(_num(v) for v in (uniq if len(uniq) > 1 else vals[:1]))


def _talent_name(t: dict, bonuses: dict[str, dict[str, float]]) -> str:
    """«+{s:value} здоровья в секунду» with the talent's number: its own value, or (a unique talent)
    the bonus it gives to an ability's value, stored on that ability («bonus_<value name>»)."""
    vals = {sv["name"]: sv.get("values_float") or [] for sv in t.get("special_values", [])}
    mine = bonuses.get(t.get("name", ""), {})

    def sub(m: re.Match) -> str:
        key = m.group(1)
        v = vals.get(key)
        if v:
            return _num(abs(v[0]))
        b = mine.get(key.removeprefix("bonus_"), mine.get(key))
        if b is None and len(mine) == 1:
            b = next(iter(mine.values()))
        return _num(abs(b)) if b is not None else "?"
    return re.sub(r"\{s:(\w+)\}", sub, t.get("name_loc") or t.get("name") or "").strip()


DAMAGE_TYPES = {
    1: {"key": "physical", "label": "Физический"},
    2: {"key": "magical", "label": "Магический"},
    4: {"key": "pure", "label": "Чистый"},
}
ROLE_NAMES_ORDER = [
    ("Carry", "Керри"),
    ("Support", "Саппорт"),
    ("Nuker", "Нюкер"),
    ("Disabler", "Контроль"),
    ("Jungler", "Лесник"),
    ("Durable", "Стойкость"),
    ("Escape", "Побег"),
    ("Pusher", "Пуш"),
    ("Initiator", "Инициация"),
]


def _behavior_label(mask: int) -> str:
    if mask & 2:
        return "Пассивная"
    if mask & 512:
        return "Переключаемая"
    if mask & 64:
        return "Аура"
    if mask & 128:
        return "Прерываемая"
    if mask & 8 and mask & 16:
        return "Направленная на цель / точку"
    if mask & 8:
        return "Направленная на существо"
    if mask & 16:
        return "Направленная на область"
    if mask & 4:
        return "Ненаправленная"
    return "Активная"


def _hero_stats(hero_id: int, vh: dict | None) -> dict:
    """Dota 2 base attributes & combat stats (Valve feed primary, OpenDota constants fallback)."""
    od = constants._load("heroes").get(str(hero_id)) or {}
    if vh:
        attr_map = {0: "str", 1: "agi", 2: "int", 3: "all"}
        primary = attr_map.get(int(vh.get("primary_attr", 0)), od.get("primary_attr") or "str")
        return {
            "primary_attr": primary,
            "hp": int(round(vh.get("max_health") or 0)),
            "hp_regen": round(float(vh.get("health_regen") or 0), 1),
            "mana": int(round(vh.get("max_mana") or 0)),
            "mana_regen": round(float(vh.get("mana_regen") or 0), 1),
            "str": int(round(vh.get("str_base") or 0)),
            "str_gain": round(float(vh.get("str_gain") or 0), 1),
            "agi": int(round(vh.get("agi_base") or 0)),
            "agi_gain": round(float(vh.get("agi_gain") or 0), 1),
            "int": int(round(vh.get("int_base") or 0)),
            "int_gain": round(float(vh.get("int_gain") or 0), 1),
            "dmg_min": int(round(vh.get("damage_min") or 0)),
            "dmg_max": int(round(vh.get("damage_max") or 0)),
            "armor": round(float(vh.get("armor") or 0), 1),
            "mr": int(round(vh.get("magic_resistance") or 25)),
            "ms": int(round(vh.get("movement_speed") or 300)),
            "attack_range": int(round(vh.get("attack_range") or 150)),
            "attack_rate": round(float(vh.get("attack_rate") or 1.7), 2),
            "vision_day": int(round(vh.get("sight_range_day") or 1800)),
            "vision_night": int(round(vh.get("sight_range_night") or 800)),
        }
    b_str = int(od.get("base_str") or 20)
    b_agi = int(od.get("base_agi") or 20)
    b_int = int(od.get("base_int") or 20)
    return {
        "primary_attr": od.get("primary_attr") or "str",
        "hp": int((od.get("base_health") or 120) + b_str * 22),
        "hp_regen": round(float((od.get("base_health_regen") or 0.25) + b_str * 0.1), 1),
        "mana": int((od.get("base_mana") or 75) + b_int * 12),
        "mana_regen": round(float((od.get("base_mana_regen") or 0.0) + b_int * 0.05), 1),
        "str": b_str, "str_gain": round(float(od.get("str_gain") or 2.0), 1),
        "agi": b_agi, "agi_gain": round(float(od.get("agi_gain") or 2.0), 1),
        "int": b_int, "int_gain": round(float(od.get("int_gain") or 2.0), 1),
        "dmg_min": int(od.get("base_attack_min") or 30),
        "dmg_max": int(od.get("base_attack_max") or 36),
        "armor": round(float((od.get("base_armor") or 0) + b_agi / 6.0), 1),
        "mr": int(od.get("base_mr") or 25),
        "ms": int(od.get("move_speed") or 300),
        "attack_range": int(od.get("attack_range") or 150),
        "attack_rate": round(float(od.get("attack_rate") or 1.7), 2),
        "vision_day": int(od.get("day_vision") or 1800),
        "vision_night": int(od.get("night_vision") or 800),
    }


def details(hero_id: int, download: bool = True) -> dict:
    """Every ability as the game describes it (Valve's feed, Russian): full description, notes,
    Aghanim's Scepter and Shard, cooldown / mana / range per level, the numbers with their headings,
    the talent tree by level, plus Dota 2 base stats, role bars, complexity and facets."""
    vh = constants.valve_hero(hero_id)
    icons = hero_abilities(hero_id, download=download)
    stats = _hero_stats(hero_id, vh)
    if not vh:
        return {"abilities": [{**a, "full": a["desc"], "notes": [], "scepter": None, "shard": None, "cooldown": None,
                               "mana": None, "range": None, "values": [], "ultimate": False,
                               "behavior": "Активная", "damage_type": None, "pierces_bkb": None, "dispel": None}
                              for a in icons.values()],
                "talents": [], "stats": stats, "complexity": 1, "role_levels": [], "hype": None, "facets": [],
                "source": "opendota"}
    out = []
    for ab in vh["abilities"] + vh.get("facet_abilities", []):
        if not ab.get("name_loc") or ab["name"].startswith("generic_hidden"):
            continue
        values = _all_values(ab)
        rows = []
        for sv in ab.get("special_values", []):
            head = (sv.get("heading_loc") or "").strip().rstrip(":")
            if not head or sv["name"] in HEADING_SKIP:
                continue
            lv = _levels(sv.get("values_float"))
            if lv:
                rows.append({"label": head.capitalize(), "value": lv + ("%" if sv.get("is_percentage") else "")})
        notes = ab.get("notes_loc") or []
        if isinstance(notes, str):
            notes = [notes]
        beh = int(ab.get("behavior") or 0)
        imm = int(ab.get("immunity") or 0)
        disp = int(ab.get("dispellable") or 0)
        has_scep = bool(ab.get("ability_has_scepter"))
        grant_scep = bool(ab.get("ability_is_granted_by_scepter"))
        has_shard = bool(ab.get("ability_has_shard"))
        grant_shard = bool(ab.get("ability_is_granted_by_shard"))
        desc_text = _text(ab.get("desc_loc", ""), values)
        scepter_text = _text(ab.get("scepter_loc", ""), _all_values(ab, "values_scepter")) or None
        shard_text = _text(ab.get("shard_loc", ""), _all_values(ab, "values_shard")) or None
        # Valve often leaves stale scepter_loc / shard_loc text on abilities whose upgrade moved in a
        # newer patch: trust the authoritative ability_has_* / ability_is_granted_by_* flags only.
        if not (has_scep or grant_scep):
            scepter_text = None
        elif grant_scep and not scepter_text:
            scepter_text = f"Дарует новую способность: {desc_text}" if desc_text else "Дарует эту способность."
        if not (has_shard or grant_shard):
            shard_text = None
        elif grant_shard and not shard_text:
            shard_text = f"Дарует новую способность: {desc_text}" if desc_text else "Дарует эту способность."
        out.append({
            "key": ab["name"], "name": ab["name_loc"],
            "icon": (icons.get(ab["name"]) or {}).get("icon"),
            "innate": str(ab.get("ability_is_innate")) == "True", "ultimate": int(ab.get("type") or 0) == ULTIMATE,
            "granted_by_scepter": grant_scep,
            "granted_by_shard": grant_shard,
            "behavior": _behavior_label(beh),
            "damage_type": DAMAGE_TYPES.get(int(ab.get("damage_type") or 0)),
            "pierces_bkb": True if imm == PIERCES_IMMUNITY else False if imm == 4 else None,
            "dispel": DISPEL.get(disp),
            "desc": desc_text,
            "notes": [n for n in (_text(x, values) for x in notes) if n],
            "scepter": scepter_text,
            "shard": shard_text,
            "cooldown": _levels(ab.get("cooldowns")), "mana": _levels(ab.get("mana_costs")),
            "range": _levels(ab.get("cast_ranges")), "values": rows,
        })
    # Valve lists the talents bottom-up in pairs: 10, 15, 20, 25
    bonuses: dict[str, dict[str, float]] = {}
    for ab in vh["abilities"] + vh.get("facet_abilities", []):
        for sv in ab.get("special_values", []):
            for b in sv.get("bonuses", []):
                bonuses.setdefault(b.get("name", ""), {})[sv["name"]] = b.get("value", 0)
    talents = [_talent_name(t, bonuses) for t in vh.get("talents", [])]
    tree = [{"level": lvl, "left": talents[2 * i] if 2 * i < len(talents) else None,
             "right": talents[2 * i + 1] if 2 * i + 1 < len(talents) else None}
            for i, lvl in enumerate((10, 15, 20, 25))]
    rlevels = vh.get("role_levels") or []
    role_bars = [
        {"key": k, "label": lbl, "level": int(rlevels[i]) if i < len(rlevels) else 0}
        for i, (k, lbl) in enumerate(ROLE_NAMES_ORDER)
    ]
    hype_raw = vh.get("npe_desc_loc") or vh.get("hype_loc") or ""
    hype = re.sub(r"<[^>]+>", "", hype_raw).strip() or None
    facets = [
        {
            "name": f.get("name") or "",
            "title": (f.get("title_loc") or f.get("name") or "").strip(),
            "desc": re.sub(r"<[^>]+>", "", f.get("description_loc") or "").strip(),
            "color": int(f.get("color") or 0),
        }
        for f in (vh.get("facets") or [])
        if f.get("title_loc")
    ]
    return {
        "abilities": out,
        "talents": list(reversed(tree)),
        "stats": stats,
        "complexity": max(1, min(3, int(vh.get("complexity") or 1))),
        "role_levels": role_bars,
        "hype": hype,
        "facets": facets,
        "source": "valve",
    }


# ---------- what to watch out for: the enemies' abilities in a few words -----------------------

PIERCES_IMMUNITY = 3        # Valve's SPELL_IMMUNITY_ENEMIES_YES: goes through Black King Bar
DISPEL = {1: "только сильное развеивание", 2: "развеивается", 3: "не развеивается"}
BEHAVIOR_HIDDEN, BEHAVIOR_PASSIVE = 1, 2
TAGS = [("stun", "оглушение", r"оглуш"), ("silence", "безмолвие", r"безмолв|обезмолв|немот|применять способности"),
        ("root", "обездвиживание", r"обездвиж|корн|не могут двигаться|не может двигаться"),
        ("hex", "превращение", r"превращ"), ("disarm", "обезоруживание", r"обезоруж"), ("invis", "невидимость", r"невидим"),
        ("slow", "замедление", r"замедл")]
NIGHT = re.compile(r"\bночь|\bночью|\bночи\b", re.I)


def threats(hero_id: int, download: bool = True) -> dict | None:
    """Active abilities plus passive ultimates, ultimate first: cooldown by level, whether it goes
    through BKB, whether it can be dispelled, and the effects its text names (stun, silence…);
    `night`: some ability of the hero changes at night (Night Stalker, Luna…)."""
    vh = constants.valve_hero(hero_id)
    if not vh:
        return None
    icons = hero_abilities(hero_id, download=download)
    out = []
    night = False
    for ab in vh["abilities"]:
        if not ab.get("name_loc") or ab["name"].startswith("generic_hidden"):
            continue
        values = _all_values(ab)
        text = _text(ab.get("desc_loc", ""), values)
        if NIGHT.search(text):
            night = True
        behavior = int(ab.get("behavior") or 0)
        ultimate = int(ab.get("type") or 0) == ULTIMATE
        if str(ab.get("ability_is_innate")) == "True" or behavior & BEHAVIOR_HIDDEN:
            continue
        if behavior & BEHAVIOR_PASSIVE and not ultimate:
            continue
        cooldowns = [v for v in ab.get("cooldowns") or [] if v]
        cooldown = " / ".join(map(_num, cooldowns)) if len(set(cooldowns)) > 1 else _levels(cooldowns)
        low = text.lower()
        tags = [label for _, label, rx in TAGS if re.search(rx, low)]
        on_enemy = bool(int(ab.get("target_team") or 0) & 2) or bool(tags)
        out.append({
            "key": ab["name"], "name": ab["name_loc"], "icon": (icons.get(ab["name"]) or {}).get("icon"),
            "ultimate": ultimate, "cooldown": cooldown,
            "pierces": int(ab.get("immunity") or 0) == PIERCES_IMMUNITY,
            # dispel is about what lands on the enemy; on a self-buff it says nothing useful here
            "dispel": DISPEL.get(int(ab.get("dispellable") or 0)) if on_enemy else None,
            "tags": tags,
            "desc": short_desc(ab.get("desc_loc", ""), values),
        })
    out.sort(key=lambda a: not a["ultimate"])
    return {"hero": hero_id, "abilities": out, "night": night}
