"""1-click VPK / appearance mod profiles: snapshot the currently installed VPK packs,
menu background, and fonts as a named preset and switch between presets cleanly."""

from __future__ import annotations

import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path

from . import install as gm

_SAFE_PROFILE_ID = re.compile(r"^[0-9a-f]{8,16}$")


def profiles_dir() -> Path:
    return gm.root() / "profiles"


def _index_path() -> Path:
    return profiles_dir() / "index.json"


def _load_index() -> list[dict]:
    try:
        data = json.loads(_index_path().read_text(encoding="utf-8"))
        if isinstance(data, list):
            return data
    except (OSError, ValueError):
        pass
    return []


def _save_index(items: list[dict]) -> None:
    profiles_dir().mkdir(parents=True, exist_ok=True)
    tmp = _index_path().with_suffix(".tmp")
    tmp.write_text(json.dumps(items, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, _index_path())


def list_profiles() -> list[dict]:
    out: list[dict] = []
    for p in _load_index():
        pdir = profiles_dir() / str(p.get("id") or "")
        if not pdir.is_dir():
            continue
        out.append({
            "id": p["id"],
            "name": p["name"],
            "created": p.get("created", 0),
            "packs": [x.get("name", "") for x in p.get("packs") or []],
            "pack_count": len(p.get("packs") or []),
            "has_background": bool(p.get("background")),
            "has_fonts": bool(p.get("fonts")),
            "bytes": int(p.get("bytes") or 0),
        })
    return sorted(out, key=lambda x: -x["created"])


def save_profile(name: str) -> dict:
    """Snapshot all currently installed mods (VPK packs, background, fonts) into a named profile."""
    clean = name.strip()[:60]
    if not clean:
        raise gm.ModError("введи название профиля")
    m = gm.manifest()
    if not m.get("packs") and not m.get("background") and not m.get("fonts"):
        raise gm.ModError("сейчас не установлено ни одного мода (VPK, фона или шрифта), чтобы сохранить профиль")

    pid = uuid.uuid4().hex[:12]
    pdir = profiles_dir() / pid
    pdir.mkdir(parents=True, exist_ok=True)
    total_bytes = 0
    saved_packs: list[dict] = []
    saved_bg = None
    saved_fonts: dict[str, str] = {}
    font_info = m.get("font_info") or {"label": "Шрифт из профиля"}

    try:
        # 1. Copy VPK packs (normal & terrain maps)
        if m.get("packs"):
            pk_dir = pdir / "packs"
            pk_dir.mkdir(parents=True, exist_ok=True)
            for idx, entry in enumerate(m["packs"]):
                src = Path(entry["path"])
                if not src.is_file():
                    continue
                fname = f"{idx:02d}_{entry['id']}.vpk"
                dst = pk_dir / fname
                shutil.copyfile(src, dst)
                total_bytes += dst.stat().st_size
                saved_packs.append({
                    "name": entry.get("name") or src.name,
                    "file": fname,
                    "kind": entry.get("kind"),
                    "map_name": entry.get("map_name"),
                })

        # 2. Copy menu background VPK
        bg = m.get("background")
        if bg and Path(bg["path"]).is_file():
            dst = pdir / "background.vpk"
            shutil.copyfile(Path(bg["path"]), dst)
            total_bytes += dst.stat().st_size
            saved_bg = {k: v for k, v in bg.items() if k not in ("path", "sha256", "bytes", "language", "time")}

        # 3. Copy custom fonts
        if m.get("fonts"):
            dota = gm._dota()
            fdir = gm._fonts_dir(dota)
            sfdir = pdir / "fonts"
            sfdir.mkdir(parents=True, exist_ok=True)
            for fname, sha in m["fonts"].items():
                src = fdir / fname
                if src.is_file():
                    dst = sfdir / fname
                    shutil.copyfile(src, dst)
                    total_bytes += dst.stat().st_size
                    saved_fonts[fname] = sha
    except Exception:
        shutil.rmtree(pdir, ignore_errors=True)
        raise

    record = {
        "id": pid,
        "name": clean,
        "created": time.time(),
        "packs": saved_packs,
        "background": saved_bg,
        "fonts": saved_fonts,
        "font_info": font_info,
        "bytes": total_bytes,
    }
    items = _load_index()
    items.append(record)
    _save_index(items)
    return {
        "id": pid,
        "name": clean,
        "pack_count": len(saved_packs),
        "has_background": bool(saved_bg),
        "has_fonts": bool(saved_fonts),
        "bytes": total_bytes,
    }


def apply_profile(profile_id: str, account_id: int | None) -> dict:
    """Replace active Dota 2 mods with a saved profile in one atomic workflow."""
    if not _SAFE_PROFILE_ID.match(profile_id):
        raise gm.ModError("некорректный идентификатор профиля")
    gm._require_not_safe_mode()
    gm._closed()
    items = _load_index()
    rec = next((p for p in items if p.get("id") == profile_id), None)
    if not rec:
        raise gm.ModError("профиль не найден")
    pdir = profiles_dir() / profile_id
    if not pdir.is_dir():
        raise gm.ModError("файлы профиля не найдены на диске")

    # Clear current active mods cleanly first so profiles never mix
    gm.remove_all()

    applied = {"packs": 0, "background": False, "fonts": False}
    errors: list[str] = []

    if rec.get("background") is not None and (pdir / "background.vpk").is_file():
        try:
            gm.install_background(account_id, (pdir / "background.vpk").read_bytes(), rec.get("background") or {})
            applied["background"] = True
        except (gm.ModError, OSError) as e:
            errors.append(f"Фон: {e}")

    if rec.get("fonts"):
        sfdir = pdir / "fonts"
        try:
            blobs = {fname: (sfdir / fname).read_bytes() for fname in rec["fonts"] if (sfdir / fname).is_file()}
            if blobs:
                gm.install_fonts(blobs, rec.get("font_info") or {"label": rec["name"]})
                applied["fonts"] = True
        except (gm.ModError, OSError) as e:
            errors.append(f"Шрифт: {e}")

    pk_dir = pdir / "packs"
    for p in rec.get("packs") or []:
        pf = pk_dir / p["file"]
        if not pf.is_file():
            continue
        hint = f"maps/{p['map_name']}" if p.get("kind") == "map" and p.get("map_name") else ""
        try:
            gm.install_pack(account_id, pf, p["name"], source_hint=hint)
            applied["packs"] += 1
        except (gm.ModError, OSError) as e:
            errors.append(f"{p['name']}: {e}")

    return {"id": profile_id, "name": rec["name"], "applied": applied, "errors": errors}


def delete_profile(profile_id: str) -> bool:
    if not _SAFE_PROFILE_ID.match(profile_id):
        raise gm.ModError("некорректный идентификатор профиля")
    items = _load_index()
    kept = [p for p in items if p.get("id") != profile_id]
    if len(kept) == len(items):
        return False
    _save_index(kept)
    shutil.rmtree(profiles_dir() / profile_id, ignore_errors=True)
    return True
