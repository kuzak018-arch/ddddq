"""Dota 2 per-account config manager and automatic profile switcher.

Saves named config profiles from any local Steam account (keybinds, gameplay convars, video
settings, autoexec.cfg, and optionally hero grids), applies them to any other Steam account on
this PC with automatic timestamped backups and one-click restore, and optionally watches the
active Steam account (`HKCU\\Software\\Valve\\Steam\\ActiveProcess\\ActiveUser`) to apply each
account's assigned config automatically whenever Steam switches users while Dota 2 is closed.

Safety rules enforced here (not only in the UI):
  * nothing is written while dota2.exe runs (Dota reads configs at startup and overwrites them on
    exit, so writing under a running game would be lost or mixed);
  * only explicitly whitelisted Dota config files are ever copied or written — never Steam auth
    files, `trustedlaunch.cfg`, `*_lastclouded`, `stats.dat`, or game binaries/VPKs;
  * every apply creates a timestamped backup of the target account's overwritten files first
    (kept under `data/dota_configs/backups/<account_id>/`, last 15 kept);
  * every file write is atomic (temp file + os.replace).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path
from typing import Callable

from . import config, dota_paths, hero_grid, kv

KEEP_BACKUPS = 15
DEFAULT_DAILY_DAYS = 14
MAX_HISTORY = 40
MAX_FILE_BYTES = 16 * 1024 * 1024  # 16 MB hard cap per single config file
POLL_SECONDS = 5.0


class ConfigError(Exception):
    """Actionable error message shown directly to the user."""


@dataclass(frozen=True)
class FileSpec:
    """One whitelisted Dota 2 config file."""
    key: str          # stable storage name inside a profile folder
    category: str     # keys | game | video | autoexec | grid
    scope: str        # remote | local | dota_cfg
    filename: str     # actual file name on disk
    label: str        # short Russian description


CATEGORIES: list[dict] = [
    {"id": "keys", "label": "Управление и бинды", "hint": "Бинды способностей, предметов, камеры, быстрые касты, чат-колесо"},
    {"id": "game", "label": "Настройки игры", "hint": "Миникарта, камера, автоатака, звук, сеть, аспекты героев"},
    {"id": "video", "label": "Графика и экран", "hint": "Разрешение, режим окна, качество графики, лимит FPS"},
    {"id": "autoexec", "label": "Autoexec", "hint": "Консольный autoexec.cfg в папке игры (переключается под аккаунт)"},
    {"id": "grid", "label": "Сетка героев", "hint": "Пользовательские сетки героев (hero_grid_config.json)"},
]

CATEGORY_IDS = {c["id"] for c in CATEGORIES}
DEFAULT_CATEGORIES = ["keys", "game", "video", "autoexec"]

FILES: tuple[FileSpec, ...] = (
    FileSpec("dotakeys_personal.lst", "keys", "remote", "dotakeys_personal.lst", "Бинды клавиш Доты"),
    FileSpec("user_keys_0_slot0.vcfg", "keys", "local", "user_keys_0_slot0.vcfg", "Консольные бинды"),
    FileSpec("chat.cfg", "keys", "remote", "chat.cfg", "Чат и колесо фраз"),
    FileSpec("user_convars_0_slot0.vcfg", "game", "local", "user_convars_0_slot0.vcfg", "Геймплейные настройки"),
    FileSpec("machine_convars.vcfg", "game", "local", "machine_convars.vcfg", "Системные настройки и звук"),
    FileSpec("hero_facet_config.cfg", "game", "remote", "hero_facet_config.cfg", "Выбранные аспекты героев"),
    FileSpec("video.txt", "video", "local", "video.txt", "Настройки графики и окна"),
    FileSpec("autoexec.cfg", "autoexec", "dota_cfg", "autoexec.cfg", "Autoexec (консоль при запуске)"),
    FileSpec("hero_grid_config.json", "grid", "remote", "hero_grid_config.json", "Сетки героев"),
)

FILE_BY_KEY = {f.key: f for f in FILES}
FILE_BY_NAME = {f.filename.lower(): f for f in FILES}

_lock = threading.RLock()


# ---------- storage paths ----------------------------------------------------------------------

def root() -> Path:
    return config.DATA / "dota_configs"


def profiles_dir() -> Path:
    return root() / "profiles"


def backups_dir() -> Path:
    return root() / "backups"


def auto_snapshots_dir() -> Path:
    return root() / "auto_snapshots"


def _state_path() -> Path:
    return root() / "state.json"


def _write_json(path: Path, data: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    os.replace(tmp, path)


def _write_bytes_atomic(dest: Path, data: bytes) -> None:
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_name(f".{dest.name}.{uuid.uuid4().hex[:6]}.tmp")
    try:
        tmp.write_bytes(data)
        os.replace(tmp, dest)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while chunk := f.read(1 << 16):
            h.update(chunk)
    return h.hexdigest()


def _safe_id(raw: str) -> str:
    if not re.fullmatch(r"[a-zA-Z0-9_-]{3,64}", raw or ""):
        raise ConfigError("некорректный идентификатор профиля")
    return raw


def _profile_dir(profile_id: str) -> Path:
    pid = _safe_id(profile_id)
    d = profiles_dir() / pid
    if not (d / "meta.json").is_file():
        raise ConfigError("профиль конфига не найден")
    return d


def _load_state() -> dict:
    try:
        raw = json.loads(_state_path().read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            days = int(raw.get("auto_backup_days", DEFAULT_DAILY_DAYS))
            days = max(3, min(90, days))
            return {
                "auto_switch": bool(raw.get("auto_switch", False)),
                "auto_backup_enabled": bool(raw.get("auto_backup_enabled", True)),
                "auto_backup_days": days,
                "bindings": dict(raw.get("bindings") or {}),
                "default_profile": raw.get("default_profile") or None,
                "last_applied": dict(raw.get("last_applied") or {}),
                "history": list(raw.get("history") or [])[-MAX_HISTORY:],
            }
    except (OSError, ValueError):
        pass
    return {
        "auto_switch": False,
        "auto_backup_enabled": True,
        "auto_backup_days": DEFAULT_DAILY_DAYS,
        "bindings": {},
        "default_profile": None,
        "last_applied": {},
        "history": [],
    }


def _save_state(st: dict) -> None:
    _write_json(_state_path(), st)


# ---------- locating target paths on disk ------------------------------------------------------

def _target_path(spec: FileSpec, account_id: int) -> Path | None:
    if spec.scope == "dota_cfg":
        dota = dota_paths.dota_path()
        return dota / "game" / "dota" / "cfg" / spec.filename if dota else None
    steam = dota_paths.steam_path()
    if steam is None:
        return None
    base = steam / "userdata" / str(account_id) / "570"
    if spec.scope == "remote":
        return base / "remote" / "cfg" / spec.filename
    return base / "local" / "cfg" / spec.filename


def _account_has_any_cfg(account_id: int) -> dict:
    cats: dict[str, int] = {}
    files: list[dict] = []
    latest = 0.0
    for spec in FILES:
        if spec.scope == "dota_cfg":
            continue
        p = _target_path(spec, account_id)
        if p and p.is_file():
            st = p.stat()
            cats[spec.category] = cats.get(spec.category, 0) + 1
            latest = max(latest, st.st_mtime)
            files.append({"key": spec.key, "category": spec.category, "label": spec.label, "size": st.st_size, "mtime": st.st_mtime})
    return {"categories": cats, "files": files, "updated": latest or None}


def _dota_autoexec_info() -> dict | None:
    p = _target_path(FILE_BY_KEY["autoexec.cfg"], 0)
    if not p or not p.is_file():
        return None
    st = p.stat()
    return {"path": str(p), "size": st.st_size, "mtime": st.st_mtime}


# ---------- profile reading & summary ----------------------------------------------------------

def _profile_fingerprint(pdir: Path, categories: list[str] | None = None) -> str:
    h = hashlib.sha256()
    wanted = set(categories) if categories else CATEGORY_IDS
    for spec in FILES:
        if spec.category not in wanted:
            continue
        f = pdir / "files" / spec.key
        if f.is_file():
            h.update(spec.key.encode())
            h.update(b":")
            h.update(_sha256(f).encode())
            h.update(b";")
    return h.hexdigest()[:16]


def _read_profile(pdir: Path) -> dict | None:
    try:
        meta = json.loads((pdir / "meta.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    files: list[dict] = []
    cats: list[str] = []
    total_size = 0
    for spec in FILES:
        f = pdir / "files" / spec.key
        if f.is_file():
            st = f.stat()
            total_size += st.st_size
            files.append({"key": spec.key, "category": spec.category, "label": spec.label, "size": st.st_size, "mtime": st.st_mtime})
            if spec.category not in cats:
                cats.append(spec.category)
    autoexec_path = pdir / "files" / "autoexec.cfg"
    autoexec_preview = None
    if autoexec_path.is_file():
        try:
            autoexec_preview = autoexec_path.read_text(encoding="utf-8", errors="replace")[:4000]
        except OSError:
            autoexec_preview = None
    return {
        "id": pdir.name,
        "name": str(meta.get("name") or pdir.name),
        "note": str(meta.get("note") or ""),
        "source_account": meta.get("source_account"),
        "source_name": meta.get("source_name"),
        "created": meta.get("created"),
        "updated": meta.get("updated"),
        "categories": cats,
        "files": files,
        "size": total_size,
        "fingerprint": _profile_fingerprint(pdir),
        "has_autoexec": autoexec_path.is_file(),
        "autoexec_text": autoexec_preview,
    }


def list_profiles() -> list[dict]:
    d = profiles_dir()
    if not d.is_dir():
        return []
    out = []
    for p in d.iterdir():
        if p.is_dir() and (p / "meta.json").is_file():
            item = _read_profile(p)
            if item:
                out.append(item)
    return sorted(out, key=lambda x: -(x.get("updated") or x.get("created") or 0))


def list_backups(account_id: int | None = None) -> list[dict]:
    base = backups_dir()
    if not base.is_dir():
        return []
    targets = [base / str(account_id)] if account_id else [p for p in base.iterdir() if p.is_dir() and p.name.isdigit()]
    out = []
    for acc_dir in targets:
        if not acc_dir.is_dir():
            continue
        acc = int(acc_dir.name)
        for snap in sorted(acc_dir.iterdir(), key=lambda p: p.name, reverse=True):
            if not snap.is_dir():
                continue
            meta_p = snap / "meta.json"
            try:
                meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.is_file() else {}
            except (OSError, ValueError):
                meta = {}
            saved_files = [f.name for f in (snap / "files").iterdir() if f.is_file()] if (snap / "files").is_dir() else []
            out.append({
                "id": snap.name,
                "account_id": acc,
                "time": meta.get("time") or snap.stat().st_mtime,
                "reason": meta.get("reason") or "",
                "files": saved_files,
            })
    return sorted(out, key=lambda x: -x["time"])[:30]


def active_account_id() -> int | None:
    """Currently active Steam account (ActiveUser registry key, or MostRecent in loginusers.vdf)."""
    live = dota_paths.active_steam_user()
    if live:
        return live
    accs = dota_paths.steam_accounts()
    recent = next((a["account_id"] for a in accs if a.get("recent")), None)
    return recent


def status(switcher: ConfigAutoSwitcher | None = None) -> dict:
    with _lock:
        st = _load_state()
        profiles = list_profiles()
        valid_ids = {p["id"] for p in profiles}
        active = active_account_id()
        accounts = []
        for a in dota_paths.steam_accounts():
            acc_id = int(a["account_id"])
            scan = _account_has_any_cfg(acc_id)
            bound = st["bindings"].get(str(acc_id))
            if bound not in valid_ids:
                bound = None
            last = st["last_applied"].get(str(acc_id))
            accounts.append({
                "account_id": acc_id,
                "name": a.get("name") or f"Аккаунт {acc_id}",
                "recent": bool(a.get("recent")),
                "active": acc_id == active,
                "dota": bool(a.get("dota")),
                "categories": scan["categories"],
                "files": scan["files"],
                "updated": scan["updated"],
                "bound_profile": bound,
                "last_applied": last,
                "launch_options": read_launch_options(acc_id),
            })
        try:
            running = hero_grid.dota_running()
        except hero_grid.GridError:
            running = False
        default_prof = st["default_profile"] if st["default_profile"] in valid_ids else None
        return {
            "dota_found": dota_paths.dota_path() is not None,
            "steam_found": dota_paths.steam_path() is not None,
            "dota_running": running,
            "steam_running": steam_running(),
            "active_account": active,
            "autoexec": _dota_autoexec_info(),
            "categories": CATEGORIES,
            "accounts": accounts,
            "profiles": profiles,
            "auto_switch": st["auto_switch"],
            "auto_backup_enabled": st["auto_backup_enabled"],
            "auto_backup_days": st["auto_backup_days"],
            "daily_snapshots": list_daily_snapshots(),
            "default_profile": default_prof,
            "history": list(reversed(st["history"][-15:])),
            "backups": list_backups(),
            "pending_auto": switcher.pending if switcher else None,
        }


# ---------- creating, editing & importing profiles ---------------------------------------------

def capture_from_account(account_id: int, name: str, note: str = "", categories: list[str] | None = None,
                         profile_id: str | None = None) -> dict:
    """Save (or refresh) a profile by copying the selected categories from a local Steam account."""
    clean_name = name.strip()[:80]
    if not clean_name:
        raise ConfigError("укажи название конфига")
    wanted = set(categories or DEFAULT_CATEGORIES) & CATEGORY_IDS
    if not wanted:
        raise ConfigError("выбери хотя бы один раздел конфига")

    with _lock:
        accs = {int(a["account_id"]): a for a in dota_paths.steam_accounts()}
        if account_id not in accs:
            raise ConfigError(f"аккаунт Steam {account_id} не найден на этом ПК")

        pid = _safe_id(profile_id) if profile_id else f"cfg_{uuid.uuid4().hex[:10]}"
        pdir = profiles_dir() / pid
        fdir = pdir / "files"
        fdir.mkdir(parents=True, exist_ok=True)

        copied = 0
        for spec in FILES:
            if spec.category not in wanted:
                continue
            src = _target_path(spec, account_id)
            if src and src.is_file():
                data = src.read_bytes()
                if len(data) <= MAX_FILE_BYTES:
                    _write_bytes_atomic(fdir / spec.key, data)
                    copied += 1
        if copied == 0:
            if not profile_id:
                shutil.rmtree(pdir, ignore_errors=True)
            raise ConfigError("у этого аккаунта не найдено файлов конфига Доты в выбранных разделах")

        now = time.time()
        old_meta = {}
        if (pdir / "meta.json").is_file():
            try:
                old_meta = json.loads((pdir / "meta.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                old_meta = {}
        meta = {
            "name": clean_name,
            "note": note.strip()[:240],
            "source_account": account_id,
            "source_name": accs[account_id].get("name") or str(account_id),
            "created": old_meta.get("created") or now,
            "updated": now,
        }
        _write_json(pdir / "meta.json", meta)
        return _read_profile(pdir)


def create_from_upload(name: str, note: str, files: list[tuple[str, bytes]], profile_id: str | None = None) -> dict:
    """Import loose Dota config files (.cfg / .vcfg / .lst / .txt / hero_grid_config.json) into a profile."""
    clean_name = name.strip()[:80]
    if not clean_name:
        raise ConfigError("укажи название конфига")
    if not files:
        raise ConfigError("выбери хотя бы один файл конфига")

    matched: list[tuple[FileSpec, bytes]] = []
    skipped: list[str] = []
    for fname, raw in files:
        base = Path(fname).name.lower()
        spec = FILE_BY_NAME.get(base)
        if spec is None and base.endswith(".cfg"):
            # Any custom .cfg uploaded alone is treated as autoexec.cfg
            spec = FILE_BY_KEY["autoexec.cfg"]
        if spec is None:
            skipped.append(Path(fname).name)
            continue
        if len(raw) > MAX_FILE_BYTES:
            raise ConfigError(f"файл {fname} слишком большой (больше 16 МБ)")
        matched.append((spec, raw))

    if not matched:
        known = ", ".join(f.filename for f in FILES)
        raise ConfigError(f"не узнал ни одного файла конфига. Подходят: {known}")

    with _lock:
        pid = _safe_id(profile_id) if profile_id else f"cfg_{uuid.uuid4().hex[:10]}"
        pdir = profiles_dir() / pid
        fdir = pdir / "files"
        fdir.mkdir(parents=True, exist_ok=True)
        for spec, raw in matched:
            _write_bytes_atomic(fdir / spec.key, raw)
        now = time.time()
        old_meta = {}
        if (pdir / "meta.json").is_file():
            try:
                old_meta = json.loads((pdir / "meta.json").read_text(encoding="utf-8"))
            except (OSError, ValueError):
                old_meta = {}
        meta = {
            "name": clean_name,
            "note": note.strip()[:240],
            "source_account": old_meta.get("source_account"),
            "source_name": old_meta.get("source_name") or "Импорт из файлов",
            "created": old_meta.get("created") or now,
            "updated": now,
        }
        _write_json(pdir / "meta.json", meta)
        prof = _read_profile(pdir)
        prof["skipped"] = skipped
        return prof


def update_profile(profile_id: str, name: str | None = None, note: str | None = None,
                   autoexec_text: str | None = None, remove_files: list[str] | None = None) -> dict:
    with _lock:
        pdir = _profile_dir(profile_id)
        meta = json.loads((pdir / "meta.json").read_text(encoding="utf-8"))
        if name is not None:
            clean = name.strip()[:80]
            if not clean:
                raise ConfigError("название не может быть пустым")
            meta["name"] = clean
        if note is not None:
            meta["note"] = note.strip()[:240]
        if autoexec_text is not None:
            ae = pdir / "files" / "autoexec.cfg"
            if autoexec_text.strip():
                _write_bytes_atomic(ae, autoexec_text.encode("utf-8"))
            else:
                ae.unlink(missing_ok=True)
        for k in (remove_files or []):
            if k in FILE_BY_KEY:
                (pdir / "files" / k).unlink(missing_ok=True)
        meta["updated"] = time.time()
        _write_json(pdir / "meta.json", meta)
        return _read_profile(pdir)


def delete_profile(profile_id: str) -> dict:
    with _lock:
        pdir = _profile_dir(profile_id)
        shutil.rmtree(pdir)
        st = _load_state()
        st["bindings"] = {acc: pid for acc, pid in st["bindings"].items() if pid != profile_id}
        if st["default_profile"] == profile_id:
            st["default_profile"] = None
        _save_state(st)
        return {"deleted": profile_id}


# ---------- applying configs & backups ---------------------------------------------------------

def _make_backup(account_id: int, specs: list[FileSpec], reason: str) -> str | None:
    existing = []
    for spec in specs:
        dst = _target_path(spec, account_id)
        if dst and dst.is_file():
            existing.append((spec, dst))
    if not existing:
        return None
    acc_dir = backups_dir() / str(account_id)
    acc_dir.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    snap = acc_dir / stamp
    n = 1
    while snap.exists():
        snap = acc_dir / f"{stamp}-{n}"
        n += 1
    fdir = snap / "files"
    fdir.mkdir(parents=True, exist_ok=True)
    for spec, src in existing:
        shutil.copyfile(src, fdir / spec.key)
    _write_json(snap / "meta.json", {"time": time.time(), "account_id": account_id, "reason": reason})
    # Prune old snapshots beyond KEEP_BACKUPS
    snaps = sorted([p for p in acc_dir.iterdir() if p.is_dir()], key=lambda p: p.name, reverse=True)
    for old in snaps[KEEP_BACKUPS:]:
        shutil.rmtree(old, ignore_errors=True)
    return snap.name


def _differs(profile_dir: Path, account_id: int, specs: list[FileSpec]) -> list[FileSpec]:
    changed = []
    for spec in specs:
        src = profile_dir / "files" / spec.key
        if not src.is_file():
            continue
        dst = _target_path(spec, account_id)
        if dst is None:
            continue
        if not dst.is_file() or _sha256(src) != _sha256(dst):
            changed.append(spec)
    return changed


def apply_profile(profile_id: str, account_id: int, categories: list[str] | None = None,
                  auto: bool = False) -> dict:
    """Copy a saved profile into `account_id`'s Dota 2 config folders (and autoexec.cfg if selected)."""
    with _lock:
        if hero_grid.dota_running():
            raise ConfigError("Закрой Dota 2 перед применением конфига — иначе игра перезапишет файлы при выходе.")
        pdir = _profile_dir(profile_id)
        prof = _read_profile(pdir)
        if not prof:
            raise ConfigError("не удалось прочитать профиль конфига")
        wanted = set(categories or DEFAULT_CATEGORIES) & CATEGORY_IDS
        specs = [s for s in FILES if s.category in wanted and (pdir / "files" / s.key).is_file()]
        if not specs:
            raise ConfigError("в этом профиле нет файлов для выбранных разделов")

        steam = dota_paths.steam_path()
        if steam is None:
            raise ConfigError("не удалось найти папку Steam")
        acc_root = steam / "userdata" / str(account_id)
        if not acc_root.is_dir():
            raise ConfigError(f"папка Steam userdata для аккаунта {account_id} не найдена")

        changed = _differs(pdir, account_id, specs)
        backup_id = _make_backup(account_id, changed, f"перед «{prof['name']}»") if changed else None

        written: list[str] = []
        for spec in specs:
            src = pdir / "files" / spec.key
            dst = _target_path(spec, account_id)
            if dst is None:
                continue
            _write_bytes_atomic(dst, src.read_bytes())
            written.append(spec.key)

        now = time.time()
        st = _load_state()
        fp = _profile_fingerprint(pdir, list(wanted))
        st["last_applied"][str(account_id)] = {
            "profile_id": profile_id,
            "profile_name": prof["name"],
            "fingerprint": fp,
            "ts": now,
            "auto": auto,
            "files": len(written),
        }
        st["history"].append({
            "ts": now,
            "account_id": account_id,
            "profile_id": profile_id,
            "profile_name": prof["name"],
            "auto": auto,
            "files": len(written),
            "changed": len(changed),
            "backup_id": backup_id,
        })
        st["history"] = st["history"][-MAX_HISTORY:]
        _save_state(st)
        return {
            "account_id": account_id,
            "profile_id": profile_id,
            "profile_name": prof["name"],
            "written": written,
            "changed": [s.key for s in changed],
            "backup_id": backup_id,
            "auto": auto,
        }


def apply_to_all(profile_id: str, categories: list[str] | None = None) -> dict:
    """Apply a profile to every local Steam account that has a Dota 2 folder."""
    with _lock:
        if hero_grid.dota_running():
            raise ConfigError("Закрой Dota 2 перед применением конфига.")
        results = []
        for a in dota_paths.steam_accounts():
            if not a.get("dota"):
                continue
            results.append(apply_profile(profile_id, int(a["account_id"]), categories=categories, auto=False))
        if not results:
            raise ConfigError("не найдено ни одного аккаунта с папкой Dota 2")
        return {"applied": results, "count": len(results)}


def restore_backup(account_id: int, backup_id: str) -> dict:
    with _lock:
        if hero_grid.dota_running():
            raise ConfigError("Закрой Dota 2 перед восстановлением резервной копии.")
        if not re.fullmatch(r"[0-9-]+", backup_id or ""):
            raise ConfigError("некорректный идентификатор копии")
        snap = backups_dir() / str(account_id) / backup_id
        fdir = snap / "files"
        if not fdir.is_dir():
            raise ConfigError("резервная копия не найдена")
        restored = []
        for f in fdir.iterdir():
            spec = FILE_BY_KEY.get(f.name)
            if not spec or not f.is_file():
                continue
            dst = _target_path(spec, account_id)
            if dst is None:
                continue
            _write_bytes_atomic(dst, f.read_bytes())
            restored.append(spec.key)
        return {"account_id": account_id, "backup_id": backup_id, "restored": restored}


# ---------- Steam Launch Options (localconfig.vdf, app 570) ------------------------------------

def steam_running() -> bool:
    try:
        out = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq steam.exe", "/NH", "/FO", "CSV"],
            capture_output=True, timeout=6,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        ).stdout or b""
        return b"steam.exe" in out.lower()
    except (OSError, subprocess.SubprocessError):
        return False


def _localconfig_path(account_id: int) -> Path | None:
    steam = dota_paths.steam_path()
    if steam is None:
        return None
    p = steam / "userdata" / str(account_id) / "config" / "localconfig.vdf"
    return p if p.is_file() else None


def read_launch_options(account_id: int) -> str:
    p = _localconfig_path(account_id)
    if not p:
        return ""
    try:
        node = kv.loads(p.read_text(encoding="utf-8", errors="replace"))
        for key in ("userlocalconfigstore", "software", "valve", "steam", "apps", "570"):
            if not isinstance(node, dict):
                return ""
            match = next((v for k, v in node.items() if k.lower() == key), None)
            node = match
        if isinstance(node, dict):
            val = next((v for k, v in node.items() if k.lower() == "launchoptions"), "")
            return str(val or "")
    except (OSError, ValueError):
        pass
    return ""


def _patch_launch_options_vdf(text: str, options: str) -> str:
    """Safely updates or inserts \"LaunchOptions\" inside the \"570\" block of localconfig.vdf
    without re-serializing the rest of Valve's file."""
    escaped = options.replace("\\", "\\\\").replace('"', '\\"').strip()
    m = re.search(r'("570"\s*\{)', text)
    if not m:
        raise ConfigError("в localconfig.vdf этого аккаунта не найден блок Dota 2 (570)")
    start = m.end()
    depth = 1
    i = start
    in_str = False
    while i < len(text) and depth > 0:
        ch = text[i]
        if ch == '"' and (i == 0 or text[i - 1] != "\\"):
            in_str = not in_str
        elif not in_str:
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
        i += 1
    if depth != 0:
        raise ConfigError("файл localconfig.vdf повреждён (незакрытый блок 570)")
    block = text[start:i - 1]
    opt_re = re.compile(r'([ \t]*"LaunchOptions"[ \t]*)"(?:[^"\\]|\\.)*"', re.IGNORECASE)
    if opt_re.search(block):
        new_block = opt_re.sub(lambda mm: f'{mm.group(1)}"{escaped}"', block, count=1)
    else:
        indent_m = re.search(r'\n([ \t]+)"', block)
        indent = indent_m.group(1) if indent_m else "\t\t\t\t\t\t"
        new_block = f'\n{indent}"LaunchOptions"\t\t"{escaped}"' + block
    return text[:start] + new_block + text[i - 1:]


def write_launch_options(account_id: int, options: str) -> dict:
    clean = re.sub(r"[\r\n\t]+", " ", options or "").strip()[:500]
    with _lock:
        if hero_grid.dota_running():
            raise ConfigError("Закрой Dota 2 перед изменением параметров запуска.")
        if steam_running():
            raise ConfigError("Закрой Steam перед записью параметров запуска — иначе Steam перезапишет localconfig.vdf при выходе (или просто скопируй строку в свойства игры).")
        p = _localconfig_path(account_id)
        if not p:
            raise ConfigError(f"не найден localconfig.vdf для аккаунта {account_id}")
        raw = p.read_text(encoding="utf-8", errors="replace")
        patched = _patch_launch_options_vdf(raw, clean)
        # Backup localconfig.vdf before writing
        acc_dir = backups_dir() / str(account_id)
        acc_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
        backup_path = acc_dir / f"localconfig-{stamp}.vdf"
        shutil.copyfile(p, backup_path)
        _write_bytes_atomic(p, patched.encode("utf-8"))
        return {"ok": True, "account_id": account_id, "launch_options": clean, "backup": str(backup_path)}


# ---------- daily auto-snapshots (separate from manual profiles, auto-pruned) ------------------

_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _valid_day(day: str) -> str:
    if not _DAY_RE.fullmatch(day or ""):
        raise ConfigError("некорректная дата снимка (ожидается YYYY-MM-DD)")
    try:
        date.fromisoformat(day)
    except ValueError as e:
        raise ConfigError("некорректная дата снимка") from e
    return day


def prune_daily_snapshots(keep_days: int | None = None, today: date | None = None) -> int:
    """Remove daily auto-snapshots older than `keep_days`. Never touches manual `profiles/`."""
    with _lock:
        days = keep_days if keep_days is not None else _load_state()["auto_backup_days"]
        days = max(3, min(90, int(days)))
        cutoff = (today or date.today()) - timedelta(days=days)
        base = auto_snapshots_dir()
        if not base.is_dir():
            return 0
        removed = 0
        for acc_dir in base.iterdir():
            if not acc_dir.is_dir() or not acc_dir.name.isdigit():
                continue
            for snap in list(acc_dir.iterdir()):
                if not snap.is_dir() or not _DAY_RE.fullmatch(snap.name):
                    continue
                try:
                    snap_day = date.fromisoformat(snap.name)
                except ValueError:
                    continue
                if snap_day < cutoff:
                    shutil.rmtree(snap, ignore_errors=True)
                    removed += 1
        return removed


def list_daily_snapshots(account_id: int | None = None) -> list[dict]:
    base = auto_snapshots_dir()
    if not base.is_dir():
        return []
    targets = [base / str(account_id)] if account_id else [p for p in base.iterdir() if p.is_dir() and p.name.isdigit()]
    out = []
    for acc_dir in targets:
        if not acc_dir.is_dir():
            continue
        acc = int(acc_dir.name)
        for snap in acc_dir.iterdir():
            if not snap.is_dir() or not _DAY_RE.fullmatch(snap.name):
                continue
            meta_p = snap / "meta.json"
            try:
                meta = json.loads(meta_p.read_text(encoding="utf-8")) if meta_p.is_file() else {}
            except (OSError, ValueError):
                meta = {}
            fdir = snap / "files"
            files = []
            cats = []
            total_size = 0
            if fdir.is_dir():
                for spec in FILES:
                    fp = fdir / spec.key
                    if fp.is_file():
                        sz = fp.stat().st_size
                        total_size += sz
                        files.append({"key": spec.key, "category": spec.category, "label": spec.label, "size": sz})
                        if spec.category not in cats:
                            cats.append(spec.category)
            if not files:
                continue
            out.append({
                "id": f"{acc}/{snap.name}",
                "day": snap.name,
                "account_id": acc,
                "account_name": meta.get("account_name") or f"ID {acc}",
                "time": meta.get("time") or snap.stat().st_mtime,
                "files": files,
                "categories": cats,
                "size": total_size,
            })
    return sorted(out, key=lambda x: (x["day"], x["time"]), reverse=True)


def capture_daily_snapshot(account_id: int, force: bool = False, day: str | None = None) -> dict | None:
    """Save one daily automatic config snapshot for `account_id` (all available categories)."""
    day_str = _valid_day(day) if day else date.today().isoformat()
    with _lock:
        snap = auto_snapshots_dir() / str(account_id) / day_str
        if not force and (snap / "meta.json").is_file():
            return None
        accs = {int(a["account_id"]): a for a in dota_paths.steam_accounts()}
        acc_info = accs.get(account_id)
        if not acc_info:
            raise ConfigError(f"аккаунт Steam {account_id} не найден на этом ПК")
        fdir = snap / "files"
        fdir.mkdir(parents=True, exist_ok=True)
        copied = 0
        for spec in FILES:
            src = _target_path(spec, account_id)
            if src and src.is_file():
                data = src.read_bytes()
                if len(data) <= MAX_FILE_BYTES:
                    _write_bytes_atomic(fdir / spec.key, data)
                    copied += 1
        if copied == 0:
            if not (snap / "meta.json").is_file():
                shutil.rmtree(snap, ignore_errors=True)
            return None
        now = time.time()
        _write_json(snap / "meta.json", {
            "day": day_str,
            "time": now,
            "account_id": account_id,
            "account_name": acc_info.get("name") or f"Аккаунт {account_id}",
            "files_count": copied,
        })
        if day is None:
            prune_daily_snapshots()
        return {"day": day_str, "account_id": account_id, "files": copied, "time": now}


def ensure_daily_snapshots(force: bool = False, account_id: int | None = None) -> list[dict]:
    """Capture today's daily snapshot for local Dota accounts (or one account) when Dota is closed."""
    with _lock:
        if not force and not _load_state().get("auto_backup_enabled", True):
            return []
        try:
            running = hero_grid.dota_running()
        except hero_grid.GridError:
            running = True
        if running:
            if force:
                raise ConfigError("Закрой Dota 2 перед созданием снимка конфига.")
            return []
        if account_id is not None:
            targets = [int(account_id)]
        else:
            targets = [int(a["account_id"]) for a in dota_paths.steam_accounts() if a.get("dota")]
        created = []
        for acc_id in targets:
            try:
                res = capture_daily_snapshot(acc_id, force=force)
                if res:
                    created.append(res)
            except ConfigError:
                if force:
                    raise
        prune_daily_snapshots()
        return created


def restore_daily_snapshot(account_id: int, day: str) -> dict:
    """Restore a daily auto-snapshot back to `account_id`, backing up current files first."""
    day_str = _valid_day(day)
    with _lock:
        if hero_grid.dota_running():
            raise ConfigError("Закрой Dota 2 перед откатом автоконфига.")
        snap = auto_snapshots_dir() / str(account_id) / day_str
        fdir = snap / "files"
        if not fdir.is_dir():
            raise ConfigError(f"автоконфиг за {day_str} не найден")
        specs = [s for s in FILES if (fdir / s.key).is_file()]
        if not specs:
            raise ConfigError("в этом автоконфиге нет файлов")
        backup_id = _make_backup(account_id, specs, f"перед откатом автоконфига {day_str}")
        restored = []
        for spec in specs:
            dst = _target_path(spec, account_id)
            if dst is None:
                continue
            _write_bytes_atomic(dst, (fdir / spec.key).read_bytes())
            restored.append(spec.key)
        return {"account_id": account_id, "day": day_str, "restored": restored, "backup_id": backup_id}


def delete_daily_snapshot(account_id: int, day: str) -> dict:
    day_str = _valid_day(day)
    with _lock:
        snap = auto_snapshots_dir() / str(account_id) / day_str
        if not snap.is_dir():
            raise ConfigError(f"автоконфиг за {day_str} не найден")
        shutil.rmtree(snap, ignore_errors=True)
        return {"deleted": f"{account_id}/{day_str}"}


def set_daily_backup_settings(enabled: bool | None = None, keep_days: int | None = None) -> dict:
    with _lock:
        st = _load_state()
        if enabled is not None:
            st["auto_backup_enabled"] = bool(enabled)
        if keep_days is not None:
            st["auto_backup_days"] = max(3, min(90, int(keep_days)))
        _save_state(st)
        pruned = prune_daily_snapshots(st["auto_backup_days"])
        return {
            "auto_backup_enabled": st["auto_backup_enabled"],
            "auto_backup_days": st["auto_backup_days"],
            "pruned": pruned,
        }


# ---------- bindings & automatic switcher ------------------------------------------------------

def set_binding(account_id: int, profile_id: str | None) -> dict:
    with _lock:
        if profile_id is not None:
            _profile_dir(profile_id)
        st = _load_state()
        if profile_id is None:
            st["bindings"].pop(str(account_id), None)
        else:
            st["bindings"][str(account_id)] = profile_id
        _save_state(st)
        return {"account_id": account_id, "profile_id": profile_id}


def set_auto_settings(auto_switch: bool | None = None, default_profile: str | None = ..., ) -> dict:
    with _lock:
        st = _load_state()
        if auto_switch is not None:
            st["auto_switch"] = bool(auto_switch)
        if default_profile is not ...:
            if default_profile is not None:
                _profile_dir(default_profile)
            st["default_profile"] = default_profile
        _save_state(st)
        return {"auto_switch": st["auto_switch"], "default_profile": st["default_profile"]}


class ConfigAutoSwitcher:
    """Watches the active Steam account and automatically applies its bound config while Dota is closed."""

    def __init__(self, publish: Callable[..., None] | None = None):
        self.publish = publish or (lambda *a, **kw: None)
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self.pending: dict | None = None

    def start(self) -> None:
        if self._thread and self._thread.is_alive():
            return
        self._stop.clear()
        self._thread = threading.Thread(target=self._loop, name="config-autoswitch", daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def sync_now(self) -> dict | None:
        """Check active Steam account once and apply its assigned profile if needed."""
        with _lock:
            st = _load_state()
            acc = active_account_id()
            if not acc:
                self.pending = None
                return None
            pid = st["bindings"].get(str(acc)) or st.get("default_profile")
            if not pid:
                self.pending = None
                return None
            try:
                pdir = _profile_dir(pid)
            except ConfigError:
                self.pending = None
                return None
            specs = [s for s in FILES if s.category in DEFAULT_CATEGORIES and (pdir / "files" / s.key).is_file()]
            if not specs:
                self.pending = None
                return None
            changed = _differs(pdir, acc, specs)
            if not changed:
                self.pending = None
                return None
            try:
                running = hero_grid.dota_running()
            except hero_grid.GridError:
                running = True
            if running:
                prof = _read_profile(pdir)
                self.pending = {"account_id": acc, "profile_id": pid, "profile_name": prof["name"] if prof else pid}
                return None
            self.pending = None
            res = apply_profile(pid, acc, categories=DEFAULT_CATEGORIES, auto=True)
            self.publish("configs", event="auto_applied", **res)
            return res

    def _loop(self) -> None:
        # Let the app finish booting before touching disk
        if self._stop.wait(4.0):
            return
        last_daily_check = 0.0
        while not self._stop.is_set():
            try:
                st = _load_state()
                if st.get("auto_switch"):
                    self.sync_now()
                else:
                    self.pending = None
                # Check daily auto-snapshots every 15 minutes (and right on startup)
                now = time.monotonic()
                if st.get("auto_backup_enabled", True) and now - last_daily_check >= 900.0:
                    last_daily_check = now
                    created = ensure_daily_snapshots()
                    if created:
                        self.publish("configs", event="daily_snapshot", created=created)
            except Exception:  # noqa: BLE001 — background watcher must never crash the API
                pass
            self._stop.wait(POLL_SECONDS)
