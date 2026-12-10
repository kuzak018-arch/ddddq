"""Read the user's currently selected Dota 2 hero guide directly from Dota's own files.

Sources (read-only, 100% official Valve/Steam files):
  1. `Steam/userdata/<account_id>/570/remote/cfg/herobuilds.cfg` (binary KeyValues `VBKV`) —
     tells us the exact guide the user selected in Dota 2 for each hero:
       - `cloud: guides/<file>.build` -> `userdata/<account_id>/570/remote/guides/<file>.build`
       - `workshop: <id>`             -> `<steamapps>/workshop/content/570/<id>/*`
  2. Fallback: most recently modified custom guide `remote/guides/<hero>_*.build` for that hero.

Because Dota's guide files repeat the `"item"` key inside each section, we parse the KeyValues
stream directly so every item stays in its exact author order.
"""

from __future__ import annotations

import re
import struct
from pathlib import Path

from . import dota_paths
from .data import constants

BOOTS_KEYS = {
    "power_treads", "phase_boots", "arcane_boots", "tranquil_boots",
    "travel_boots", "travel_boots_2", "guardian_greaves", "boots_of_bearing",
}
CONSUMABLE_OR_TINY = {
    "tango", "tango_single", "flask", "clarity", "enchanted_mango", "faerie_fire",
    "branches", "ward_observer", "ward_sentry", "ward_dispenser", "smoke_of_deceit",
    "dust", "tpscroll", "blood_grenade", "famango", "iron_branch", "circlet",
    "slippers", "gauntlets", "mantle", "quelling_blade", "blight_stone", "orb_of_venom",
    "orb_of_frost", "wind_lace", "ring_of_protection", "sobi_mask", "ring_of_regen",
    "fluffy_hat", "magic_stick", "boots",
}
_START_RE = re.compile(r"(starting|start|начал|старт|лайнинг|lane|carry/offlane|mid$)", re.I)
_CORE_RE = re.compile(r"(core|основ|early|ранн|mid\s*game|мид\s*гейм|обязат|ключев|билд)", re.I)
_LUX_RE = re.compile(r"(luxury|situat|ситуац|ситуатив|late|лейт|опц|другое|разн|luxury)", re.I)
_KV_TOKEN = re.compile(r'"((?:\\.|[^"\\])*)"|(\{)|(\})')


# ---------- VBKV binary KeyValues parser (for herobuilds.cfg) ----------------------------------

def parse_vbkv(data: bytes) -> dict:
    """Parse Valve's binary KeyValues (`VBKV`) file into nested Python dicts."""
    if len(data) < 10 or data[:4] != b"VBKV":
        return {}
    pos = 8  # skip magic 'VBKV' + 4-byte CRC32
    n = len(data)

    def read_cstr() -> str:
        nonlocal pos
        end = data.find(b"\x00", pos)
        if end < 0:
            s = data[pos:].decode("utf-8", errors="replace")
            pos = n
            return s
        s = data[pos:end].decode("utf-8", errors="replace")
        pos = end + 1
        return s

    def read_obj() -> dict:
        nonlocal pos
        out: dict = {}
        while pos < n:
            t = data[pos]
            pos += 1
            if t in (0x08, 0x0B):
                break
            key = read_cstr()
            if t == 0x00:
                out[key] = read_obj()
            elif t == 0x01:
                out[key] = read_cstr()
            elif t == 0x02:
                if pos + 4 > n:
                    break
                out[key] = struct.unpack_from("<i", data, pos)[0]
                pos += 4
            elif t == 0x03:
                if pos + 4 > n:
                    break
                out[key] = struct.unpack_from("<f", data, pos)[0]
                pos += 4
            elif t in (0x04, 0x06):
                pos += 4
            elif t == 0x07:
                if pos + 8 > n:
                    break
                out[key] = struct.unpack_from("<Q", data, pos)[0]
                pos += 8
            elif t == 0x05:
                # UTF-16LE null-terminated string
                end = data.find(b"\x00\x00", pos)
                pos = (end + 2) if end >= 0 else n
            else:
                break
        return out

    return read_obj()


def selected_guides(account_id: int | None = None) -> dict[str, str]:
    """Map `<hero_short_key> -> <guide specifier>` from the account's `herobuilds.cfg`."""
    steam = dota_paths.steam_path()
    if steam is None:
        return {}
    acc = account_id or dota_paths.active_steam_user()
    if not acc:
        accs = dota_paths.steam_accounts()
        acc = next((a["account_id"] for a in accs if a.get("recent")), None) or (accs[0]["account_id"] if accs else None)
    if not acc:
        return {}
    cfg = steam / "userdata" / str(acc) / "570" / "remote" / "cfg" / "herobuilds.cfg"
    if not cfg.is_file():
        return {}
    try:
        tree = parse_vbkv(cfg.read_bytes())
    except OSError:
        return {}
    root = tree.get("HeroBuildConfig") or tree
    builds = root.get("HeroBuilds") if isinstance(root, dict) else None
    if not isinstance(builds, dict):
        return {}
    return {str(k).lower(): str(v).strip() for k, v in builds.items() if isinstance(v, str)}


# ---------- Text KeyValues guide parser (preserving duplicate "item" keys) ---------------------

def parse_guide_text(text: str) -> dict:
    """Parse a Dota 2 `.build` / workshop guide text file preserving all item sections & order."""
    tokens = []
    for m in _KV_TOKEN.finditer(text):
        if m.group(1) is not None:
            tokens.append(("str", m.group(1).replace('\\"', '"').replace("\\\\", "\\")))
        elif m.group(2):
            tokens.append(("{", "{"))
        else:
            tokens.append(("}", "}"))

    idx = 0
    nt = len(tokens)

    def parse_block() -> list[tuple[str, object]]:
        nonlocal idx
        pairs: list[tuple[str, object]] = []
        while idx < nt:
            kind, val = tokens[idx]
            if kind == "}":
                idx += 1
                break
            if kind != "str":
                idx += 1
                continue
            key = val
            idx += 1
            if idx >= nt:
                break
            nkind, nval = tokens[idx]
            if nkind == "{":
                idx += 1
                pairs.append((key, parse_block()))
            elif nkind == "str":
                idx += 1
                pairs.append((key, nval))
        return pairs

    top = parse_block()
    # Unwrap outer "guidedata" or "itembuilds" block
    if len(top) == 1 and isinstance(top[0][1], list):
        body = top[0][1]
    else:
        body = top

    def find_one(pairs: list, name: str):
        low = name.lower()
        for k, v in pairs:
            if k.lower() == low:
                return v
        return None

    title = str(find_one(body, "Title") or "")
    hero = str(find_one(body, "Hero") or "")
    version = str(find_one(body, "GameplayVersion") or "")
    role = str(find_one(body, "Role") or "")

    # Item sections
    sections: list[dict] = []
    item_build = find_one(body, "ItemBuild")
    items_node = find_one(item_build, "Items") if isinstance(item_build, list) else find_one(body, "Items")
    if isinstance(items_node, list):
        for sec_name, sec_body in items_node:
            if not isinstance(sec_body, list):
                continue
            raw_items: list[str] = []
            for k, v in sec_body:
                if k.lower() == "item" and isinstance(v, str):
                    clean = v.strip().removeprefix("item_")
                    if clean and clean not in raw_items:
                        raw_items.append(clean)
            if raw_items:
                sections.append({"title": sec_name, "items": raw_items})

    # Ability order
    skills: list[dict] = []
    ab_build = find_one(body, "AbilityBuild")
    ab_order = find_one(ab_build, "AbilityOrder") if isinstance(ab_build, list) else None
    if isinstance(ab_order, list):
        for lvl_s, ab_key in ab_order:
            if isinstance(ab_key, str) and lvl_s.isdigit():
                k = ab_key.strip()
                skills.append({
                    "level": int(lvl_s),
                    "key": "talent" if k.startswith("special_bonus_") else k,
                    "raw": k,
                })
        skills.sort(key=lambda x: x["level"])

    return {
        "title": title,
        "hero": hero,
        "version": version,
        "role": role,
        "sections": sections,
        "skills": skills,
    }


def _workshop_roots() -> list[Path]:
    roots: list[Path] = []
    dota = dota_paths.dota_path()
    if dota:
        # <Library>/steamapps/common/dota 2 beta -> <Library>/steamapps/workshop/content/570
        ws = dota.parent.parent / "workshop" / "content" / "570"
        if ws.is_dir():
            roots.append(ws)
    steam = dota_paths.steam_path()
    if steam:
        ws2 = steam / "steamapps" / "workshop" / "content" / "570"
        if ws2.is_dir() and ws2 not in roots:
            roots.append(ws2)
    return roots


def _resolve_guide_file(hero_key: str, account_id: int | None = None) -> tuple[Path | None, str | None, str | None]:
    """Return `(file_path, source_kind, spec_string)` for the hero's active Dota 2 guide."""
    steam = dota_paths.steam_path()
    acc = account_id or dota_paths.active_steam_user()
    if not acc:
        accs = dota_paths.steam_accounts()
        acc = next((a["account_id"] for a in accs if a.get("recent")), None) or (accs[0]["account_id"] if accs else None)

    sel = selected_guides(acc)
    spec = sel.get(hero_key.lower())

    if spec and spec.startswith("cloud:") and steam and acc:
        rel = spec.removeprefix("cloud:").strip().lstrip("/\\")
        remote = steam / "userdata" / str(acc) / "570" / "remote"
        p = (remote / rel).resolve()
        if p.is_relative_to((remote / "guides").resolve()) and p.suffix.lower() == ".build" and p.is_file():
            return p, "cloud", spec

    if spec and spec.startswith("workshop:"):
        wid = spec.removeprefix("workshop:").strip()
        if wid.isdigit():
            for ws in _workshop_roots():
                folder = ws / wid
                if folder.is_dir():
                    files = sorted(
                        [f for f in folder.iterdir() if f.is_file()],
                        key=lambda f: f.stat().st_mtime,
                        reverse=True,
                    )
                    if files:
                        return files[0], "workshop", spec

    # Fallback: user's newest custom cloud guide for this hero (if any)
    if steam and acc and not (spec and spec.startswith("plus:")):
        gdir = steam / "userdata" / str(acc) / "570" / "remote" / "guides"
        if gdir.is_dir():
            matches = sorted(
                gdir.glob(f"{hero_key.lower()}_*.build"),
                key=lambda f: f.stat().st_mtime,
                reverse=True,
            )
            if matches:
                return matches[0], "cloud", f"cloud: guides/{matches[0].name}"

    return None, None, spec


def _clean_section_title(title: str) -> str:
    known = {
        "#DOTA_Item_Build_Starting_Items": "Начальные",
        "#DOTA_Item_Build_Early_Game": "Ранняя игра",
        "#DOTA_Item_Build_Mid_Items": "Середина игры",
        "#DOTA_Item_Build_Core_Items": "Основные",
        "#DOTA_Item_Build_Late_Items": "Поздняя игра",
        "#DOTA_Item_Build_Luxury": "Ситуативные",
        "#DOTA_Item_Build_Other_Items": "Дополнительно",
    }
    return known.get(title, title.lstrip("#"))


def active_guide(hero_id: int, account_id: int | None = None) -> dict:
    """Return the user's active Dota 2 guide for `hero_id`, normalized for overlay & widgets."""
    try:
        h = constants.hero_by_id().get(hero_id)
    except OSError:
        return {"found": False}
    if not h:
        return {"found": False}
    hero_key = str(h.get("key") or "").lower()
    if not hero_key:
        return {"found": False}

    try:
        path, source, spec = _resolve_guide_file(hero_key, account_id)
    except OSError:
        return {"found": False}
    if not path:
        return {"found": False, "spec": spec}
    try:
        text = path.read_text(encoding="utf-8", errors="replace")
        mtime = path.stat().st_mtime
    except OSError:
        return {"found": False}

    parsed = parse_guide_text(text)
    try:
        items_db = constants._load("items")
    except OSError:
        items_db = {}

    def item_obj(k: str) -> dict | None:
        if k in constants.RETIRED_ITEMS:
            return None
        info = items_db.get(k)
        if not info:
            return None
        cost = int(info.get("cost") or 0)
        # Skip zero-cost neutral/meme items (like desolator_2) from purchase progression
        if cost <= 0:
            return None
        return {"key": k, "name": info.get("dname") or k, "cost": cost, "minute": None}

    sections_out: list[dict] = []
    boots: dict | None = None
    core: list[dict] = []
    order: list[dict] = []
    situational: list[dict] = []
    seen_core: set[str] = set()
    seen_order: set[str] = set()

    # Classify sections: prefer core/early/mid sections for main progression, luxury for situational
    for sec in parsed["sections"]:
        title_raw = sec["title"]
        title_clean = _clean_section_title(title_raw)
        valid_items = [obj for k in sec["items"] if (obj := item_obj(k)) is not None]
        if not valid_items:
            continue
        sections_out.append({"title": title_clean, "items": valid_items})

        is_start = bool(_START_RE.search(title_raw))
        is_lux = bool(_LUX_RE.search(title_raw))
        is_core = bool(_CORE_RE.search(title_raw))

        if is_lux:
            for obj in valid_items:
                if obj["key"] not in seen_core and all(x["key"] != obj["key"] for x in situational):
                    situational.append(obj)
            continue

        if is_start and not is_core:
            # Many mid guides put Bottle inside "Starting / Старт мид" even though it's bought at ~1:30-2:00 first
            for obj in valid_items:
                if obj["key"] == "bottle" and "bottle" not in seen_order:
                    seen_order.add("bottle")
                    order.append(obj)
                    if "bottle" not in seen_core:
                        seen_core.add("bottle")
                        core.append(obj)
            continue

        for obj in valid_items:
            k = obj["key"]
            if k in BOOTS_KEYS:
                if boots is None:
                    boots = obj
                if k not in seen_order:
                    seen_order.add(k)
                    order.append(obj)
                continue
            if k in CONSUMABLE_OR_TINY:
                continue
            if k not in seen_order:
                seen_order.add(k)
                order.append(obj)
            if k not in seen_core:
                seen_core.add(k)
                core.append(obj)

    # If guide used non-standard section titles and core is still empty, take non-consumable items from all sections
    if not core:
        for sec in sections_out:
            for obj in sec["items"]:
                k = obj["key"]
                if k in BOOTS_KEYS:
                    if boots is None:
                        boots = obj
                    if k not in seen_order:
                        seen_order.add(k)
                        order.append(obj)
                    continue
                if k in CONSUMABLE_OR_TINY or k in seen_core:
                    continue
                if k not in seen_order:
                    seen_order.add(k)
                    order.append(obj)
                seen_core.add(k)
                core.append(obj)

    # Ensure Bottle always precedes upgraded boots in progression even if a guide put Boots in a separate top block
    bottle_idx = next((i for i, x in enumerate(order) if x["key"] == "bottle"), None)
    if bottle_idx is not None and bottle_idx > 0:
        first_boot_idx = next((i for i, x in enumerate(order) if x["key"] in BOOTS_KEYS), None)
        if first_boot_idx is not None and bottle_idx > first_boot_idx:
            b_obj = order.pop(bottle_idx)
            order.insert(first_boot_idx, b_obj)

    # Cap core progression to 8 main slots so the overlay stays concise and readable
    extra_core = core[8:]
    core = core[:8]
    order = order[:9]
    for obj in reversed(extra_core):
        if all(x["key"] != obj["key"] for x in situational):
            situational.insert(0, obj)

    return {
        "found": bool(core or boots or parsed["skills"]),
        "source": source,
        "title": parsed["title"] or f"Гайд из Dota 2 ({h.get('name', hero_key)})",
        "version": parsed["version"] or None,
        "boots": boots,
        "core": core,
        "order": order,
        "situational": situational[:10],
        "sections": sections_out,
        "skills": parsed["skills"],
        "updated": mtime,
        "file": path.name,
    }
