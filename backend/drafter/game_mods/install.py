"""Putting the menu background and the fonts into Dota, and taking them out again.

Safety, enforced here and not only in the UI:
  * nothing is written while dota2.exe runs (it holds its files and would show a broken menu);
  * the background is one VPK of ours in game/dota_<voice language>/ — Dota mounts that folder's
    pak*_dir.vpk over its own files — so no file of the game is changed; a file of someone else's at
    our name is moved to our backup folder first and put back on removal;
  * fonts can only replace Valve's files in game/dota/panorama/fonts (fontconfig reads loose files,
    not packs): each original is copied once to our backup folder before it is overwritten, and
    «Убрать всё» copies them back (Steam's «Проверить целостность» restores them as well);
  * the user's own VPK packs («Свои VPK») go the same way as the background: each into a free
    pakNN_dir.vpk of the voice language folder, never over an existing file; only packs whose data
    is inside the _dir file are taken (a multi-part pak01_000.vpk… pack would be missing its parts);
  * Dota's settings are never changed: the voice language is only read (boot.vcfg, launch options).
Everything we wrote is listed in data/game_mods/manifest.json with its SHA-256.
Installation steps follow GridStudio's tested installer (scripts/installer.mjs,
https://github.com/linsisss/dota2-grid-toolkit, GPL-3.0-only).
"""

from __future__ import annotations

import functools
import hashlib
import json
import mmap
import os
import re
import shutil
import tempfile
import threading
import time
from pathlib import Path

from .. import config, dota_paths, hero_grid, kv

PAK_NAME = "pak02_dir.vpk"  # the number GridStudio tested; another one is taken if pak02 is someone else's
FONT_CACHE = "fontconfig"   # %TEMP%\fontconfig: fontconfig's cache, stale after a font change
DEFAULT_LANGUAGE = "english"
# Official Dota 2 languages that Source 2 mounts (dota_english is never mounted; custom names like
# dota_123 or dota_tempcontent stopped mounting after Valve's 2025/2026 Source 2 language changes).
DOTA_MOUNTABLE_LANGUAGES = frozenset({
    "brazilian", "bulgarian", "czech", "danish", "dutch", "finnish", "french", "german", "greek",
    "hungarian", "italian", "japanese", "koreana", "latam", "norwegian", "polish", "portuguese",
    "romanian", "russian", "schinese", "spanish", "swedish", "tchinese", "thai", "turkish",
    "ukrainian", "vietnamese",
})
PRIORITY_CATEGORIES = frozenset({"terrains", "trees", "river", "shaders", "herofx", "ranged-attack", "hero-items"})


class ModError(Exception):
    """Something the user can act on; shown as it is."""


# one change at a time: every install/remove reads the manifest, writes files, saves the manifest —
# two at once (a big VPK still copying and «Убрать всё») would lose one's record, and its file
# would stay in Dota's folder unaccounted for
_lock = threading.RLock()


def _locked(fn):
    @functools.wraps(fn)
    def wrapper(*a, **kw):
        with _lock:
            return fn(*a, **kw)
    return wrapper


def root() -> Path:
    return config.DATA / "game_mods"


def backup_dir() -> Path:
    return root() / "backup"


def stash_dir() -> Path:
    """Where active mods are safely parked outside Dota while Safe Mode is enabled."""
    return root() / "stashed"


def _manifest_path() -> Path:
    return root() / "manifest.json"


def manifest() -> dict:
    try:
        m = json.loads(_manifest_path().read_text(encoding="utf-8"))
        if isinstance(m, dict):
            m.setdefault("background", None)
            m.setdefault("fonts", {})
            m.setdefault("packs", [])
            m.setdefault("cursor", None)
            m.setdefault("safe_mode", False)
            return m
    except (OSError, ValueError):
        pass
    return {"background": None, "fonts": {}, "packs": [], "cursor": None, "safe_mode": False}


def is_safe_mode() -> bool:
    return bool(manifest().get("safe_mode"))


def _require_not_safe_mode() -> None:
    if is_safe_mode():
        raise ModError(
            "Включён СЕЙВ-режим: фон меню, кастомные шрифты и VPK заблокированы, чтобы файлы Dota 2 оставались чистыми. "
            "Сначала выключи СЕЙВ-режим в «Оформлении»."
        )


def _save_manifest(m: dict) -> None:
    root().mkdir(parents=True, exist_ok=True)
    tmp = _manifest_path().with_suffix(".tmp")
    tmp.write_text(json.dumps(m, ensure_ascii=False, indent=1), encoding="utf-8")
    os.replace(tmp, _manifest_path())


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


_sha_cache: dict[str, tuple[int, int, str]] = {}


def _file_sha(path: Path) -> str | None:
    """SHA-256 of a file, read in pieces and remembered by size and time (the status is asked for
    every few seconds and a pack can be a gigabyte)."""
    try:
        st = path.stat()
        hit = _sha_cache.get(str(path))
        if hit and hit[0] == st.st_size and hit[1] == st.st_mtime_ns:
            return hit[2]
        h = hashlib.sha256()
        with path.open("rb") as f:
            while chunk := f.read(1 << 20):
                h.update(chunk)
        _sha_cache[str(path)] = (st.st_size, st.st_mtime_ns, h.hexdigest())
        return h.hexdigest()
    except OSError:
        return None


# ---------- where things are -------------------------------------------------------------------

def _read_launch_options(account_id: int | None) -> str:
    """Read raw Steam LaunchOptions string for Dota 2 (app 570)."""
    steam = dota_paths.steam_path()
    if not steam:
        return ""
    acc = account_id or dota_paths.active_steam_user()
    if not acc:
        return ""
    cfg = steam / "userdata" / str(acc) / "config" / "localconfig.vdf"
    if not cfg.exists():
        return ""
    try:
        node = kv.loads(cfg.read_text(encoding="utf-8", errors="replace"))
        for key in ("userlocalconfigstore", "software", "valve", "steam", "apps", "570"):
            node = _child(node, key)
        return str(_child(node, "launchoptions") or "")
    except Exception:  # a broken localconfig.vdf must not stop the rest
        return ""


def _read_launch_language(account_id: int | None) -> str | None:
    """Read Steam `-language <val>` launch option for `account_id` (falling back to the active Steam user)."""
    options = _read_launch_options(account_id)
    if not options:
        return None
    m = re.search(r"-language\s+([A-Za-z0-9_]+)", options)
    return m.group(1).lower() if m else None


def launch_language_warning(account_id: int | None) -> str | None:
    """Warn if Steam Launch Options carry a broken `-language` value or `-map dota` before `-language`."""
    options = _read_launch_options(account_id)
    if not options:
        return None
    m = re.search(r"-language\s+([A-Za-z0-9_]+)", options)
    if not m:
        return None
    forced = m.group(1).lower()
    if forced == DEFAULT_LANGUAGE:
        return (
            "В параметрах запуска Steam стоит «-language english»: Dota 2 не читает папку dota_english, "
            "поэтому VPK и ландшафты не будут работать. Поставь «-language russian» или убери этот флаг."
        )
    if forced not in DOTA_MOUNTABLE_LANGUAGES:
        return (
            f"В параметрах запуска Steam стоит устаревший флаг «-language {forced}»: Dota 2 больше не монтирует "
            f"папку dota_{forced}. Замени его в Steam на «-language russian» (или язык озвучки Доты)."
        )
    # `-map dota` before `-language <lang>` can preload Valve's stock map before the language mount applies.
    m_map = re.search(r"-map\s+dota\b", options, re.I)
    if m_map and m_map.start() < m.start():
        return (
            f"В параметрах запуска Steam «-map dota» стоит раньше «-language {forced}» — игра может предзагружать "
            f"стандартную карту до подключения ландшафта. Перенеси «-language {forced}» в самое начало параметров запуска "
            f"(или убери «-map dota»)."
        )
    return None


def voice_language(dota: Path, account_id: int | None) -> tuple[str, str]:
    """(language, where it was read). A valid Steam `-language` launch option wins over boot.vcfg."""
    forced = _read_launch_language(account_id)
    if forced and forced in DOTA_MOUNTABLE_LANGUAGES:
        return forced, "параметры запуска Steam (-language)"
    boot = dota / "game" / "dota" / "cfg" / "boot.vcfg"
    try:
        m = re.search(r'"AudioLanguage"\s+"([^"]*)"', boot.read_text(encoding="utf-8", errors="replace"))
        if m and m.group(1).strip():
            return m.group(1).strip().lower(), "настройки Доты (boot.vcfg)"
    except OSError:
        pass
    return DEFAULT_LANGUAGE, "по умолчанию"


def _child(node, key: str):
    """A KeyValues child by name, any letter case (Steam writes both «apps» and «Apps»)."""
    if not isinstance(node, dict):
        return {}
    return next((v for k, v in node.items() if k.lower() == key), {})


def _dota() -> Path:
    dota = dota_paths.dota_path()
    if dota is None:
        raise ModError("не нашёл Dota 2 в библиотеках Steam")
    return dota


def _closed() -> None:
    if hero_grid.dota_running():
        raise ModError("Дота запущена: закрой её полностью (в том числе из трея Steam) и повтори")


def _language_dir(dota: Path, language: str) -> Path:
    return dota / "game" / f"dota_{language}"


def _fonts_dir(dota: Path) -> Path:
    return dota / "game" / "dota" / "panorama" / "fonts"


def _cursor_dir(dota: Path) -> Path:
    return dota / "game" / "dota" / "resource" / "cursor"


def _free_pak_for_category(folder: Path, category: str, is_terrain: bool) -> Path:
    """Two-zone slot order matching Source 2's lower-number-wins priority:
      - terrains & environment/FX categories (`PRIORITY_CATEGORIES`) -> pak03..pak29 (fallback 30..99);
      - normal catalog mods (heroes, creeps, HUDs, audio...) -> pak30..pak99 (fallback 03..29);
      - uncategorized manual uploads -> pak03..pak99 (preserves legacy numbering)."""
    cat = (category or "").lower()
    if is_terrain or cat in PRIORITY_CATEGORIES or not cat:
        return _free_pak(folder, 3)
    for n in range(30, 100):
        p = folder / f"pak{n:02d}_dir.vpk"
        if not p.exists():
            return p
    return _free_pak(folder, 3)


def _pick_pak(folder: Path, m: dict) -> Path:
    """Our earlier pack's name, else pak02 if free, else the first free number from 03."""
    old = m.get("background") or {}
    ours = old.get("path")
    if ours and Path(ours).parent == folder and (not Path(ours).exists() or _file_sha(Path(ours)) == old.get("sha256")):
        taken = {p["path"] for p in m.get("packs", [])}
        if ours not in taken:
            return Path(ours)
    first = folder / PAK_NAME
    if not first.exists():
        return first
    return _free_pak(folder)


def _free_pak(folder: Path, start: int = 3) -> Path:
    for n in range(start, 100):
        p = folder / f"pak{n:02d}_dir.vpk"
        if not p.exists():
            return p
    raise ModError("в папке языка нет свободного номера pakNN_dir.vpk")


def _scan_other_packs_all(dota: Path, ours: set[str | None]) -> list[dict]:
    """Scan all game/dota_* language folders for non-Valve pak*_dir.vpk and maps/*.vpk files not owned by us."""
    game = dota / "game"
    if not game.is_dir():
        return []
    found = []
    for folder in sorted(game.glob("dota_*")):
        if not folder.is_dir() or folder.name in ("dota_addons", "dota_core", "dota_lv"):
            continue
        for p in sorted(folder.glob("pak*_dir.vpk")):
            if p.name == "pak01_dir.vpk" or str(p) in ours:
                continue
            found.append({"folder": folder.name, "name": p.name, "path": str(p)})
        maps_dir = folder / "maps"
        if maps_dir.is_dir():
            for p in sorted(maps_dir.glob("*.vpk")):
                if str(p) in ours:
                    continue
                found.append({"folder": folder.name, "name": f"maps/{p.name}", "path": str(p)})
    return found


def status(account_id: int | None) -> dict:
    m = manifest()
    stashed = m.get("stashed") or {}
    stashed_summary = {
        "background": stashed.get("background") is not None and (stash_dir() / "background.vpk").is_file(),
        "fonts": len(stashed.get("fonts") or {}),
        "packs": len(stashed.get("packs") or []),
        "cursor": bool(stashed.get("cursor")),
    }
    out: dict = {"dota": None, "running": None, "language": None, "language_source": None, "folder": None,
                 "usable": False, "launch_language_warning": None, "other_packs": [], "all_other_packs": [],
                 "background": m.get("background"), "fonts": sorted(m.get("fonts", {})), "packs": [],
                 "cursor": m.get("cursor"), "cursor_intact": None,
                 "fonts_intact": None, "background_intact": None, "menu_client": None,
                 "safe_mode": bool(m.get("safe_mode")), "safe_mode_since": m.get("safe_mode_since"),
                 "stashed": stashed_summary, "dota_clean": False, "error": None}
    try:
        from .menu import valve_meta
        meta = valve_meta()
        out["menu_client"] = f"{meta.get('client')} от {meta.get('date')}"
    except (OSError, ValueError):
        pass
    dota = dota_paths.dota_path()
    if dota is None:
        out["error"] = "не нашёл Dota 2 в библиотеках Steam"
        return out
    out["dota"] = str(dota)
    try:
        out["running"] = hero_grid.dota_running()
    except hero_grid.GridError as e:
        out["error"] = str(e)
    language, source = voice_language(dota, account_id)
    folder = _language_dir(dota, language)
    out.update(
        language=language,
        language_source=source,
        folder=str(folder),
        usable=language != DEFAULT_LANGUAGE,
        launch_language_warning=launch_language_warning(account_id),
    )
    ours = {(m.get("background") or {}).get("path")} | {p["path"] for p in m.get("packs", [])}
    if folder.is_dir():
        out["other_packs"] = sorted(p.name for p in folder.glob("pak*_dir.vpk") if str(p) not in ours and p.name != "pak01_dir.vpk")
    all_other = _scan_other_packs_all(dota, ours)
    out["all_other_packs"] = all_other
    out["packs"] = [{**p, "intact": _file_sha(Path(p["path"])) == p["sha256"]} for p in m.get("packs", [])]
    if m.get("background"):
        out["background_intact"] = _file_sha(Path(m["background"]["path"])) == m["background"]["sha256"]
    if m.get("fonts"):
        fonts = _fonts_dir(dota)
        out["fonts_intact"] = all(_file_sha(fonts / name) == sha for name, sha in m["fonts"].items())
    if m.get("cursor"):
        cdir = _cursor_dir(dota)
        cfiles = (m["cursor"] or {}).get("files") or {}
        out["cursor_intact"] = bool(cfiles) and all(_file_sha(cdir / name) == sha for name, sha in cfiles.items())
    out["dota_clean"] = (
        (not m.get("background"))
        and (not m.get("fonts"))
        and (not m.get("packs"))
        and (not m.get("cursor"))
        and (not all_other)
    )
    return out


# ---------- background -------------------------------------------------------------------------

@_locked
def install_background(account_id: int | None, pack: bytes, info: dict) -> dict:
    _require_not_safe_mode()
    dota = _dota()
    _closed()
    language, _ = voice_language(dota, account_id)
    if language == DEFAULT_LANGUAGE:
        raise ModError("язык озвучки — английский: Дота не читает папку dota_english. Поставь в Доте другой язык озвучки "
                       "(Настройки → Звук → Язык озвучки) и повтори")
    folder = _language_dir(dota, language)
    folder.mkdir(parents=True, exist_ok=True)
    m = manifest()
    old = m.get("background")
    target = _pick_pak(folder, m)
    # a file at our name that is not ours goes to our backup first
    if target.exists() and not (old and str(target) == old["path"]):
        backup_dir().mkdir(parents=True, exist_ok=True)
        saved = backup_dir() / f"{target.parent.name}__{target.name}"
        if not saved.exists():
            shutil.copy2(target, saved)
    # our earlier pack in another language folder goes away
    if old and Path(old["path"]) != target:
        _remove_background_file(old)
    tmp = target.with_name(target.name + ".drafter-tmp")
    tmp.write_bytes(pack)
    os.replace(tmp, target)
    if _file_sha(target) != sha256(pack):
        target.unlink(missing_ok=True)
        raise ModError("файл фона записался с ошибкой: убрал его, попробуй ещё раз")
    m["background"] = {"path": str(target), "sha256": sha256(pack), "bytes": len(pack), "language": language,
                       "time": time.time(), **info}
    _save_manifest(m)
    return {"path": str(target), "language": language, "bytes": len(pack)}


def _remove_background_file(entry: dict) -> None:
    path = Path(entry["path"])
    if path.exists() and _file_sha(path) == entry["sha256"]:
        path.unlink()
    saved = backup_dir() / f"{path.parent.name}__{path.name}"
    if saved.exists() and not path.exists():
        shutil.move(str(saved), path)


@_locked
def remove_background() -> bool:
    _closed()
    m = manifest()
    if not m.get("background"):
        return False
    _remove_background_file(m["background"])
    m["background"] = None
    _save_manifest(m)
    return True


# ---------- fonts ------------------------------------------------------------------------------

def _clear_font_cache() -> None:
    cache = Path(os.environ.get("TEMP") or tempfile.gettempdir()) / FONT_CACHE
    shutil.rmtree(cache, ignore_errors=True)


@_locked
def install_fonts(files: dict[str, bytes], info: dict) -> dict:
    """files: {Valve's file name (radiance-regular.otf …): data}."""
    _require_not_safe_mode()
    from .fonts import DOTA_FONT_FILES
    if not files or any(name not in DOTA_FONT_FILES for name in files):
        raise ModError("неверный набор файлов шрифта")
    dota = _dota()
    _closed()
    fonts = _fonts_dir(dota)
    if not fonts.is_dir():
        raise ModError("не нашёл папку шрифтов Доты (game/dota/panorama/fonts)")
    m = manifest()
    ours: dict[str, str] = m.get("fonts", {})
    saved_dir = backup_dir() / "fonts"
    saved_dir.mkdir(parents=True, exist_ok=True)
    # Valve's originals once, before anything of ours is written over them
    for name in files:
        target, saved = fonts / name, saved_dir / name
        if target.exists() and not saved.exists() and _file_sha(target) != ours.get(name):
            shutil.copy2(target, saved)
    # files of ours that are not in the new set get Valve's back
    for name in [n for n in ours if n not in files]:
        _restore_font(fonts, name, ours[name])
        ours.pop(name)
    for name, data in files.items():
        tmp = fonts / (name + ".drafter-tmp")
        tmp.write_bytes(data)
        os.replace(tmp, fonts / name)
        ours[name] = sha256(data)
        m["fonts"] = ours
        _save_manifest(m)  # each file as it lands: a failure half-way still leaves «Убрать всё» able to undo it
    m["fonts"] = ours
    m["font_info"] = {**info, "time": time.time()}
    _save_manifest(m)
    _clear_font_cache()
    return {"files": len(files), "folder": str(fonts)}


def _restore_font(fonts: Path, name: str, sha: str) -> None:
    saved = backup_dir() / "fonts" / name
    target = fonts / name
    if saved.exists():
        shutil.copy2(saved, target)
        # the copy goes once it is back: the next install copies Valve's file of that day
        # (a game update may have changed it), not an older one kept from before
        saved.unlink()
    elif target.exists() and _file_sha(target) == sha:
        target.unlink()  # there was no such file of Valve's


@_locked
def remove_fonts() -> bool:
    _closed()
    m = manifest()
    if not m.get("fonts"):
        return False
    fonts = _fonts_dir(_dota())
    for name, sha in m["fonts"].items():
        _restore_font(fonts, name, sha)
    m["fonts"] = {}
    m.pop("font_info", None)
    _save_manifest(m)
    _clear_font_cache()
    return True


# ---------- the user's own packs ---------------------------------------------------------------

PACK_MAX = 1_500_000_000


def check_pack(blob) -> dict:
    """What is in a pack of the user's; ModError when Dota could not use it as one file."""
    from .vpk import vpk_entries
    try:
        version, entries = vpk_entries(blob)
    except ValueError as e:
        raise ModError(str(e)) from e
    if not entries:
        raise ModError("в VPK нет ни одного файла")
    split = [p for p, archive, size in entries if archive != 0x7FFF and size]
    if split:
        raise ModError("это многотомный VPK (данные в файлах _000.vpk, _001.vpk…): нужен один файл _dir.vpk, "
                       "в котором лежат все данные")
    top = sorted({p.split("/", 1)[0] for p, _, _ in entries})
    return {"version": version, "files": len(entries), "top": top[:12], "paths": [p for p, _, _ in entries]}


def _pack_paths(path: Path) -> set[str]:
    """The files a pack in the folder changes (its directory only: the file is mapped, not read)."""
    from .vpk import vpk_entries
    try:
        with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
            return {p for p, _, _ in vpk_entries(mm)[1]}
    except (OSError, ValueError):
        return set()


_MAP_VMAP_RE = re.compile(r"^maps/([a-z0-9_]+)\.vmap_c$", re.I)
_MAP_WORLD_RE = re.compile(r"^maps/([a-z0-9_]+)/world\.vwrld_c$", re.I)
_MAPS_HINT_RE = re.compile(r"(?:^|/)maps/([a-z0-9_]+\.vpk)$", re.I)
_TERRAIN_MAT_MARKERS = (
    "materials/blends/mod_radiant_",
    "materials/blends/mod_dire_",
    "darkness/darkness_materials_map/",
    "maps/cavern_assets/materials/",
)


def _is_os_junk(filename: str) -> bool:
    parts = [p.lower() for p in filename.replace("\\", "/").split("/") if p]
    return any(p == "__macosx" or p.startswith("._") or p in (".ds_store", "thumbs.db", "desktop.ini") for p in parts)


def _detect_map_vpk(paths: list[str], source_hint: str = "") -> str | None:
    """Detect Source 2 whole-map terrain VPKs (e.g. `maps/dota.vpk` containing `maps/dota.vmap_c`
    or `maps/dota/world.vwrld_c`).

    Dota 2 only loads whole-map replacements from `game/dota_<language>/maps/<map>.vpk`, NOT from
    `pakNN_dir.vpk`. Returns the target map filename (e.g. `"dota.vpk"`) or `None` for normal packs.
    """
    hint_norm = source_hint.replace("\\", "/").strip().lower()
    m_hint = _MAPS_HINT_RE.search(hint_norm)
    if m_hint:
        return m_hint.group(1).lower()
    for p in paths:
        norm = p.replace("\\", "/")
        m = _MAP_VMAP_RE.match(norm) or _MAP_WORLD_RE.match(norm)
        if m:
            return f"{m.group(1).lower()}.vpk"
    if Path(hint_norm).name == "dota.vpk" and any(p.replace("\\", "/").lower().startswith("maps/dota/") for p in paths):
        return "dota.vpk"
    return None


def _is_custom_terrain_pack(paths: list[str], category: str = "") -> bool:
    """True for material/texture terrain overrides like DarkPoly, LowPoly, Dark Terrain Minify."""
    if category.lower() == "terrains":
        return True
    lows = [p.replace("\\", "/").lower() for p in paths]
    return any(any(p.startswith(marker) for marker in _TERRAIN_MAT_MARKERS) for p in lows)


def _is_entry_terrain(entry: dict) -> bool:
    return bool(entry.get("is_terrain")) or entry.get("kind") in ("map", "terrain") or entry.get("category") == "terrains"


def _check_map_stale(dota: Path, map_name: str, archive_mtime: float | None) -> bool:
    """True when Valve updated `game/dota/maps/<map>.vpk` more than 24h after the terrain was built."""
    if not archive_mtime:
        return False
    game_map = dota / "game" / "dota" / "maps" / map_name
    try:
        return game_map.is_file() and (game_map.stat().st_mtime - archive_mtime) > 86_400
    except OSError:
        return False


@_locked
def install_pack(
    account_id: int | None,
    data: bytes | Path,
    name: str,
    *,
    source_hint: str = "",
    category: str = "",
    archive_mtime: float | None = None,
) -> dict:
    """Puts a VPK of the user's into the voice language folder:
      - Whole-map terrains (`maps/dota.vpk`, `maps/dota.vmap_c`, `maps/dota/world.vwrld_c`) ->
        `game/dota_<lang>/maps/<map>.vpk` (where Source 2 mounts map overrides cleanly);
      - Custom material terrains (`DarkPoly`, `LowPoly`, `Dark Terrain Minify`, …) -> priority
        `game/dota_<lang>/pakNN_dir.vpk` (automatically replacing any previous managed terrain so
        lower pak numbers or old `maps/dota.vpk` never silently shadow the new terrain);
      - Normal asset/skin/shader mods -> free `game/dota_<lang>/pakNN_dir.vpk`."""
    _require_not_safe_mode()
    src = Path(data) if isinstance(data, (str, Path)) else None
    size = src.stat().st_size if src else len(data)
    if size > PACK_MAX:
        raise ModError("VPK больше 1,5 ГБ")
    if size < 12:
        raise ModError("файл слишком короткий для VPK")
    if src:
        with src.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as mm:
            info = check_pack(mm)
        sha = _file_sha(src)
    else:
        info = check_pack(data)
        sha = sha256(data)
    dota = _dota()
    _closed()
    language, _ = voice_language(dota, account_id)
    if language == DEFAULT_LANGUAGE:
        raise ModError("язык озвучки — английский: Дота не читает папку dota_english. Поставь в Доте другой язык озвучки "
                       "(Настройки → Звук → Язык озвучки) и повтори")
    folder = _language_dir(dota, language)
    folder.mkdir(parents=True, exist_ok=True)
    m = manifest()
    if any(p["sha256"] == sha and _file_sha(Path(p["path"])) == sha for p in m.get("packs", [])):
        raise ModError("этот VPK уже установлен")

    map_name = _detect_map_vpk(info["paths"], source_hint or name)
    is_terrain = bool(map_name) or _is_custom_terrain_pack(info["paths"], category)
    mine = set(info["paths"])
    overlaps = []
    replaced_ids: set[str] = set()
    replaced_names: list[str] = []

    # Installing any terrain replaces previously managed terrains (both maps/dota.vpk and custom
    # material terrains) so an older pakNN or maps/dota.vpk never silently hides the new terrain.
    if is_terrain:
        for prev in list(m.get("packs", [])):
            if _is_entry_terrain(prev):
                prev_path = Path(prev["path"])
                # For a new map replacing the exact same map path, we overwrite in place below;
                # any other path (e.g. an old pakNN terrain or old maps/dota.vpk) is removed first.
                if not (map_name and prev_path == folder / "maps" / map_name):
                    _remove_pack_file(prev)
                replaced_ids.add(prev["id"])
                replaced_names.append(prev["name"])

    if map_name:
        maps_dir = folder / "maps"
        maps_dir.mkdir(parents=True, exist_ok=True)
        target = maps_dir / map_name
        prev_managed = [p for p in m.get("packs", []) if Path(p["path"]) == target]
        for p in prev_managed:
            replaced_ids.add(p["id"])
            if p["name"] not in replaced_names:
                replaced_names.append(p["name"])
        if target.exists() and not prev_managed:
            backup_dir().mkdir(parents=True, exist_ok=True)
            saved = backup_dir() / f"{folder.name}__maps__{map_name}"
            if not saved.exists():
                shutil.copy2(target, saved)
    else:
        # Priority mods & custom terrains grab pak03..29; normal catalog mods grab pak30..99.
        target = _free_pak_for_category(folder, category, is_terrain)
        # which files another pack in the folder also changes: Dota uses one of them, not both
        for other in sorted(folder.glob("pak*_dir.vpk")):
            if other.name == "pak01_dir.vpk":
                continue  # Valve's own pack of the language (voices)
            common = mine & _pack_paths(other)
            if common:
                overlaps.append({"pack": other.name, "files": len(common), "example": sorted(common)[0]})

    tmp = target.with_name(target.name + ".drafter-tmp")
    if src:
        shutil.copyfile(src, tmp)
    else:
        tmp.write_bytes(data)
    os.replace(tmp, target)
    if _file_sha(target) != sha:
        target.unlink(missing_ok=True)
        raise ModError("VPK записался с ошибкой: убрал его, попробуй ещё раз")
    map_stale = _check_map_stale(dota, map_name, archive_mtime) if map_name else False
    entry = {"id": sha[:12], "name": Path(name).name[:120] or target.name, "path": str(target), "sha256": sha,
             "bytes": size, "files": info["files"], "top": info["top"], "language": language, "time": time.time()}
    if category:
        entry["category"] = category
    if map_name:
        entry["kind"] = "map"
        entry["map_name"] = map_name
        entry["is_terrain"] = True
        entry["map_stale"] = map_stale
    elif is_terrain:
        entry["kind"] = "terrain"
        entry["is_terrain"] = True
    # Drop any superseded terrain or stale record with the same ID.
    m["packs"] = [p for p in m.get("packs", []) if p["id"] != entry["id"] and p["id"] not in replaced_ids] + [entry]
    _save_manifest(m)
    return {**entry, "overlaps": overlaps, "replaced": replaced_names, "map_stale": map_stale}


ZIP_MAGIC = b"PK\x03\x04"
_CHUNK = re.compile(r"_\d{3}\.vpk$", re.I)
_CURSOR_EXTS = frozenset({".res", ".ani", ".bmp", ".png", ".cur"})
_CURSOR_MAX_BYTES = 30_000_000
_CURSOR_MAX_FILES = 400


def _collect_cursor_members(z, category: str = "") -> list:
    """Extract flat cursor files (`.res`, `.ani`, `.bmp`, `.png`, `.cur`) from a cursor ZIP archive."""
    candidates = []
    for info in z.infolist():
        if info.is_dir() or _is_os_junk(info.filename):
            continue
        norm = info.filename.replace("\\", "/")
        base = Path(norm).name
        if not base or Path(base).suffix.lower() not in _CURSOR_EXTS:
            continue
        parts = [p.lower() for p in norm.split("/") if p]
        in_cursor_dir = "cursor" in parts[:-1]
        is_cursor_name = base.lower() == "cursor.res" or base.lower().startswith("cursor_")
        if in_cursor_dir or is_cursor_name or category.lower() == "cursors":
            candidates.append(info)
    if not candidates:
        return []
    has_res = any(Path(i.filename).name.lower() == "cursor.res" for i in candidates)
    cursor_files = sum(1 for i in candidates if Path(i.filename).name.lower().startswith("cursor_"))
    if category.lower() == "cursors" or has_res or cursor_files >= 5:
        return candidates
    return []


def _restore_cursor_files(cdir: Path, entry: dict) -> None:
    """Restore Valve's backed-up cursor files and remove cursor files added only by this mod."""
    orig_dir = backup_dir() / "cursor_orig"
    added = set(entry.get("added") or [])
    for fname, sha in (entry.get("files") or {}).items():
        if "/" in fname or "\\" in fname or fname in ("", ".", ".."):
            continue
        dst = cdir / fname
        if dst.exists() and _file_sha(dst) != sha:
            continue  # user or Valve updated this file since we wrote it
        orig = orig_dir / fname
        if orig.is_file():
            tmp = dst.with_name(dst.name + ".drafter-tmp")
            shutil.copyfile(orig, tmp)
            os.replace(tmp, dst)
        elif fname in added and dst.exists():
            dst.unlink(missing_ok=True)


@_locked
def install_cursor_zip(path: Path, name: str, *, category: str = "cursors") -> dict:
    """Install a Dota 2 cursor set into `game/dota/resource/cursor/` (loose `.res`/`.ani`/`.bmp`
    files, matching Valve's native cursor loader) with one-time backup of Valve originals."""
    _require_not_safe_mode()
    import zipfile
    dota = _dota()
    _closed()
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile as e:
        raise ModError("архив курсора не читается") from e
    with z:
        members = _collect_cursor_members(z, category)
        if not members:
            raise ModError("в архиве нет файлов курсора (cursor.res / cursor_*.ani / *.bmp)")
        if len(members) > _CURSOR_MAX_FILES:
            raise ModError("в архиве курсора слишком много файлов")
        total_size = sum(i.file_size for i in members)
        if total_size > _CURSOR_MAX_BYTES:
            raise ModError("архив курсора больше 30 МБ")
        blobs: dict[str, bytes] = {}
        for info in members:
            fname = Path(info.filename.replace("\\", "/")).name
            if not fname or fname in (".", "..") or "/" in fname or "\\" in fname:
                continue
            blobs[fname] = z.read(info)
    if not blobs:
        raise ModError("не удалось извлечь файлы курсора из архива")
    return _deploy_cursor_blobs(dota, blobs, Path(name).stem[:120] or "Курсор")


def _deploy_cursor_blobs(dota: Path, blobs: dict[str, bytes], label: str) -> dict:
    cdir = _cursor_dir(dota)
    cdir.mkdir(parents=True, exist_ok=True)
    orig_dir = backup_dir() / "cursor_orig"
    orig_dir.mkdir(parents=True, exist_ok=True)

    m = manifest()
    prev = m.get("cursor")
    replaced = [prev["name"]] if prev and prev.get("name") else []
    if prev:
        _restore_cursor_files(cdir, prev)

    deployed: dict[str, str] = {}
    added: list[str] = []
    h_all = hashlib.sha256()
    total_bytes = 0
    for fname in sorted(blobs):
        data = blobs[fname]
        dst = cdir / fname
        orig = orig_dir / fname
        if dst.exists():
            if not orig.exists():
                shutil.copy2(dst, orig)
        elif not orig.exists():
            added.append(fname)
        tmp = dst.with_name(dst.name + ".drafter-tmp")
        tmp.write_bytes(data)
        os.replace(tmp, dst)
        fsha = sha256(data)
        deployed[fname] = fsha
        total_bytes += len(data)
        h_all.update(fname.encode("utf-8"))
        h_all.update(fsha.encode("ascii"))

    entry = {
        "id": h_all.hexdigest()[:12],
        "name": label,
        "path": str(cdir),
        "files": deployed,
        "added": added,
        "count": len(deployed),
        "bytes": total_bytes,
        "time": time.time(),
    }
    m["cursor"] = entry
    _save_manifest(m)
    return {
        "id": entry["id"],
        "name": label,
        "path": str(cdir),
        "files": len(deployed),
        "bytes": total_bytes,
        "kind": "cursor",
        "overlaps": [],
        "replaced": replaced,
    }


@_locked
def remove_cursor() -> bool:
    """Restore Valve's original cursors and clear the installed cursor pack."""
    _closed()
    m = manifest()
    prev = m.get("cursor")
    if not prev:
        return False
    dota = dota_paths.dota_path()
    if dota is not None:
        cdir = _cursor_dir(dota)
        if cdir.is_dir():
            _restore_cursor_files(cdir, prev)
    m["cursor"] = None
    _save_manifest(m)
    return True


def install_zip(account_id: int | None, path: Path, name: str, *, category: str = "") -> dict:
    """Mods are often shared as a .zip with the VPK inside (downloaded by hand, for one's own game):
    every single-file VPK in the archive goes in like «Добавить .vpk». A split VPK (pakNN_000.vpk…)
    is refused, as a single upload of one is. Cursor archives (loose `.res`/`.ani`/`.bmp` files)
    are installed into `game/dota/resource/cursor/` with backup of Valve originals."""
    _require_not_safe_mode()
    import datetime
    import zipfile
    try:
        z = zipfile.ZipFile(path)
    except zipfile.BadZipFile as e:
        raise ModError("архив не читается") from e
    with z:
        members = [
            i for i in z.infolist()
            if not i.is_dir() and not _is_os_junk(i.filename) and i.filename.lower().endswith(".vpk")
        ]
        if not members:
            if _collect_cursor_members(z, category):
                return install_cursor_zip(path, name, category=category or "cursors")
            raise ModError("в архиве нет файла .vpk")
        if any(_CHUNK.search(i.filename) for i in members):
            raise ModError("в архиве многотомный VPK (_000.vpk, _001.vpk…): такой мод так не поставить")
        if sum(i.file_size for i in members) > PACK_MAX:
            raise ModError("VPK в архиве больше 1,5 ГБ")
        done, errors = [], []
        folder = incoming_dir()
        folder.mkdir(parents=True, exist_ok=True)
        for i in members:
            part = folder / f"zip-{os.getpid()}-{time.time_ns()}.vpk"
            try:
                with z.open(i) as src, part.open("wb") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
                label = f"{Path(name).stem} · {Path(i.filename).name}" if len(members) > 1 else Path(name).stem
                archive_ts: float | None = None
                try:
                    archive_ts = datetime.datetime(*i.date_time).timestamp()
                except (ValueError, OSError):
                    archive_ts = None
                done.append(install_pack(
                    account_id,
                    part,
                    label,
                    source_hint=i.filename,
                    category=category,
                    archive_mtime=archive_ts,
                ))
            except (ModError, zipfile.BadZipFile, RuntimeError, OSError) as e:
                errors.append(f"{Path(i.filename).name}: {e}")
            finally:
                part.unlink(missing_ok=True)
    if not done:
        raise ModError("; ".join(errors) or "ничего не поставлено")
    first = done[0]
    return {**first, "installed": done, "errors": errors}


def incoming_dir() -> Path:
    """Where an upload is streamed before it is checked and copied into Dota's folder."""
    return root() / "incoming"


def _remove_pack_file(entry: dict) -> None:
    path = Path(entry["path"])
    if path.exists() and _file_sha(path) == entry["sha256"]:
        path.unlink()  # a file someone changed or replaced since is left alone
    if entry.get("kind") == "map" and entry.get("map_name"):
        saved = backup_dir() / f"{path.parent.parent.name}__maps__{entry['map_name']}"
        if saved.exists() and not path.exists():
            shutil.move(str(saved), path)


@_locked
def remove_pack(pack_id: str) -> bool:
    _closed()
    m = manifest()
    packs = m.get("packs", [])
    entry = next((p for p in packs if p["id"] == pack_id), None)
    if entry is None:
        return False
    _remove_pack_file(entry)
    m["packs"] = [p for p in packs if p is not entry]
    _save_manifest(m)
    return True


@_locked
def remove_packs() -> bool:
    _closed()
    m = manifest()
    if not m.get("packs"):
        return False
    for entry in m["packs"]:
        _remove_pack_file(entry)
    m["packs"] = []
    _save_manifest(m)
    return True


@_locked
def remove_all() -> dict:
    _closed()
    return {
        "background": remove_background(),
        "fonts": remove_fonts(),
        "packs": remove_packs(),
        "cursor": remove_cursor(),
    }


# ---------- Safe Mode («СЕЙВ»): strip all custom mods from Dota and lock installs --------------

def _sweep_temp_files(dota: Path | None) -> int:
    if not dota:
        return 0
    swept = 0
    for pattern_dir in [*(dota / "game").glob("dota_*"), *(dota / "game").glob("dota_*/maps"), _fonts_dir(dota), _cursor_dir(dota)]:
        if not pattern_dir.is_dir():
            continue
        for tmp in pattern_dir.glob("*.drafter-tmp"):
            try:
                tmp.unlink(missing_ok=True)
                swept += 1
            except OSError:
                pass
    return swept


@_locked
def enable_safe_mode(account_id: int | None = None) -> dict:
    """Move all active custom mods (background, fonts, VPK packs) out of Dota into our local
    stash, restore Valve's original fonts, sweep temp files, and lock all mod installs."""
    _closed()
    dota = dota_paths.dota_path()
    m = manifest()
    had_active = bool(m.get("background") or m.get("fonts") or m.get("packs") or m.get("cursor"))
    stashed = dict(m.get("stashed") or {})
    removed = {"background": False, "fonts": False, "packs": 0, "cursor": False}

    if had_active:
        sdir = stash_dir()
        sdir.mkdir(parents=True, exist_ok=True)
        stashed.setdefault("packs", [])
        stashed.setdefault("fonts", {})

        # 1) Stash and remove menu background VPK
        bg = m.get("background")
        if bg:
            bg_path = Path(bg["path"])
            if bg_path.is_file() and _file_sha(bg_path) == bg.get("sha256"):
                shutil.copyfile(bg_path, sdir / "background.vpk")
                stashed["background"] = {k: v for k, v in bg.items() if k not in ("path", "sha256", "bytes", "language", "time")}
            _remove_background_file(bg)
            m["background"] = None
            removed["background"] = True

        # 2) Stash custom fonts, restore Valve originals, clear fontconfig cache
        if m.get("fonts") and dota is not None:
            fdir = _fonts_dir(dota)
            sfdir = sdir / "fonts"
            sfdir.mkdir(parents=True, exist_ok=True)
            for name, sha in list(m["fonts"].items()):
                fp = fdir / name
                if fp.is_file() and _file_sha(fp) == sha:
                    shutil.copyfile(fp, sfdir / name)
                    stashed["fonts"][name] = sha
                _restore_font(fdir, name, sha)
            stashed["font_info"] = m.get("font_info") or {"label": "Восстановленный шрифт"}
            m["fonts"] = {}
            m.pop("font_info", None)
            _clear_font_cache()
            removed["fonts"] = True

        # 3) Stash and remove custom VPK packs
        if m.get("packs"):
            spdir = sdir / "packs"
            spdir.mkdir(parents=True, exist_ok=True)
            for entry in list(m["packs"]):
                pp = Path(entry["path"])
                if pp.is_file() and _file_sha(pp) == entry.get("sha256"):
                    stash_name = f"{entry['id']}.vpk"
                    shutil.copyfile(pp, spdir / stash_name)
                    stashed["packs"] = [p for p in stashed["packs"] if p["id"] != entry["id"]]
                    stashed["packs"].append({"id": entry["id"], "name": entry["name"], "file": stash_name})
                _remove_pack_file(entry)
                removed["packs"] += 1
            m["packs"] = []

        # 4) Stash and restore Valve original cursors
        cur = m.get("cursor")
        if cur and dota is not None:
            cdir = _cursor_dir(dota)
            scdir = sdir / "cursor"
            scdir.mkdir(parents=True, exist_ok=True)
            saved_cursor_files: dict[str, str] = {}
            for fname, sha in (cur.get("files") or {}).items():
                fp = cdir / fname
                if fp.is_file() and _file_sha(fp) == sha:
                    shutil.copyfile(fp, scdir / fname)
                    saved_cursor_files[fname] = sha
            if saved_cursor_files:
                stashed["cursor"] = {"name": cur.get("name") or "Курсор", "files": saved_cursor_files}
            _restore_cursor_files(cdir, cur)
            m["cursor"] = None
            removed["cursor"] = True

    _sweep_temp_files(dota)
    m["safe_mode"] = True
    m["safe_mode_since"] = time.time()
    if stashed:
        m["stashed"] = stashed
    _save_manifest(m)
    other = _scan_other_packs_all(dota, set()) if dota else []
    return {
        "safe_mode": True,
        "removed": removed,
        "other_packs": other,
        "dota_clean": not other,
    }


@_locked
def disable_safe_mode(account_id: int | None = None, restore: bool = False) -> dict:
    """Unlock mod installs, optionally restoring the mods parked when Safe Mode was turned on."""
    if restore:
        _closed()
    m = manifest()
    stashed = m.get("stashed") or {}
    m["safe_mode"] = False
    m.pop("safe_mode_since", None)
    _save_manifest(m)

    restored = {"background": False, "fonts": False, "packs": 0, "cursor": False}
    errors: list[str] = []
    if restore and stashed:
        sdir = stash_dir()
        # 1) Restore menu background
        bg_file = sdir / "background.vpk"
        if stashed.get("background") is not None:
            try:
                install_background(account_id, bg_file.read_bytes(), stashed.get("background") or {})
                restored["background"] = True
                stashed.pop("background", None)
            except (ModError, OSError) as e:
                errors.append(f"Фон: {e}")

        # 2) Restore custom fonts
        sfdir = sdir / "fonts"
        if stashed.get("fonts"):
            try:
                blobs = {name: (sfdir / name).read_bytes() for name in stashed["fonts"]}
                install_fonts(blobs, stashed.get("font_info") or {"label": "Шрифт"})
                restored["fonts"] = True
                stashed["fonts"] = {}
            except (ModError, OSError) as e:
                errors.append(f"Шрифт: {e}")

        # 3) Restore custom VPK packs
        spdir = sdir / "packs"
        for p in list(stashed.get("packs") or []):
            pf = spdir / p["file"]
            try:
                install_pack(account_id, pf, p["name"])
                restored["packs"] += 1
                stashed["packs"].remove(p)
            except (ModError, OSError) as e:
                errors.append(f"VPK {p['name']}: {e}")

        # 4) Restore custom cursor pack
        scdir = sdir / "cursor"
        if stashed.get("cursor") and scdir.is_dir():
            try:
                dota = _dota()
                cmeta = stashed["cursor"]
                blobs = {fname: (scdir / fname).read_bytes() for fname in (cmeta.get("files") or {}) if (scdir / fname).is_file()}
                if blobs:
                    _deploy_cursor_blobs(dota, blobs, str(cmeta.get("name") or "Курсор"))
                    restored["cursor"] = True
                stashed.pop("cursor", None)
            except (ModError, OSError) as e:
                errors.append(f"Курсор: {e}")

        m2 = manifest()
        if errors:
            m2["stashed"] = stashed
        else:
            m2.pop("stashed", None)
        _save_manifest(m2)
        if not errors:
            shutil.rmtree(sdir, ignore_errors=True)

    return {"safe_mode": False, "restored": restored, "errors": errors}
