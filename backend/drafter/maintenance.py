"""Automatic background disk hygiene for `%LOCALAPPDATA%/DotaDrafter/data`.

Keeps the user's disk clean across updates and long-term usage without ever touching user configs,
backups, learned vision templates (`vision/learned`), or recent match history:
  - Removes already-applied installer `.exe` / `.msi` files in `data/updates` older than 15 min.
  - Removes leftover `data/matches_before_*` folders from previous patches.
  - Caps `data/vision/snapshots` + `data/vision/collected` at 120 MB (oldest files pruned first).
  - Prunes `data/gsi/*.jsonl` logs older than 45 days (and caps total at 100 MB).
  - Caps `data/d2pfx/previews` at 200 MB (oldest cached previews pruned first).
"""

from __future__ import annotations

import shutil
import time
from pathlib import Path

from . import config

UPDATE_GRACE_S = 15 * 60
VISION_CAP_BYTES = 120_000_000
GSI_MAX_AGE_S = 45 * 86400
GSI_CAP_BYTES = 100_000_000
D2PFX_PREVIEW_CAP_BYTES = 200_000_000


def _prune_dir_cap(dirs: list[Path], max_bytes: int, *, max_age_s: float | None = None, now: float | None = None) -> int:
    """Delete files older than `max_age_s` and then oldest files until total size <= `max_bytes`."""
    now = now or time.time()
    entries: list[tuple[float, int, Path]] = []
    for root in dirs:
        if not root.is_dir():
            continue
        for f in root.rglob("*"):
            if not f.is_file():
                continue
            try:
                st = f.stat()
            except OSError:
                continue
            entries.append((st.st_mtime, st.st_size, f))
    freed = 0
    keep: list[tuple[float, int, Path]] = []
    if max_age_s is not None:
        cutoff = now - max_age_s
        for mt, sz, f in entries:
            if mt < cutoff:
                try:
                    f.unlink()
                    freed += sz
                except OSError:
                    keep.append((mt, sz, f))
            else:
                keep.append((mt, sz, f))
    else:
        keep = entries

    total = sum(sz for _, sz, _ in keep)
    if total > max_bytes:
        keep.sort(key=lambda x: x[0])  # oldest first
        for mt, sz, f in keep:
            if total <= max_bytes:
                break
            try:
                f.unlink()
                total -= sz
                freed += sz
            except OSError:
                continue
    return freed


def cleanup(data_dir: Path | None = None, *, now: float | None = None) -> dict:
    """Run conservative disk cleanup inside `data_dir` (defaults to `config.DATA`)."""
    root = data_dir or config.DATA
    now = now or time.time()
    freed_updates = 0
    freed_old_matches = 0

    # 1. Remove completed installer executables in data/updates older than 15 minutes
    updates = root / "updates"
    if updates.is_dir():
        for f in updates.iterdir():
            if not f.is_file():
                continue
            if f.suffix.lower() not in (".exe", ".msi", ".sha256", ".tmp"):
                continue
            try:
                st = f.stat()
                if now - st.st_mtime >= UPDATE_GRACE_S:
                    f.unlink()
                    freed_updates += st.st_size
            except OSError:
                continue

    # 2. Remove stale matches_before_* archives from previous patches
    if root.is_dir():
        for d in root.iterdir():
            if d.is_dir() and d.name.startswith("matches_before_"):
                try:
                    sz = sum(f.stat().st_size for f in d.rglob("*") if f.is_file())
                    shutil.rmtree(d, ignore_errors=True)
                    if not d.exists():
                        freed_old_matches += sz
                except OSError:
                    continue

    # 3. Cap draft-vision snapshots & collected crops (never touches learned/ or calibration.json)
    freed_vision = _prune_dir_cap(
        [root / "vision" / "snapshots", root / "vision" / "collected"],
        VISION_CAP_BYTES,
        now=now,
    )

    # 4. Keep recent 45 days / <= 100 MB of GSI daily logs
    freed_gsi = _prune_dir_cap([root / "gsi"], GSI_CAP_BYTES, max_age_s=GSI_MAX_AGE_S, now=now)

    # 5. Cap Dota2PornFx preview image/video cache at 200 MB
    freed_previews = _prune_dir_cap([root / "d2pfx" / "previews"], D2PFX_PREVIEW_CAP_BYTES, now=now)

    total = freed_updates + freed_old_matches + freed_vision + freed_gsi + freed_previews
    return {
        "freed_bytes": total,
        "updates": freed_updates,
        "old_matches": freed_old_matches,
        "vision": freed_vision,
        "gsi": freed_gsi,
        "previews": freed_previews,
    }
