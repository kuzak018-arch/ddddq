"""Hero portrait recognition by template matching (OpenCV, no neural networks).

Every slot crop and every template is brought to the same small size and compared by
  - normalised cross-correlation of blurred grey images (insensitive to brightness/contrast, so
    greyed-out ban portraits still match), and
  - hue/saturation histogram correlation (colour; skipped for bans, which are grey).
Templates: hero art shipped with the program (shared/hero-templates, the same for everyone; the
Steam CDN copy in the user's data only for heroes newer than the program), plus "learned" crops from the user's own game, saved
whenever they correct a slot. A learned crop is the strongest evidence, because it is literally
how that portrait looks on their screen.

A slot is filled only when the best score clears `threshold` and beats the runner-up by `margin`;
otherwise it stays empty (a wrong hero is worse than a blank slot).
"""

from __future__ import annotations

import time
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np

from .. import config
from ..data import constants

ICONS = config.DATA / "icons" / "heroes"        # downloaded hero art: heroes newer than the program
TEMPLATES = config.SHARED / "hero-templates"   # the same art shipped with the program (192x108)
LEARNED = config.DATA / "vision" / "learned"
CANON_W = 48           # canonical width; height follows the slot's aspect ratio
W_NCC, W_HIST = 0.75, 0.25
EMPTY_STD = 9.0        # a flat (empty / placeholder) slot has almost no texture
WRONG_HERO_SCORE = 0.6  # a learned crop is thrown out when the art says it is another hero this surely...
WRONG_HERO_GAP = 0.15   # ...and its own hero's art matches it this much worse
PLACEHOLDER_SIM = 0.92  # a crop this close to another slot of the same frame is a placeholder, not a portrait
REPEATED_SLOTS = 3      # one hero «found» in this many pick slots of a frame: a generic template
QUARANTINE = config.DATA / "vision" / "learned-quarantine"

# The finer search: the slot's upper part (above the rank plate that Dota draws over the lower half
# of a portrait: «Легенда V», «Властелин II») is looked for inside each candidate's art in full
# 3-channel colour (BGR), zoomed in up to ~1.7x and shifted anywhere (normalised cross-correlation,
# cv2.matchTemplate). Using colour instead of greyscale stops dark slate empty slots and level flags
# from matching red/fiery heroes, while the pre-normalisation texture/contrast gate rejects empty
# slots (even with Dota profile level flags) and translucent hovered («shadow») picks.
SLIDE_W = 40               # the slot is brought to this width for the search
SLIDE_TOP = 0.56           # share of the slot height searched (the plate covers the rest)
SLIDE_SCALES = (1.0, 1.14, 1.30, 1.48, 1.68)
SLIDE_CANDIDATES = 48
SLIDE_MIN_SCORE = 0.76     # measured on 534 real frames: locked heroes 0.80-0.99, noise/hovers <= 0.77
SLIDE_MIN_MARGIN = 0.08
EMPTY_FLAT_MAX = 0.46      # empty slots with level flags have 54-74% flat pixels (real heroes median 13%)
EMPTY_GRAD_MIN = 18.0      # median Sobel gradient in top portrait band (empty/hovers 5-16, real median 81)
EMPTY_DYN_MIN = 48.0       # p95-p5 luminance range (translucent hovers 20-45, real median 161)


@dataclass
class SlotResult:
    hero: int | None
    score: float
    margin: float
    candidates: list[tuple[int, float]]   # top-3 (hero, score)
    empty: bool = False


def _canon_size(aspect: float) -> tuple[int, int]:
    return CANON_W, max(8, round(CANON_W / aspect))


def _center_crop(img: np.ndarray, aspect: float) -> np.ndarray:
    h, w = img.shape[:2]
    if w / h > aspect:   # too wide: cut the sides
        nw = round(h * aspect)
        x0 = (w - nw) // 2
        return img[:, x0:x0 + nw]
    nh = round(w / aspect)
    y0 = (h - nh) // 2
    return img[y0:y0 + nh]


def _features(img_bgr: np.ndarray, aspect: float) -> tuple[np.ndarray, np.ndarray]:
    cw, ch = _canon_size(aspect)
    small = cv2.resize(_center_crop(img_bgr, aspect), (cw, ch), interpolation=cv2.INTER_AREA)
    grey = cv2.GaussianBlur(cv2.cvtColor(small, cv2.COLOR_BGR2GRAY), (3, 3), 0).astype(np.float32).ravel()
    grey -= grey.mean()
    grey /= np.linalg.norm(grey) + 1e-6
    hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist([hsv], [0, 1], None, [12, 4], [0, 180, 0, 256]).astype(np.float32).ravel()
    hist -= hist.mean()
    hist /= np.linalg.norm(hist) + 1e-6
    return grey, hist


# How the game may show the same art compared with our copy: a bit zoomed in and/or shifted (the
# portraits are slanted and the slot rects are measured, not exact). Each art template is also
# matched in these variants (zoom, horizontal shift and vertical shift as shares of its size); a
# crop that is slightly off then still finds its hero. Learned crops are exact and stay as they are.
VARIANTS = [(1.0, 0.0, 0.0), (1.15, 0.0, 0.0), (1.3, 0.0, 0.0), (1.0, -0.08, 0.0), (1.0, 0.08, 0.0),
            (1.15, -0.08, 0.0), (1.15, 0.08, 0.0), (1.0, 0.0, 0.06), (1.0, 0.0, -0.06), (1.0, -0.14, 0.0), (1.0, 0.14, 0.0)]


def _variant(img: np.ndarray, aspect: float, zoom: float, dx: float, dy: float) -> np.ndarray:
    h, w = img.shape[:2]
    ch = h / zoom
    cw = ch * aspect
    if cw > w:
        cw, ch = w, w / aspect
    x0 = int(np.clip(w / 2 + dx * w - cw / 2, 0, w - cw))
    y0 = int(np.clip(h / 2 + dy * h - ch / 2, 0, h - ch))
    return img[y0:y0 + max(1, int(ch)), x0:x0 + max(1, int(cw))]


def _read(path: Path) -> np.ndarray | None:
    data = np.fromfile(str(path), dtype=np.uint8)  # cv2.imread can't open non-ASCII paths on Windows
    img = cv2.imdecode(data, cv2.IMREAD_UNCHANGED)
    if img is None:
        return None
    if img.ndim == 3 and img.shape[2] == 4:  # transparent PNG: flatten on black like the game UI
        alpha = img[:, :, 3:4].astype(np.float32) / 255
        img = (img[:, :, :3].astype(np.float32) * alpha).astype(np.uint8)
    return img


def template_path(key: str) -> Path | None:
    """The hero's art: the copy shipped with the program, else the downloaded one."""
    return next(iter(template_paths(key)), None)


def template_paths(key: str) -> list[Path]:
    """All copies of the hero's art: the one shipped with the program and the one downloaded from the
    CDN (newer when Valve redrew the hero; both are templates, the better match wins)."""
    return [p for p in (TEMPLATES / f"{key}.jpg", ICONS / f"{key}.png") if p.exists()]


def has_templates() -> bool:
    return TEMPLATES.exists() or ICONS.exists()


@lru_cache(maxsize=16)
def _art(aspect_key: float) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    """Feature matrices of the art templates alone (every hero in every VARIANT) at one aspect."""
    ids, greys, hists = [], [], []
    for h in constants.hero_index():
        for art in template_paths(h["key"]):
            img = _read(art)
            if img is None:
                continue
            for v in VARIANTS:
                g, hh = _features(_variant(img, aspect_key, *v), aspect_key)
                ids.append(h["id"])
                greys.append(g)
                hists.append(hh)
    if not ids:
        return np.zeros(0, int), np.zeros((0, 1), np.float32), np.zeros((0, 1), np.float32)
    return np.array(ids), np.stack(greys), np.stack(hists)


def _slide_prep(img_bgr: np.ndarray, width: int) -> np.ndarray:
    bgr = cv2.cvtColor(img_bgr, cv2.COLOR_GRAY2BGR) if img_bgr.ndim == 2 else img_bgr[:, :, :3]
    h = max(4, int(round(width * bgr.shape[0] / bgr.shape[1])))
    return cv2.GaussianBlur(cv2.resize(bgr, (width, h), interpolation=cv2.INTER_AREA), (3, 3), 0)


def _same_art(a: np.ndarray, b: np.ndarray) -> bool:
    """True when the shipped template and the downloaded CDN icon are essentially the same picture."""
    sa = cv2.resize(a, (24, 14), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    sb = cv2.resize(b, (24, 14), interpolation=cv2.INTER_AREA).astype(np.float32).ravel()
    sa -= sa.mean()
    sb -= sb.mean()
    denom = (np.linalg.norm(sa) * np.linalg.norm(sb)) + 1e-6
    return float((sa @ sb) / denom) >= 0.97


@lru_cache(maxsize=4)
def _slide_art() -> dict[int, list[np.ndarray]]:
    """Every hero's art (deduplicated when shipped and CDN copies match), BGR, at each search scale."""
    out: dict[int, list[np.ndarray]] = {}
    for h in constants.hero_index():
        kept: list[np.ndarray] = []
        for art in template_paths(h["key"]):
            img = _read(art)
            if img is None:
                continue
            if any(_same_art(img, prev) for prev in kept):
                continue
            kept.append(img)
            out.setdefault(h["id"], []).extend(_slide_prep(img, int(round(SLIDE_W * s))) for s in SLIDE_SCALES)
    return out


def _slide_target(crop_bgr: np.ndarray) -> np.ndarray:
    small = _slide_prep(crop_bgr, SLIDE_W)
    top = small[: max(4, int(small.shape[0] * SLIDE_TOP))]
    # Trim 2px slanted left/right borders when wide enough
    return top[:, 2:-2] if top.shape[1] >= 12 else top


def _is_empty_or_hover(crop_bgr: np.ndarray) -> bool:
    """Reject empty slots (including those with Dota profile level flags) and translucent hovered
    («shadow») picks before template normalisation erases their low contrast."""
    h, w = crop_bgr.shape[:2]
    y0, y1 = int(h * 0.04), max(4, int(h * 0.58))
    x0, x1 = int(w * 0.10), max(4, int(w * 0.90))
    inner = crop_bgr[y0:y1, x0:x1]
    if inner.size == 0:
        return True
    g = cv2.cvtColor(inner, cv2.COLOR_BGR2GRAY).astype(np.float32) if inner.ndim == 3 else inner.astype(np.float32)
    if float(g.std()) < EMPTY_STD:
        return True
    p5, p95 = np.percentile(g, [5, 95])
    dyn = float(p95 - p5)
    if dyn < EMPTY_DYN_MIN:
        return True
    gx = cv2.Sobel(g, cv2.CV_32F, 1, 0, ksize=3)
    gy = cv2.Sobel(g, cv2.CV_32F, 0, 1, ksize=3)
    grad = np.hypot(gx, gy)
    flat = float((grad < 18.0).mean())
    grad_med = float(np.median(grad))
    # Empty slots with profile level flags have a large flat dark-slate background and weak median gradient,
    # whereas high-contrast bright/smooth heroes (e.g. KotL, Witch Doctor) have dyn > 150 or strong gradient.
    if flat >= EMPTY_FLAT_MAX and grad_med < 24.0 and dyn < 150.0:
        return True
    if grad_med < EMPTY_GRAD_MIN and dyn < 120.0:
        return True
    return False


def _slide_score(target: np.ndarray, templates: list[np.ndarray]) -> float:
    best = -1.0
    for t in templates:
        if t.shape[0] < target.shape[0] or t.shape[1] < target.shape[1]:
            continue
        v = float(cv2.matchTemplate(t, target, cv2.TM_CCOEFF_NORMED).max())
        if v > best:
            best = v
    return best


def _contradicts(art_ids: np.ndarray, art_grey: np.ndarray, hero_id: int, grey_feature: np.ndarray) -> bool:
    """The crop clearly shows another hero by the art templates: it was filed under the wrong name
    (a mislabelled slot). Without art for comparison nothing is judged."""
    if not len(art_ids):
        return False
    score = art_grey @ grey_feature
    best_hero, best, own = None, -9.0, -9.0
    for hid, sc in zip(art_ids.tolist(), score.tolist()):
        if sc > best:
            best_hero, best = hid, sc
        if hid == hero_id and sc > own:
            own = sc
    return best_hero != hero_id and best >= WRONG_HERO_SCORE and own < best - WRONG_HERO_GAP


class TemplateBank:
    """Feature matrices for all heroes at one slot aspect ratio. `exclude`: skip templates learned
    automatically from that draft (its frames must not be judged by crops taken from them)."""

    def __init__(self, aspect: float, exclude: str | None = None):
        self.aspect = aspect
        art_ids, art_grey, art_hist = _art(aspect)
        ids, greys, hists = list(art_ids.tolist()), list(art_grey), list(art_hist)
        # learned crops: how a portrait looks in the user's game, but only those that really are the
        # hero they are filed under: one wrong crop would otherwise win for every later look-alike
        self.dropped = 0
        self.learned_slide: dict[int, list[np.ndarray]] = {}   # the user's crops, as they are, for the finer search
        self._cache: dict[bytes, SlotResult] = {}
        for h in constants.hero_index():
            learned = sorted((LEARNED / str(h["id"])).glob("*.png"))
            if exclude:
                learned = [p for p in learned if not p.name.startswith(f"{exclude}__")]
            for p in learned:
                crop = _read(p)
                if crop is None:
                    continue
                g, hh = _features(crop, aspect)
                if _contradicts(art_ids, art_grey, h["id"], g):
                    self.dropped += 1
                    continue
                ids.append(h["id"])
                greys.append(g)
                hists.append(hh)
                self.learned_slide.setdefault(h["id"], []).append(_slide_prep(crop, SLIDE_W))
        self.ids = np.array(ids)
        self.grey = np.stack(greys)
        self.hist = np.stack(hists)
        self.learned = {int(p.name) for p in LEARNED.glob("*") if p.is_dir() and any(p.glob("*.png"))} \
            if LEARNED.exists() else set()

    def quick(self, crop_bgr: np.ndarray, ban: bool = False) -> list[tuple[int, float]]:
        """The quick comparison: every hero's best template score, best first."""
        g, hh = _features(crop_bgr, self.aspect)
        score = self.grey @ g if ban else W_NCC * (self.grey @ g) + W_HIST * (self.hist @ hh)
        best: dict[int, float] = {}
        for hid, s in zip(self.ids.tolist(), score.tolist()):   # several templates per hero: keep the best
            if s > best.get(hid, -9):
                best[hid] = s
        return sorted(best.items(), key=lambda kv: -kv[1])

    def match(self, crop_bgr: np.ndarray, threshold: float, margin: float, ban: bool = False) -> SlotResult:
        grey_raw = cv2.cvtColor(crop_bgr, cv2.COLOR_BGR2GRAY)
        if grey_raw.std() < EMPTY_STD:
            return SlotResult(None, 0.0, 0.0, [], empty=True)
        if not ban and _is_empty_or_hover(crop_bgr):
            return SlotResult(None, 0.0, 0.0, [], empty=True)
        ranked = self.quick(crop_bgr, ban)
        if ban:   # greyed-out ban portraits: the quick comparison on brightness alone
            (h1, s1), (_, s2) = ranked[0], ranked[1]
            ok = s1 >= threshold and s1 - s2 >= margin
            return SlotResult(h1 if ok else None, round(s1, 4), round(s1 - s2, 4), [(h, round(s, 4)) for h, s in ranked[:3]])
        # the same portrait in the next frames: the answer is kept (the finer search is the slow part)
        key = cv2.resize(grey_raw, (16, 10), interpolation=cv2.INTER_AREA).__floordiv__(12).tobytes() + \
            f"{threshold:.3f}{margin:.3f}".encode()
        if (hit := self._cache.get(key)) is not None:
            return hit
        target = _slide_target(crop_bgr)
        art = _slide_art()
        fine = []
        for hid, _ in ranked[:SLIDE_CANDIDATES]:
            v = _slide_score(target, art.get(hid, []))
            learned = self.learned_slide.get(hid)
            if learned:
                v = max(v, _slide_score(target, learned))
            fine.append((hid, v))
        fine.sort(key=lambda kv: -kv[1])
        (h1, s1), (_, s2) = fine[0], fine[1]
        # the calibration's limits are for the quick score: stricter ones (cautious) raise the finer ones gently
        need_score = SLIDE_MIN_SCORE + max(0.0, threshold - 0.55) * 0.6
        need_margin = max(SLIDE_MIN_MARGIN, margin)
        ok = s1 >= need_score and s1 - s2 >= need_margin
        res = SlotResult(h1 if ok else None, round(s1, 4), round(s1 - s2, 4), [(h, round(s, 4)) for h, s in fine[:3]])
        if len(self._cache) > 256:
            self._cache.clear()
        self._cache[key] = res
        return res


@lru_cache(maxsize=16)
def _bank(aspect_key: float, version: float, exclude: str | None) -> TemplateBank:
    return TemplateBank(aspect_key, exclude)


_learned_version = 0.0


def reload() -> None:
    """Forget the cached template banks (the art on disk changed)."""
    _art.cache_clear()
    _slide_art.cache_clear()
    _bank.cache_clear()


def bank(aspect: float, exclude: str | None = None) -> TemplateBank:
    """Banks are cached per slot aspect (rounded) and rebuilt when a learned template is added."""
    return _bank(round(aspect, 2), _learned_version, exclude)


def contradicts_art(hero_id: int, crop_bgr: np.ndarray) -> bool:
    """Would this crop, filed under hero_id, be thrown out: the art says it is another hero."""
    aspect = round(crop_bgr.shape[1] / crop_bgr.shape[0], 2)
    art_ids, art_grey, _ = _art(aspect)
    g, _ = _features(crop_bgr, aspect)
    return _contradicts(art_ids, art_grey, hero_id, g)


def looks_like_another_slot(crop_bgr: np.ndarray, others: list[np.ndarray]) -> bool:
    """The crop is nearly the same picture as another slot of its frame: an empty or placeholder
    slot (they all look alike), never a hero's portrait (no two slots show the same hero)."""
    aspect = crop_bgr.shape[1] / crop_bgr.shape[0]
    g, _ = _features(crop_bgr, aspect)
    for o in others:
        if o is crop_bgr or not o.size:
            continue
        og, _ = _features(o, aspect)
        if float(g @ og) >= PLACEHOLDER_SIM:
            return True
    return False


def quarantine(hero_id: int) -> int:
    """Move the hero's learned portraits aside (they matched slots of other heroes): returns how many."""
    global _learned_version
    src = LEARNED / str(hero_id)
    files = list(src.glob("*.png")) if src.exists() else []
    if not files:
        return 0
    dst = QUARANTINE / str(hero_id)
    dst.mkdir(parents=True, exist_ok=True)
    for f in files:
        f.replace(dst / f.name)
    _learned_version = time.time()
    return len(files)


def learn(hero_id: int, crop_bgr: np.ndarray, tag: str | None = None, others: list[np.ndarray] | None = None) -> Path | None:
    """Save how this hero's portrait looks in the user's game; used as a template from now on.
    `tag`: the draft an automatic template came from (see TemplateBank's exclude). `others`: the
    frame's other slots. None: not saved — the crop is another hero by the art (a mislabelled
    slot), or it looks like another slot of the frame (a placeholder)."""
    global _learned_version
    if contradicts_art(hero_id, crop_bgr) or (others and looks_like_another_slot(crop_bgr, others)):
        return None
    folder = LEARNED / str(hero_id)
    folder.mkdir(parents=True, exist_ok=True)
    prefix = f"{tag}__" if tag else ""
    path = folder / f"{prefix}{int(time.time() * 1000)}.png"
    ok, buf = cv2.imencode(".png", crop_bgr)
    if not ok:
        raise ValueError("не удалось сохранить вырезку")
    buf.tofile(str(path))
    _learned_version = time.time()
    return path
