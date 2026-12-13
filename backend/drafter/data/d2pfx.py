"""Dota2PornFxWeb (https://h6rd.github.io/Dota2PornFxWeb/) community VPK catalog inside the app.

Reads the public catalog JSONs from GitHub (h6rd/Dota2PornFxWeb mods.json + downloads.json and
h6rd/Dota2PornFx manifest.json), caches previews on disk (served through this backend for CSP),
and downloads selected single-file VPK / ZIP packs with SHA-256 verification before handing them
to game_mods.install (which enforces every safety check: Dota closed, free pakNN_dir.vpk, backup/manifest).
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.parse import quote

import httpx

from .. import config

SITE = "https://h6rd.github.io/Dota2PornFxWeb/"
MODS_URLS = (
    "https://raw.githubusercontent.com/h6rd/Dota2PornFxWeb/main/assets/data/mods.json",
    "https://cdn.jsdelivr.net/gh/h6rd/Dota2PornFxWeb@main/assets/data/mods.json",
)
MANIFEST_URLS = (
    "https://raw.githubusercontent.com/h6rd/Dota2PornFx/main/manifest.json",
    "https://huggingface.co/datasets/hrdq/Dota2PornFx/resolve/main/manifest.json",
    "https://cdn.jsdelivr.net/gh/h6rd/Dota2PornFx@main/manifest.json",
)
HF_FILES_BASE = "https://huggingface.co/datasets/hrdq/Dota2PornFx/resolve/main/assets/files/"
GH_FILES_BASE = "https://raw.githubusercontent.com/h6rd/Dota2PornFxWeb/main/assets/files/"
DOWNLOADS_URLS = (
    "https://raw.githubusercontent.com/h6rd/Dota2PornFxWeb/main/assets/data/downloads.json",
    "https://cdn.jsdelivr.net/gh/h6rd/Dota2PornFxWeb@main/assets/data/downloads.json",
)
PREVIEW_BASES = (
    "https://raw.githubusercontent.com/h6rd/Dota2PornFxWeb/main/assets/previews/",
    "https://huggingface.co/datasets/hrdq/Dota2PornFx/resolve/main/assets/previews/",
    "https://raw.githubusercontent.com/h6rd/Dota2PornFxWeb/mirror/assets/previews/",
    "https://cdn.jsdelivr.net/gh/h6rd/Dota2PornFxWeb@mirror/assets/previews/",
)

DIR = config.DATA / "d2pfx"
CATALOG_V = 3
CATALOG_TTL = 30 * 60
PREVIEW_CACHE_MAX = 200_000_000
MAX_DOWNLOAD = 1_500_000_000
PREFETCH = 6

CATEGORY_LABELS: dict[str, str] = {
    "heroes": "Герои",
    "shaders": "Шейдеры",
    "terrains": "Ландшафты",
    "trees": "Деревья",
    "huds": "HUD",
    "creeps": "Крипы",
    "neutral-creeps": "Нейтралы",
    "towers": "Вышки",
    "roshan": "Рошан",
    "ancient": "Трон",
    "tormentor": "Терзатель",
    "wards": "Варды",
    "couriers": "Курьеры",
    "emblems": "Эмблемы",
    "versus-screens": "Экраны VS",
    "mega-kill": "Мега-убийства",
    "announcers": "Анонсеры",
    "music": "Музыка",
    "cursors": "Курсоры",
    "item-effects": "Эффекты предметов",
    "item-icons": "Иконки предметов",
    "hero-icons": "Иконки героев",
    "hero-items": "Вещи героев",
    "herofx": "Эффекты героев",
    "hero-sounds": "Звуки героев",
    "sounds": "Звуки",
    "ti-bp-effects": "Эффекты TI / BP",
    "creep-deny": "Денай крипов",
    "ranged-attack": "Дальние атаки",
    "pedestal": "Пьедесталы",
    "parts": "Элементы интерфейса",
    "river": "Река",
    "ranks": "Ранги",
    "pings": "Пинги",
    "high-five": "Дай пять",
    "backgrounds": "Фоны",
    "fonts": "Шрифты",
    "packs": "Паки",
    "other": "Другое",
}
PRIORITY_CATEGORIES = [
    "heroes", "shaders", "terrains", "trees", "huds", "creeps", "towers", "roshan",
    "ancient", "wards", "couriers", "emblems", "item-effects", "herofx", "ti-bp-effects",
    "music", "announcers", "mega-kill", "cursors", "parts", "other",
]
SECTIONS: list[tuple[str, str, tuple[str, ...]]] = [
    ("heroes", "Герои и скины", ("heroes", "herofx", "hero-icons", "hero-items", "ranged-attack")),
    ("map", "Карта и ландшафт", ("terrains", "shaders", "trees", "river", "creeps", "neutral-creeps", "towers", "roshan", "ancient", "tormentor", "wards", "couriers")),
    ("audio", "Звуки и музыка", ("music", "announcers", "mega-kill", "hero-sounds", "sounds")),
    ("ui", "Интерфейс и HUD", ("huds", "parts", "cursors", "versus-screens", "backgrounds", "fonts", "item-icons", "ranks", "pings", "pedestal")),
    ("effects", "Эффекты", ("item-effects", "ti-bp-effects", "emblems", "creep-deny", "high-five")),
    ("other", "Паки и разное", ("packs", "other")),
]
CATEGORY_TO_SECTION: dict[str, str] = {c: sid for sid, _, cats in SECTIONS for c in cats}
SECTION_LABELS: dict[str, str] = {sid: label for sid, label, _ in SECTIONS}
SKIP_CATEGORIES = {"tools", "sites", "guides", "news", "optimization"}
_SAFE_ID = re.compile(r"^[0-9a-f]{16}$")


class CatalogError(RuntimeError):
    pass


_client: httpx.Client | None = None
_client_lock = threading.Lock()
_catalog_lock = threading.Lock()
_catalog_mem: tuple[float, dict] | None = None
_pool = ThreadPoolExecutor(max_workers=PREFETCH, thread_name_prefix="d2pfx")
_preview_locks: dict[str, threading.Lock] = {}


def _http() -> httpx.Client:
    global _client
    with _client_lock:
        if _client is None:
            _client = httpx.Client(
                timeout=30.0,
                follow_redirects=True,
                limits=httpx.Limits(max_connections=12, max_keepalive_connections=12),
                headers={"User-Agent": f"{config.USER_AGENT} (Dota Drafter; mod catalog)"},
            )
        return _client


def _fetch_json_first(urls: tuple[str, ...]) -> dict:
    last_err: Exception | None = None
    for url in urls:
        try:
            r = _http().get(url)
            if r.status_code == 200:
                return r.json()
            last_err = CatalogError(f"HTTP {r.status_code}")
        except (httpx.HTTPError, ValueError) as e:
            last_err = e
    raise CatalogError(f"Dota2PornFxWeb не ответил: {last_err}")


def _mod_id(category: str, file_name: str) -> str:
    return hashlib.sha1(f"{category}/{file_name}".encode("utf-8")).hexdigest()[:16]


def _extract_author(item: dict) -> str:
    for link in item.get("links") or []:
        if link.get("type") == "author" and link.get("url"):
            return str(link["url"]).strip()
    for link in item.get("links") or []:
        if link.get("type") == "source" and link.get("url"):
            url = str(link["url"]).strip()
            return re.sub(r"^https?://(www\.)?", "", url).split("/")[0]
    return "Сообщество"


def _iter_category_items(raw) -> list[tuple[str | None, dict]]:
    if isinstance(raw, list):
        return [(None, it) for it in raw if isinstance(it, dict)]
    if isinstance(raw, dict) and isinstance(raw.get("groups"), list):
        out = []
        for grp in raw["groups"]:
            if not isinstance(grp, dict):
                continue
            gname = grp.get("name") or grp.get("id")
            for it in grp.get("mods") or []:
                if isinstance(it, dict):
                    out.append((gname, it))
        return out
    return []


def _extract_preview_extras(item: dict) -> tuple[str | None, str | None]:
    """Return `(relative_mp4_path, external_video_url)` from a mod's `links` array."""
    rel_video: str | None = None
    ext_url: str | None = None
    for link in item.get("links") or []:
        if not isinstance(link, dict) or link.get("type") != "preview":
            continue
        u = str(link.get("url") or "").strip()
        if not u:
            continue
        if u.lower().startswith("assets/previews/") and u.lower().endswith((".mp4", ".webm")) and ".." not in u:
            rel_video = u[len("assets/previews/"):].lstrip("/")
        elif u.lower().startswith(("https://www.youtube.com/", "https://youtube.com/", "https://youtu.be/")):
            ext_url = u
    return rel_video, ext_url


def _expand_variants(it: dict) -> list[dict]:
    """Expand Dota2PornFxWeb items with `styles` (multi-variant mods like Simple Dark Terrain Minify)
    into individual installable entries while keeping regular single-file items as-is."""
    styles = it.get("styles")
    if isinstance(styles, list) and styles:
        base_name = str(it.get("name") or "").strip()
        out: list[dict] = []
        for st in styles:
            if not isinstance(st, dict):
                continue
            fname = str(st.get("file") or "").strip()
            if not fname:
                continue
            slabel = str(st.get("label") or "").strip()
            merged = {
                **it,
                "name": f"{base_name} · {slabel}" if (base_name and slabel) else (base_name or slabel),
                "file": fname,
                "preview": st.get("preview") or it.get("preview"),
            }
            out.append(merged)
        if out:
            return out
    return [it]


def _build_catalog(mods_json: dict, manifest_json: dict, downloads_json: dict) -> dict:
    # Index manifest files by (category, name.lower()) and fallback by name.lower()
    by_cat_name: dict[tuple[str, str], dict] = {}
    by_name: dict[str, dict] = {}
    for f in manifest_json.get("files") or []:
        if not isinstance(f, dict) or not f.get("url"):
            continue
        cat = str(f.get("category") or "").lower()
        name = str(f.get("name") or "").lower()
        if name:
            by_cat_name[(cat, name)] = f
            by_name.setdefault(name, f)

    items: list[dict] = []
    seen_ids: set[str] = set()
    mods_data = mods_json.get("modsData") or {}
    for category, raw in mods_data.items():
        if category in SKIP_CATEGORIES:
            continue
        for group_name, raw_it in _iter_category_items(raw):
            for it in _expand_variants(raw_it):
                file_name = str(it.get("file") or "").strip()
                name = str(it.get("name") or "").strip()
                if not file_name or not name:
                    continue
                if not file_name.lower().endswith((".zip", ".vpk")):
                    continue
                mf = by_cat_name.get((category.lower(), file_name.lower())) or by_name.get(file_name.lower())
                if not mf or not mf.get("url"):
                    continue
                mid = _mod_id(category, file_name)
                if mid in seen_ids:
                    continue
                seen_ids.add(mid)
                dl_key = f"{category}/{name}"
                downloads = int(downloads_json.get(dl_key) or downloads_json.get(f"{category}/{Path(file_name).stem}") or 0)
                tags_raw = it.get("tags") if isinstance(it.get("tags"), dict) else {}
                tags = [k for k, v in tags_raw.items() if v is True]
                preview = str(it.get("preview") or "").strip() or None
                rel_video, ext_video_url = _extract_preview_extras(it)
                if preview and preview.lower().endswith((".mp4", ".webm")):
                    rel_video = rel_video or f"{category}/{preview}"
                    preview = None
                meta = it.get("meta") if isinstance(it.get("meta"), dict) else {}
                rel_asset = quote(f"{category}/{file_name}", safe="/")
                mirror_urls = [
                    str(mf["url"]),
                    HF_FILES_BASE + rel_asset,
                    GH_FILES_BASE + rel_asset,
                ]
                items.append({
                    "id": mid,
                    "name": name,
                    "section": CATEGORY_TO_SECTION.get(category, "other"),
                    "category": category,
                    "category_label": CATEGORY_LABELS.get(category, category),
                    "group": group_name,
                    "author": _extract_author(it),
                    "date": int(meta.get("date") or 0),
                    "downloads": downloads,
                    "size": int(mf.get("size") or 0),
                    "sha256": mf.get("sha256") or None,
                    "file": file_name,
                    "preview": preview,
                    "has_preview": bool(preview),
                    "preview_video": rel_video,
                    "has_video": bool(rel_video),
                    "preview_url": ext_video_url,
                    "tags": tags,
                    "url": str(mf["url"]),
                    "mirrors": mirror_urls,
                })

    cat_counts: dict[str, int] = {}
    for x in items:
        cat_counts[x["category"]] = cat_counts.get(x["category"], 0) + 1
    ordered_cats = [c for c in PRIORITY_CATEGORIES if c in cat_counts] + sorted(
        c for c in cat_counts if c not in PRIORITY_CATEGORIES
    )
    categories = [
        {"id": c, "label": CATEGORY_LABELS.get(c, c), "section": CATEGORY_TO_SECTION.get(c, "other"), "count": cat_counts[c]}
        for c in ordered_cats
    ]
    sections = []
    for sid, slabel, scats in SECTIONS:
        sec_cats = [c for c in categories if c["section"] == sid]
        if sec_cats:
            sections.append({
                "id": sid,
                "label": slabel,
                "count": sum(c["count"] for c in sec_cats),
                "categories": sec_cats,
            })
    return {
        "v": CATALOG_V,
        "fetched": int(time.time()),
        "total": len(items),
        "sections": sections,
        "categories": categories,
        "items": items,
        "by_id": {x["id"]: x for x in items},
    }


def load_catalog(*, force: bool = False) -> dict:
    global _catalog_mem
    with _catalog_lock:
        if not force and _catalog_mem and (time.time() - _catalog_mem[0] < CATALOG_TTL):
            return _catalog_mem[1]
        cache_file = DIR / "catalog.json"
        if not force and cache_file.exists() and (time.time() - cache_file.stat().st_mtime < CATALOG_TTL):
            try:
                data = json.loads(cache_file.read_text(encoding="utf-8"))
                if data.get("v") == CATALOG_V:
                    data["by_id"] = {x["id"]: x for x in data.get("items") or []}
                    _catalog_mem = (cache_file.stat().st_mtime, data)
                    return data
            except (OSError, ValueError):
                pass
        if os.environ.get("DRAFTER_NO_NET") == "1":
            if cache_file.exists():
                data = json.loads(cache_file.read_text(encoding="utf-8"))
                data["by_id"] = {x["id"]: x for x in data.get("items") or []}
                return {**data, "stale": True}
            raise CatalogError("нет локального кэша каталога Dota2PornFx")
        try:
            mods_json = _fetch_json_first(MODS_URLS)
            manifest_json = _fetch_json_first(MANIFEST_URLS)
            try:
                downloads_json = _fetch_json_first(DOWNLOADS_URLS)
            except CatalogError:
                downloads_json = {}
            data = _build_catalog(mods_json, manifest_json, downloads_json)
        except CatalogError:
            if cache_file.exists():
                data = json.loads(cache_file.read_text(encoding="utf-8"))
                data["by_id"] = {x["id"]: x for x in data.get("items") or []}
                return {**data, "stale": True}
            raise
        DIR.mkdir(parents=True, exist_ok=True)
        save_copy = {k: v for k, v in data.items() if k != "by_id"}
        tmp = cache_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(save_copy, ensure_ascii=False), encoding="utf-8")
        os.replace(tmp, cache_file)
        _catalog_mem = (time.time(), data)
        return data


def _ensure_sections(cat: dict) -> dict:
    """Backfill `section` and `sections` on older cached catalog.json files without re-downloading."""
    if cat.get("sections"):
        return cat
    for it in cat.get("items") or []:
        it.setdefault("section", CATEGORY_TO_SECTION.get(it["category"], "other"))
    cats = []
    for c in cat.get("categories") or []:
        cats.append({**c, "section": CATEGORY_TO_SECTION.get(c["id"], "other")})
    sections = []
    for sid, slabel, _ in SECTIONS:
        sec_cats = [c for c in cats if c["section"] == sid]
        if sec_cats:
            sections.append({"id": sid, "label": slabel, "count": sum(c["count"] for c in sec_cats), "categories": sec_cats})
    cat["categories"] = cats
    cat["sections"] = sections
    return cat


def _hero_alias_terms(token: str) -> list[str]:
    """Expand Russian hero names/nicknames (e.g. 'пудж', 'сф', 'антимаг') to English hero names for mod search."""
    if len(token) < 2:
        return [token]
    try:
        from . import constants
        heroes = constants.hero_index()
    except Exception:
        return [token]
    out = [token]
    for h in heroes:
        rus = [a.lower() for a in (h.get("ru") or [])]
        if any(token == r or (len(token) >= 3 and r.startswith(token)) for r in rus):
            en = h["name"].lower()
            if en not in out:
                out.append(en)
                # Also allow without hyphen (e.g. Anti-Mage -> anti mage)
                plain = en.replace("-", " ")
                if plain != en:
                    out.append(plain)
    return out


def meta(*, force: bool = False) -> dict:
    cat = _ensure_sections(load_catalog(force=force))
    return {
        "site": SITE,
        "total": cat["total"],
        "sections": cat["sections"],
        "categories": cat["categories"],
        "fetched": cat.get("fetched"),
        "stale": bool(cat.get("stale")),
    }


def _public_item(it: dict) -> dict:
    return {k: v for k, v in it.items() if k not in ("url", "mirrors", "preview", "preview_video")}


def search(category: str = "", q: str = "", sort: str = "downloads", page: int = 1, limit: int = 24,
           section: str = "") -> dict:
    cat = _ensure_sections(load_catalog())
    items = cat["items"]
    if section:
        items = [x for x in items if x.get("section") == section]
    if category:
        items = [x for x in items if x["category"] == category]
    if q.strip():
        tokens = [t for t in q.strip().lower().split() if t]
        expanded = [_hero_alias_terms(t) for t in tokens]

        def matches(x: dict) -> bool:
            hay = f"{x['name']} {x['author']} {x.get('group') or ''} {x['category_label']} {x['category']}".lower()
            hay_plain = hay.replace("-", " ")
            return all(any(term in hay or term in hay_plain for term in group) for group in expanded)

        items = [x for x in items if matches(x)]
    if sort == "new":
        items = sorted(items, key=lambda x: (-x["date"], -x["downloads"], x["name"].lower()))
    elif sort == "name":
        items = sorted(items, key=lambda x: x["name"].lower())
    else:
        items = sorted(items, key=lambda x: (-x["downloads"], -x["date"], x["name"].lower()))
    total = len(items)
    start = max(0, (page - 1) * limit)
    chunk = items[start:start + limit]
    # Prefetch previews for this page in background
    for it in chunk:
        if it.get("has_preview"):
            _pool.submit(_prefetch_preview, it["id"])
    return {
        "items": [_public_item(x) for x in chunk],
        "total": total,
        "page": page,
        "has_more": start + len(chunk) < total,
        "stale": bool(cat.get("stale")),
    }


def _preview_path(mod_id: str) -> Path:
    return DIR / "previews" / f"{mod_id}.webp"


def _prefetch_preview(mod_id: str) -> None:
    try:
        if not _preview_path(mod_id).exists():
            preview(mod_id)
    except Exception:
        pass


def preview(mod_id: str) -> tuple[bytes, str]:
    if not _SAFE_ID.match(mod_id):
        raise CatalogError("некорректный идентификатор мода")
    p = _preview_path(mod_id)
    if p.exists():
        return p.read_bytes(), "image/webp"
    cat = load_catalog()
    it = cat["by_id"].get(mod_id)
    if not it or not it.get("preview"):
        raise CatalogError("у этого мода нет превью")
    with _client_lock:
        lk = _preview_locks.setdefault(mod_id, threading.Lock())
    with lk:
        if p.exists():
            return p.read_bytes(), "image/webp"
        rel = quote(f"{it['category']}/{it['preview']}", safe="/")
        for base in PREVIEW_BASES:
            try:
                r = _http().get(base + rel)
                if r.status_code == 200 and r.content:
                    p.parent.mkdir(parents=True, exist_ok=True)
                    tmp = p.with_suffix(".tmp")
                    tmp.write_bytes(r.content)
                    os.replace(tmp, p)
                    return r.content, r.headers.get("content-type", "image/webp").split(";")[0]
            except httpx.HTTPError:
                continue
        raise CatalogError("превью не нашлось")


def _preview_video_path(mod_id: str, ext: str = ".mp4") -> Path:
    return DIR / "previews" / f"{mod_id}{ext}"


def preview_video_file(mod_id: str) -> tuple[Path, str]:
    """Return local cached video preview file path and MIME type for a mod with `.mp4`/`.webm` preview."""
    if not _SAFE_ID.match(mod_id):
        raise CatalogError("некорректный идентификатор мода")
    cat = load_catalog()
    it = cat["by_id"].get(mod_id)
    rel_raw = (it or {}).get("preview_video")
    if not rel_raw:
        raise CatalogError("у этого мода нет видео-превью")
    ext = ".webm" if str(rel_raw).lower().endswith(".webm") else ".mp4"
    mime = "video/webm" if ext == ".webm" else "video/mp4"
    p = _preview_video_path(mod_id, ext)
    if p.exists():
        return p, mime
    with _client_lock:
        lk = _preview_locks.setdefault(f"vid-{mod_id}", threading.Lock())
    with lk:
        if p.exists():
            return p, mime
        rel = quote(str(rel_raw), safe="/")
        for base in PREVIEW_BASES:
            try:
                r = _http().get(base + rel, timeout=45.0)
                if r.status_code == 200 and r.content and len(r.content) <= 40_000_000:
                    p.parent.mkdir(parents=True, exist_ok=True)
                    tmp = p.with_suffix(".tmp")
                    tmp.write_bytes(r.content)
                    os.replace(tmp, p)
                    return p, mime
            except httpx.HTTPError:
                continue
        raise CatalogError("видео-превью не нашлось")


def download_mod(mod_id: str, dest_dir: Path) -> tuple[Path, dict]:
    """Download a mod's .zip/.vpk from GitHub Releases with automatic Hugging Face mirror
    fallback, verifying size limit and SHA-256 against manifest.json."""
    if not _SAFE_ID.match(mod_id):
        raise CatalogError("некорректный идентификатор мода")
    cat = load_catalog()
    it = cat["by_id"].get(mod_id)
    if not it:
        raise CatalogError("мод не найден в каталоге")
    if it["size"] and it["size"] > MAX_DOWNLOAD:
        raise CatalogError("файл больше 1,5 ГБ")
    ext = Path(it["file"]).suffix.lower()
    if ext not in (".zip", ".vpk"):
        raise CatalogError("поддерживаются только .zip и .vpk")
    dest_dir.mkdir(parents=True, exist_ok=True)
    out = dest_dir / f"d2pfx-{mod_id}-{os.getpid()}-{time.time_ns()}{ext}"

    rel_asset = quote(f"{it['category']}/{it['file']}", safe="/")
    urls: list[str] = []
    for u in [*(it.get("mirrors") or []), it.get("url"), HF_FILES_BASE + rel_asset, GH_FILES_BASE + rel_asset]:
        if u and u not in urls:
            urls.append(u)

    expected_sha = (it.get("sha256") or "").lower()
    last_err: Exception | None = None
    stream_timeout = httpx.Timeout(connect=15.0, read=35.0, write=15.0, pool=15.0)
    for url in urls:
        h = hashlib.sha256()
        written = 0
        try:
            with _http().stream("GET", url, timeout=stream_timeout) as r:
                if r.status_code >= 400:
                    last_err = CatalogError(f"HTTP {r.status_code}")
                    continue
                with out.open("wb") as f:
                    for chunk in r.iter_bytes(1 << 18):
                        written += len(chunk)
                        if written > MAX_DOWNLOAD:
                            raise CatalogError("файл больше 1,5 ГБ")
                        h.update(chunk)
                        f.write(chunk)
            if written < 12:
                last_err = CatalogError("пустой ответ сервера")
                out.unlink(missing_ok=True)
                continue
            if expected_sha and h.hexdigest().lower() != expected_sha:
                last_err = CatalogError("контрольная сумма скачанного файла не совпала с манифестом")
                out.unlink(missing_ok=True)
                continue
            return out, it
        except CatalogError as e:
            out.unlink(missing_ok=True)
            if "1,5 ГБ" in str(e):
                raise
            last_err = e
        except (httpx.HTTPError, OSError) as e:
            out.unlink(missing_ok=True)
            last_err = e
    raise CatalogError(f"не удалось скачать мод (GitHub и зеркало Hugging Face недоступны): {last_err}")
