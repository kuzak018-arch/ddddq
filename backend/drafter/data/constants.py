"""Hero/item/ability constants, patch dates and icons, cached in data/constants."""

from __future__ import annotations

import json
import time
from datetime import datetime, timezone
from functools import cache
from pathlib import Path

import httpx

from .. import config
from .http import OpenDota

DIR = config.DATA / "constants"
ICONS = config.DATA / "icons"
CDN = "https://cdn.cloudflare.steamstatic.com"
RAW = ("heroes", "items", "abilities", "hero_abilities", "item_ids", "ability_ids")
# Items taken out of the game. Purged from the local item database on refresh AND skipped everywhere
# (recommendations, builds, guides, neutrals, /items) so removed items never show up in the app.
RETIRED_ITEMS = frozenset({
    # Removed in 7.41–7.42
    "eternal_shroud",
    "javelin",
    "angels_demise",
    "khanda",
    "helm_of_the_overlord",
    "cornucopia",
    "whisper_of_the_dread",
    # Removed in earlier patches (still present in OpenDota constants with legacy cost)
    "wraith_pact",
    "necronomicon",
    "necronomicon_2",
    "necronomicon_3",
    "diffusal_blade_2",
    "stout_shield",
    "tome_of_knowledge",
    "trident",
    "hood_of_defiance",
    "medallion_of_courage",
    "ring_of_aquila",
    "poor_mans_shield",
    "iron_talon",
    "pocket_roshan",
    "royale_with_cheese",
    "courier",
    "flying_courier",
})


def sanitize_items(raw: dict) -> dict:
    """Drop retired items and their recipes from the items constant table."""
    retired_recipes = {f"recipe_{k}" for k in RETIRED_ITEMS}
    out = {}
    for key, it in raw.items():
        if key in RETIRED_ITEMS or key in retired_recipes:
            continue
        if isinstance(it, dict) and isinstance(it.get("components"), list):
            comps = [c for c in it["components"] if c and c not in RETIRED_ITEMS]
            it = {**it, "components": comps}
        out[key] = it
    return out


def purge_retired_icons() -> int:
    """Delete cached PNG icons for retired items so they do not linger on disk or in seed packs."""
    removed = 0
    items_dir = ICONS / "items"
    if not items_dir.is_dir():
        return 0
    for key in RETIRED_ITEMS:
        for name in (f"{key}.png", f"recipe_{key}.png"):
            p = items_dir / name
            if p.is_file():
                try:
                    p.unlink()
                    removed += 1
                except OSError:
                    pass
    return removed


def _save(name: str, data) -> None:
    DIR.mkdir(parents=True, exist_ok=True)
    tmp = DIR / f"{name}.json.tmp"
    tmp.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
    tmp.replace(DIR / f"{name}.json")


def _load(name: str):
    return json.loads((DIR / f"{name}.json").read_text(encoding="utf-8"))


def fetch_patches(http: httpx.Client) -> list[dict]:
    patches = http.get(config.VALVE_PATCHES).json()["patches"]
    return [{"name": p["patch_name"], "ts": int(p["patch_timestamp"])} for p in patches]


def build_hero_index() -> list[dict]:
    """Compact hero list for the backend and UI: names (en/ru/slang), roles, talents, active facets."""
    heroes = _load("heroes")
    abil = _load("hero_abilities")
    ru = json.loads((config.SHARED / "hero_names.json").read_text(encoding="utf-8"))
    out, missing = [], []
    for h in sorted(heroes.values(), key=lambda h: h["id"]):
        full = h["name"]  # npc_dota_hero_antimage
        key = full.removeprefix("npc_dota_hero_")
        names = ru.get(key)
        if names is None:
            missing.append(h["localized_name"])
        a = abil.get(full, {})
        vh = valve_hero(h["id"])
        display_name = h["localized_name"]
        if vh:
            en_loc = (vh.get("name_english_loc") or vh.get("name_loc") or "").strip()
            # Prefer Valve's full official name when OpenDota shortens a dual/new hero (e.g. "Bex" -> "Bex & Bogg")
            if en_loc and en_loc.lower().startswith(display_name.lower()) and len(en_loc) > len(display_name):
                display_name = en_loc
        out.append({
            "id": h["id"],
            "key": key,
            "name": display_name,
            "ru": (names or {}).get("ru", []),
            "alias": (names or {}).get("alias", []),
            "attr": h["primary_attr"],
            "attack": h["attack_type"],
            "roles": h.get("roles", []),
            "talents": a.get("talents", []),
            "facets": [
                {"name": f["name"], "title": f.get("title"), "description": f.get("description")}
                for f in a.get("facets", []) if str(f.get("deprecated")) != "true"
            ],
            "abilities": [x for x in a.get("abilities", []) if x != "generic_hidden"],
        })
    if missing:
        print(f"  ! нет русского имени: {', '.join(missing)} — допиши в shared/hero_names.json")
    return out


HERO_ART_CHECK_EVERY = 7 * 24 * 3600


def _http_date(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime("%a, %d %b %Y %H:%M:%S GMT")


def refresh_hero_art(http: httpx.Client, force: bool = False) -> int:
    """Re-downloads the heroes' art that changed on the CDN (Valve redraws heroes: Tinker, Ember
    Spirit…), asking with If-Modified-Since so unchanged files cost almost nothing. The draft
    reader matches portraits against this art; a stale copy makes a changed hero unrecognisable.
    At most once a week unless `force`. Returns how many files were replaced; never raises on the network."""
    stamp = ICONS / "heroes_checked"
    try:
        if not force and time.time() - stamp.stat().st_mtime < HERO_ART_CHECK_EVERY:
            return 0
    except OSError:
        pass
    n = 0
    try:
        for h in _load("heroes").values():
            key = h["name"].removeprefix("npc_dota_hero_")
            dest = ICONS / "heroes" / f"{key}.png"
            headers = {"If-Modified-Since": _http_date(dest.stat().st_mtime)} if dest.exists() else {}
            r = http.get(f"{CDN}/apps/dota2/images/dota_react/heroes/{key}.png", headers=headers)
            if r.status_code == 200 and r.headers.get("content-type", "").startswith("image") and r.content != (
                    dest.read_bytes() if dest.exists() else None):
                dest.parent.mkdir(parents=True, exist_ok=True)
                dest.write_bytes(r.content)
                n += 1
        stamp.parent.mkdir(parents=True, exist_ok=True)
        stamp.write_text(str(time.time()))
    except (httpx.HTTPError, OSError):
        pass   # offline: next start tries again
    return n


def download_icons(http: httpx.Client, force: bool = False) -> int:
    heroes, items = _load("heroes"), _load("items")
    jobs: list[tuple[str, Path]] = []
    for h in heroes.values():
        key = h["name"].removeprefix("npc_dota_hero_")
        jobs.append((f"/apps/dota2/images/dota_react/heroes/{key}.png", ICONS / "heroes" / f"{key}.png"))
    for key, it in items.items():
        if it.get("img"):
            jobs.append((it["img"].split("?")[0], ICONS / "items" / f"{key}.png"))
    n = 0
    for path, dest in jobs:
        if dest.exists() and not force:
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        r = http.get(CDN + path)
        if r.is_success and r.headers.get("content-type", "").startswith("image"):
            dest.write_bytes(r.content)
            n += 1
    return n


_icon_failed: set[str] = set()


def fetch_icon(rel: str, http: httpx.Client | None = None) -> bool:
    """Download one missing hero or item icon on first request ("heroes/<key>.png",
    "items/<key>.png"): a hero or item added by a patch shows its picture before the next full
    refresh. Returns whether the file is there now; a failed key is not asked for again."""
    rel = rel.replace("\\", "/")  # Windows: StaticFiles hands the path as heroes\\kez.png
    parts = rel.strip("/").split("/")
    if len(parts) != 2 or parts[0] not in ("heroes", "items") or not parts[1].endswith(".png"):
        return False
    kind, key = parts[0], parts[1][:-4]
    if not key.replace("_", "").isalnum() or rel in _icon_failed:
        return False
    dest = ICONS / kind / f"{key}.png"
    if dest.exists():
        return True
    if kind == "heroes":
        if key not in {h["name"].removeprefix("npc_dota_hero_") for h in _load("heroes").values()}:
            return False
        path = f"/apps/dota2/images/dota_react/heroes/{key}.png"
    else:
        img = (_load("items").get(key) or {}).get("img")
        if not img:
            return False
        path = img.split("?")[0]
    own = http is None
    http = http or httpx.Client(timeout=6, headers={"User-Agent": config.USER_AGENT})
    try:
        r = http.get(CDN + path)
        if r.is_success and r.headers.get("content-type", "").startswith("image"):
            dest.parent.mkdir(parents=True, exist_ok=True)
            tmp = dest.with_suffix(".tmp")
            tmp.write_bytes(r.content)
            tmp.replace(dest)
            return True
    except httpx.HTTPError:
        pass
    finally:
        if own:
            http.close()
    _icon_failed.add(rel)
    return False


VALVE_HERO = "https://www.dota2.com/datafeed/herodata?language=russian&hero_id={}"
VALVE_HERO_LIST = "https://www.dota2.com/datafeed/herolist?language=russian"
VALVE_ITEM_LIST = "https://www.dota2.com/datafeed/itemlist?language=russian"
_ATTR_BY_VALVE = {0: "str", 1: "agi", 2: "int", 3: "all"}


def enrich_neutral_tiers(http: httpx.Client, items: dict) -> tuple[dict, int]:
    """Attach official live neutral item tiers (1..4) from Valve's itemlist (OpenDota stopped
    populating `tier` in patch 7.42). Also adds missing active neutral artifacts and clears
    stale tiers from retired neutrals."""
    try:
        r = http.get(VALVE_ITEM_LIST)
        if not r.is_success:
            return items, 0
        vlist = r.json().get("result", {}).get("data", {}).get("itemabilities") or []
    except (httpx.HTTPError, ValueError):
        return items, 0
    tier_by_key: dict[str, tuple[int, dict]] = {}
    for vi in vlist:
        t = vi.get("neutral_item_tier")
        if isinstance(t, int) and 0 <= t <= 4:
            key = str(vi.get("name") or "").removeprefix("item_")
            if key and key not in RETIRED_ITEMS:
                tier_by_key[key] = (t + 1, vi)
    if not tier_by_key:
        return items, 0
    out: dict = {}
    for key, it in items.items():
        if isinstance(it, dict):
            it = dict(it)
            if key in tier_by_key:
                it["tier"] = tier_by_key[key][0]
            elif it.get("tier") is not None:
                it["tier"] = None
        out[key] = it
    # Synthesize any brand-new neutral artifact that OpenDota hasn't added yet
    for key, (tier, vi) in tier_by_key.items():
        if key not in out:
            out[key] = {
                "id": vi.get("id"),
                "dname": vi.get("name_english_loc") or vi.get("name_loc") or key,
                "cost": 0,
                "tier": tier,
                "img": f"/apps/dota2/images/dota_react/items/{key}.png?",
                "attrib": [],
                "abilities": [],
            }
    return out, len(tier_by_key)


def merge_valve_new_heroes(http: httpx.Client, od_heroes: dict) -> dict:
    """If Valve released a brand-new hero that OpenDota hasn't added to /constants/heroes yet,
    synthesize a minimal OpenDota-shaped record from dota2.com so the hero appears on patch day."""
    try:
        r = http.get(VALVE_HERO_LIST)
        if not r.is_success:
            return od_heroes
        vlist = r.json().get("result", {}).get("data", {}).get("heroes") or []
    except (httpx.HTTPError, ValueError):
        return od_heroes
    known_ids = {int(h["id"]) for h in od_heroes.values() if isinstance(h, dict) and "id" in h}
    merged = dict(od_heroes)
    for vh in vlist:
        hid = int(vh.get("id") or 0)
        if not hid or hid in known_ids:
            continue
        npc = str(vh.get("name") or "")
        key = npc.removeprefix("npc_dota_hero_")
        if not key:
            continue
        merged[str(hid)] = {
            "id": hid,
            "name": npc,
            "localized_name": (vh.get("name_english_loc") or vh.get("name_loc") or key),
            "primary_attr": _ATTR_BY_VALVE.get(int(vh.get("primary_attr") or 0), "all"),
            "attack_type": "Ranged",
            "roles": [],
            "img": f"/apps/dota2/images/dota_react/heroes/{key}.png?",
            "icon": f"/apps/dota2/images/dota_react/heroes/icons/{key}.png?",
        }
    return merged


def fetch_valve_heroes(http: httpx.Client) -> int:
    """Valve's hero feed in Russian: ability descriptions and talents with their numbers."""
    import time
    out = DIR / "valve_heroes"
    out.mkdir(parents=True, exist_ok=True)
    n = 0
    for h in _load("heroes").values():
        r = http.get(VALVE_HERO.format(h["id"]))
        if r.is_success:
            heroes = r.json().get("result", {}).get("data", {}).get("heroes", [])
            if heroes:
                (out / f"{h['id']}.json").write_text(json.dumps(heroes[0], ensure_ascii=False), encoding="utf-8")
                n += 1
        time.sleep(0.3)
    return n


def valve_hero(hero_id: int) -> dict | None:
    p = DIR / "valve_heroes" / f"{hero_id}.json"
    return json.loads(p.read_text(encoding="utf-8")) if p.exists() else None


def refresh(icons: bool = True) -> None:
    od = OpenDota()
    raw_loaded: dict[str, object] = {}
    try:
        for name in RAW:
            data = od.get(f"/constants/{name}")
            if name == "items" and isinstance(data, dict):
                data = sanitize_items(data)
            raw_loaded[name] = data
            _save(name, data)
            print(f"  ✓ {name}")
    finally:
        od.close()
    with httpx.Client(timeout=30, headers={"User-Agent": config.USER_AGENT}) as http:
        heroes_raw = raw_loaded.get("heroes")
        if isinstance(heroes_raw, dict):
            merged_heroes = merge_valve_new_heroes(http, heroes_raw)
            if len(merged_heroes) > len(heroes_raw):
                _save("heroes", merged_heroes)
                print(f"  ✓ добавлено новых героев из Valve API: {len(merged_heroes) - len(heroes_raw)}")
        items_raw = raw_loaded.get("items")
        if isinstance(items_raw, dict):
            items_enriched, n_neut = enrich_neutral_tiers(http, items_raw)
            if n_neut:
                _save("items", items_enriched)
                print(f"  ✓ тиры нейтральных предметов из Valve API: {n_neut}")
        patches = fetch_patches(http)
        _save("patches", patches)
        last = patches[-1]
        print(f"  ✓ патч {last['name']} от {datetime.fromtimestamp(last['ts'], timezone.utc):%Y-%m-%d}")
        print(f"  ✓ описания Valve на русском: {fetch_valve_heroes(http)}")
        index = build_hero_index()
        _save("hero_index", index)
        print(f"  ✓ героев: {len(index)}")
        purged = purge_retired_icons()
        if purged:
            print(f"  ✓ удалено устаревших иконок предметов: {purged}")
        if icons:
            print(f"  ✓ иконок скачано: {download_icons(http)}")
            print(f"  ✓ арт героев обновлён: {refresh_hero_art(http, force=True)}")
            from . import abilities  # needs the constants saved above
            abilities._hero.cache_clear()
            print(f"  ✓ иконок способностей: {len(abilities.ensure_icons(abilities.all_ability_keys()))}")
    hero_index.cache_clear()
    # Clear cached item/build lookup tables so retired items cannot survive in memory after refresh
    try:
        from ..builds import neutrals, sequences, standard
        sequences._items.cache_clear()
        sequences._abilities.cache_clear()
        sequences._parents.cache_clear()
        standard._maps.cache_clear()
        neutrals.catalog.cache_clear()
    except Exception:
        pass


@cache
def hero_index() -> list[dict]:
    return _load("hero_index")


def hero_by_id() -> dict[int, dict]:
    return {h["id"]: h for h in hero_index()}


def current_patch() -> dict:
    return _load("patches")[-1]
