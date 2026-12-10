"""Paths and settings shared by every part of the backend.

Development: everything lives in the repository (data/, reports/, .env).
Installed app (PyInstaller bundle): read-only files (shared/, the seed data) come from the bundle,
everything the app writes goes to %LOCALAPPDATA%/DotaDrafter (Program Files is not writable).
"""

from __future__ import annotations

import json
import os
import shutil
import sys
from dataclasses import dataclass
from pathlib import Path

from dotenv import load_dotenv

FROZEN = bool(getattr(sys, "frozen", False))

if FROZEN:
    BUNDLE = Path(getattr(sys, "_MEIPASS", Path(sys.executable).parent))
    ROOT = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "DotaDrafter"
    SHARED = BUNDLE / "shared"
    SEED = BUNDLE / "seed"
else:
    ROOT = Path(__file__).resolve().parents[2]
    SHARED = ROOT / "shared"
    SEED = None
BACKEND = ROOT / "backend"
DATA = ROOT / "data"
REPORTS = ROOT / "reports"
ENV_FILE = ROOT / ".env"

load_dotenv(ENV_FILE)

OPENDOTA = "https://api.opendota.com/api"
STRATZ = "https://api.stratz.com/graphql"
VALVE_PATCHES = "https://www.dota2.com/datafeed/patchnoteslist?language=english"
USER_AGENT = "dota-drafter/0.1 (personal draft helper)"

SEED_DIRS = ("constants", "icons", "model", "stratz")
# folders of independent files: after an update, files new in the bundle (Stratz match caches,
# icons of a new hero) are added to an existing folder. The model is one unit and is only
# copied whole, so a new install never mixes two models.
SEED_MERGE = ("icons", "stratz")


def _read_json(path: Path) -> dict | list | None:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _seed_model_newer(src: Path, dst: Path) -> bool:
    """True when the installer carries a newer pre-trained model (or a newer patch) than user disk."""
    if not (src / "models.joblib").is_file():
        return False
    if not (dst / "models.joblib").is_file():
        return True
    sm = _read_json(src / "meta.json")
    dm = _read_json(dst / "meta.json")
    if not isinstance(sm, dict):
        return False
    if not isinstance(dm, dict):
        return True
    s_trained = str(sm.get("trained") or "")
    d_trained = str(dm.get("trained") or "")
    if s_trained and d_trained:
        return s_trained > d_trained
    return (src / "models.joblib").stat().st_mtime > (dst / "models.joblib").stat().st_mtime


def _latest_patch_ts(constants_dir: Path) -> int:
    data = _read_json(constants_dir / "patches.json")
    if isinstance(data, list) and data:
        try:
            return max(int(p.get("ts") or p.get("date") or 0) for p in data if isinstance(p, dict))
        except (TypeError, ValueError):
            pass
    return 0


def _seed_constants_newer(src: Path, dst: Path) -> bool:
    """True when the installer's constants have a newer patch, more heroes, or fresher files."""
    if not (dst / "heroes.json").is_file() or not (dst / "items.json").is_file():
        return True
    if _latest_patch_ts(src) > _latest_patch_ts(dst):
        return True
    sh, dh = _read_json(src / "heroes.json"), _read_json(dst / "heroes.json")
    if isinstance(sh, dict) and isinstance(dh, dict) and len(sh) > len(dh):
        return True
    try:
        return (src / "items.json").stat().st_mtime > (dst / "items.json").stat().st_mtime + 60
    except OSError:
        return False


def ensure_seed() -> list[str]:
    """Copy bundled data (constants, icons, trained model, Stratz data) into the user's data
    folder: on first start, and on app updates whenever the installer ships a newer pre-trained
    model, newer patch constants, or new icons/Stratz files. Never downgrades user-trained models."""
    if not SEED or not SEED.exists():
        return []
    copied = []
    for name in SEED_DIRS:
        src, dst = SEED / name, DATA / name
        if not src.exists():
            continue
        if not dst.exists():
            shutil.copytree(src, dst)
            copied.append(name)
        elif name == "model" and _seed_model_newer(src, dst):
            stage = DATA / "model.seed_tmp"
            if stage.exists():
                shutil.rmtree(stage, ignore_errors=True)
            shutil.copytree(src, stage)
            backup = DATA / "model.seed_old"
            if backup.exists():
                shutil.rmtree(backup, ignore_errors=True)
            try:
                dst.rename(backup)
                stage.rename(dst)
                shutil.rmtree(backup, ignore_errors=True)
                copied.append("model(updated)")
            except OSError:
                if not dst.exists() and backup.exists():
                    backup.rename(dst)
                shutil.rmtree(stage, ignore_errors=True)
        elif name == "constants" and _seed_constants_newer(src, dst):
            for f in src.rglob("*"):
                if not f.is_file():
                    continue
                target = dst / f.relative_to(src)
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(f, target)
            copied.append("constants(updated)")
        elif name in SEED_MERGE:
            added = False
            for f in src.rglob("*"):
                if not f.is_file():
                    continue
                target = dst / f.relative_to(src)
                if not target.exists() or f.stat().st_mtime > target.stat().st_mtime + 60:
                    target.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copy2(f, target)
                    added = True
            if added:
                copied.append(name)
    return copied


@dataclass(frozen=True)
class Settings:
    account_id: int | None
    stratz_token: str | None
    opendota_key: str | None
    steam_api_key: str | None = None


def settings() -> Settings:
    acc = os.getenv("DOTA_ACCOUNT_ID", "").strip()
    return Settings(
        account_id=int(acc) if acc.isdigit() else None,
        stratz_token=os.getenv("STRATZ_TOKEN", "").strip() or None,
        opendota_key=os.getenv("OPENDOTA_API_KEY", "").strip() or None,
        steam_api_key=os.getenv("STEAM_API_KEY", "").strip() or None,
    )


def write_env(**values: str) -> None:
    """Set keys in .env (keeping other lines and comments) and in the running process."""
    ENV_FILE.parent.mkdir(parents=True, exist_ok=True)
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines() if ENV_FILE.exists() else []
    for key, value in values.items():
        row = f"{key}={value}"
        for i, line in enumerate(lines):
            if line.split("=", 1)[0].strip() == key:
                lines[i] = row
                break
        else:
            lines.append(row)
        os.environ[key] = value
    ENV_FILE.write_text("\n".join(lines) + "\n", encoding="utf-8")
