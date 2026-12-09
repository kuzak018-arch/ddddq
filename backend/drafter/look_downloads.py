"""Persistent download & install history for «Оформление → Скачанное».

Tracks everything the user downloads or installs across «Оформление»:
- Dota2PornFxWeb VPK mods (`d2pfx`)
- Custom uploaded VPK/ZIP packs (`pack`)
- Menu backgrounds (`background`)
- Dota 2 fonts (`font`)
- GridStudio Workshop grids (`grid`), backgrounds (`workshop_bg`), and arts (`art`)

Stored in `data/look_downloads.json` (up to 200 newest entries), enriched on read with live
installed status from `game_mods.install.status()`.
"""

from __future__ import annotations

import json
import os
import threading
import time
import uuid
from pathlib import Path

from . import config

MAX_ITEMS = 200
_lock = threading.Lock()


def _store_path() -> Path:
    return config.DATA / "look_downloads.json"


def _load() -> list[dict]:
    p = _store_path()
    if not p.is_file():
        return []
    try:
        raw = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(raw, list):
            return [x for x in raw if isinstance(x, dict)]
    except (OSError, ValueError):
        pass
    return []


def _save(items: list[dict]) -> None:
    p = _store_path()
    p.parent.mkdir(parents=True, exist_ok=True)
    tmp = p.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(items[:MAX_ITEMS], ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, p)


def record(
    kind: str,
    name: str,
    *,
    ref_id: str = "",
    subtitle: str = "",
    author: str = "",
    size: int = 0,
    preview: str = "",
    url: str = "",
    pack_ids: list[str] | None = None,
) -> dict:
    """Record a downloaded/installed item, deduplicating by (kind, ref_id) or (kind, name)."""
    clean_name = (name or "").strip()[:160] or "Без названия"
    clean_ref = (ref_id or "").strip()[:120]
    now = int(time.time())
    with _lock:
        items = _load()
        existing = None
        for idx, it in enumerate(items):
            if it.get("kind") != kind:
                continue
            if clean_ref and it.get("ref_id") == clean_ref:
                existing = items.pop(idx)
                break
            if not clean_ref and it.get("name", "").lower() == clean_name.lower():
                existing = items.pop(idx)
                break

        entry = {
            "id": existing["id"] if existing and existing.get("id") else uuid.uuid4().hex[:12],
            "kind": kind,
            "ref_id": clean_ref or (existing.get("ref_id", "") if existing else ""),
            "name": clean_name,
            "subtitle": (subtitle or (existing.get("subtitle", "") if existing else "")).strip()[:160],
            "author": (author or (existing.get("author", "") if existing else "")).strip()[:100],
            "size": int(size or (existing.get("size", 0) if existing else 0)),
            "preview": (preview or (existing.get("preview", "") if existing else "")).strip()[:300],
            "url": (url or (existing.get("url", "") if existing else "")).strip()[:300],
            "pack_ids": list(pack_ids) if pack_ids is not None else list(existing.get("pack_ids", []) if existing else []),
            "ts": now,
            "count": int(existing.get("count", 0) if existing else 0) + 1,
        }
        items.insert(0, entry)
        _save(items)
        return entry


def list_entries(mod_status: dict | None = None) -> list[dict]:
    """Return saved downloads enriched with live `installed` & active `active_pack_ids` flags.
    Also backfills currently installed packs/background/font if not yet in history."""
    with _lock:
        items = _load()
        changed = False
        if mod_status:
            # Backfill currently installed packs/bg/font so user immediately sees existing installs
            known_pack_ids = {pid for it in items for pid in (it.get("pack_ids") or [])}
            for p in mod_status.get("packs") or []:
                pid = str(p.get("id") or "")
                if pid and pid not in known_pack_ids:
                    items.insert(0, {
                        "id": uuid.uuid4().hex[:12],
                        "kind": "pack",
                        "ref_id": pid,
                        "name": str(p.get("name") or pid)[:160],
                        "subtitle": f"{p.get('files', 0)} файлов",
                        "author": "",
                        "size": int(p.get("bytes") or 0),
                        "preview": "",
                        "url": "",
                        "pack_ids": [pid],
                        "ts": int(time.time()),
                        "count": 1,
                    })
                    known_pack_ids.add(pid)
                    changed = True
            bg = mod_status.get("background")
            if isinstance(bg, dict) and not any(it.get("kind") == "background" for it in items):
                info = bg.get("info") if isinstance(bg.get("info"), dict) else {}
                lbl = bg.get("label") or info.get("label") or "Фон меню Dota 2"
                items.insert(0, {
                    "id": uuid.uuid4().hex[:12],
                    "kind": "background",
                    "ref_id": "menu-bg",
                    "name": str(lbl)[:160],
                    "subtitle": "Установлен в игру",
                    "author": "",
                    "size": 0,
                    "preview": "",
                    "url": "",
                    "pack_ids": [],
                    "ts": int(time.time()),
                    "count": 1,
                })
                changed = True
            fnt = mod_status.get("fonts")
            has_fonts = bool(fnt)
            if has_fonts and not any(it.get("kind") == "font" for it in items):
                if isinstance(fnt, dict):
                    fname = str(fnt.get("font") or "Шрифт Dota 2")
                    fsub = ", ".join(fnt.get("families") or [])
                elif isinstance(fnt, list):
                    fname = "Шрифт Dota 2"
                    fsub = f"{len(fnt)} файлов"
                else:
                    fname, fsub = "Шрифт Dota 2", ""
                items.insert(0, {
                    "id": uuid.uuid4().hex[:12],
                    "kind": "font",
                    "ref_id": fname,
                    "name": fname[:160],
                    "subtitle": fsub[:160],
                    "author": "",
                    "size": 0,
                    "preview": "",
                    "url": "",
                    "pack_ids": [],
                    "ts": int(time.time()),
                    "count": 1,
                })
                changed = True
            if changed:
                _save(items)

        active_packs = {str(p.get("id")): p for p in (mod_status or {}).get("packs") or [] if isinstance(p, dict) and p.get("id") and p.get("intact") is not False}
        bg_active = bool((mod_status or {}).get("background")) and mod_status.get("background_intact") is not False
        font_active = bool((mod_status or {}).get("fonts")) and mod_status.get("fonts_intact") is not False
        first_font_id = next((it.get("id") for it in items if it.get("kind") == "font"), None)

        enriched = []
        for it in items:
            kind = it.get("kind")
            pids = [pid for pid in (it.get("pack_ids") or []) if pid in active_packs]
            installed = False
            if kind in ("d2pfx", "pack"):
                installed = bool(pids)
            elif kind == "background":
                installed = bg_active
            elif kind == "font":
                installed = font_active and it.get("id") == first_font_id
            enriched.append({**it, "installed": installed, "active_pack_ids": pids})
        return enriched


def remove_entry(entry_id: str) -> bool:
    with _lock:
        items = _load()
        nxt = [x for x in items if x.get("id") != entry_id]
        if len(nxt) == len(items):
            return False
        _save(nxt)
        return True


def clear_entries() -> int:
    with _lock:
        items = _load()
        _save([])
        return len(items)
