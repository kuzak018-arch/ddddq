"""In-game HUD only. No draft calibration, learning, screenshots or disk writes."""
from __future__ import annotations

from collections import Counter

import cv2
import numpy as np

from . import bars, calibration, reader

SCORE = 0.81
MARGIN = 0.11
FRAMES = 3


def _separators(frame: np.ndarray) -> tuple[float, float]:
    """Fit four internal dividers on each side of the clock in Panorama height units."""
    h, w = frame.shape[:2]
    band = frame[:max(2, round(h * .04))]
    width = round(w * 1080 / h)
    strip = cv2.resize(cv2.cvtColor(band, cv2.COLOR_BGR2GRAY), (width, 43))
    # Portraits have strong vertical texture. The separators are narrow valleys
    # between them, even if a dark hero has little contrast against the HUD.
    texture = strip[7:32].astype(np.float32).std(axis=0)
    valleys = cv2.GaussianBlur(texture[None, :], (7, 1), 1.5)[0]
    gaps, pitches = np.mgrid[72:146, 46:84]
    offsets = gaps[..., None] + pitches[..., None] * np.arange(1, 5)
    mid = width // 2
    if offsets.max() + 20 >= mid - 1:
        return 106, 64
    profile = (valleys[mid:mid * 2] + valleys[:mid][::-1]) * .5
    contrast = cv2.blur(profile[None, :], (31, 1))[0] - profile
    # Ignore one occluded boundary and require the other three to agree.
    fit = np.sort(contrast[offsets], axis=-1)[..., 1:].mean(axis=-1)
    if fit.max() < 7:
        return 106, 64
    i = np.unravel_index(fit.argmax(), fit.shape)
    return float(gaps[i]), float(pitches[i])


def locate(frame: np.ndarray) -> calibration.Calibration:
    h, w = frame.shape[:2]
    runs, bottom = bars.bar_runs(frame, hud=True)
    grid = bars.fit_grid(runs, w) if len(runs) >= 6 else None
    if grid and abs(grid[0][-1] + grid[2] + grid[1][0] - w) < .02 * h and grid[0][-1] + grid[2] < w / 2:
        rad, dire, size = grid
        y = bottom
        source = "hud-bars"
    else:
        gap, pitch = _separators(frame)
        size = pitch * h / 1080
        dire = [w / 2 + (gap + i * pitch) * h / 1080 for i in range(5)]
        rad = [w - x - size for x in reversed(dire)]
        # Skip the strip above the portraits. An empty first row breaks
        # the template search because it only uses the top of each crop.
        y = round(h * 5 / 1080)
        band = frame[:max(2, round(.013 * h)), round(rad[0]):round(dire[-1] + size)]
        if band.size:
            texture = np.abs(np.diff(band.astype(np.float32), axis=1)).mean(axis=(1, 2))
            rows = np.flatnonzero(texture > max(5, .5 * texture.max()))
            if rows.size:
                y = int(rows[0]) + 1
        source = "hud-clock"

    def rect(x: float) -> list[float]:
        return [(x + .035 * size) / w, y / h, .93 * size / w, .56 * size / h]

    return calibration.Calibration(aspect=w / h, radiant=list(map(rect, rad)), dire=list(map(rect, dire)),
                                   threshold=.63, margin=MARGIN, source=source)


def read(frame: np.ndarray) -> dict:
    return reader.read(frame, locate(frame))


class Streak:
    """Only independent, consecutive and unambiguous frames count. Reject BOTH duplicate hits."""

    def __init__(self):
        self.previous = {}

    def offer(self, result: dict, side: str) -> dict[tuple[str, int], int]:
        hits = Counter(r.hero for g in ("radiant", "dire") for r in result[g] if r.hero)
        current = {}
        for group in ("radiant", "dire"):
            for i, r in enumerate(result[group]):
                if not r.hero or hits[r.hero] != 1 or r.score < SCORE or r.margin < MARGIN:
                    continue
                key = ("allies" if group == side else "enemies", i)
                prev, count = self.previous.get(key, (None, 0))
                current[key] = (r.hero, count + 1 if prev == r.hero else 1)
        self.previous = current
        return {key: hero for key, (hero, count) in current.items() if count >= FRAMES}
