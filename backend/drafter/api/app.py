"""Local HTTP API for the desktop app. Listens on 127.0.0.1 only; when DRAFTER_TOKEN is set
(the Tauri shell generates one per launch) every request except /health and /icons must carry it
in the X-Drafter-Token header (or ?token= for WebSocket)."""

from __future__ import annotations

import asyncio
import hmac
import json
import os
import re
import threading
import time
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

import httpx
from fastapi import FastAPI, HTTPException, Query, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool
from starlette.exceptions import HTTPException as StarletteHTTPException
from pydantic import BaseModel, Field, model_validator

from .. import after_match as after_match_mod
from .. import config, discord_rpc as discord_rpc_mod, dota_configs, dota_guides, dota_paths, gsi, hero_grid, ingame, keybinds, look_downloads, media_control, pace, ruin, search, updates
from .. import settings as user_settings
from ..builds import counter, standard
from ..builds import service as build_service
from ..data import constants, d2pfx, gridstudio, matches, me, my_matches, patchnotes, players, ranks, renders, stratz
from ..lane import bulk as lane_bulk
from ..lane import service as lane_service
from ..model import draft, explain, meta, predictor, train
from ..model import grids as grid_builder
from ..vision import auto as vauto
from ..vision import autocal as vautocal
from ..vision import calibration as vcal
from ..vision import capture as vcap
from ..vision import collector as vcollect
from ..vision import evaluate as veval
from ..vision import layout as vlayout
from ..vision import matcher as vmatch
from ..vision import reader as vread
from ..vision import runner
from . import refresh, session
from .events import bus, jobs

ORIGINS = ["tauri://localhost", "http://tauri.localhost", "https://tauri.localhost",
           "http://localhost:1420", "http://127.0.0.1:1420"]
OPEN_PATHS = ("/health", "/icons/", "/ability-video/", "/mod-fonts/", "/workshop-media/", "/d2pfx-media/", "/docs", "/openapi.json")


def token() -> str | None:
    return os.environ.get("DRAFTER_TOKEN") or None


tracker = gsi.Tracker(lambda **changes: session.patch("gsi", **changes))
vision_runner = runner.Runner(
    get_session=lambda: session.get().model_dump(),
    patch_session=lambda **changes: session.patch("vision", **changes),
    game_side=lambda: tracker.last.get("team"),
    fill_ingame=session.fill_ingame,
    publish=lambda data: bus.publish("vision", **data),
)


def _set_vision(on: bool) -> None:
    s = user_settings.load()
    user_settings.save(s.model_copy(update={"vision_off": not on}))
    vision_runner.set_enabled(on)


def _vision_wanted() -> bool:
    """Reading is on from the first draft unless the user switched it off (now or, before this
    setting existed, in the wizard: auto.json's manual_off)."""
    return not user_settings.load().vision_off and not vauto.state().get("manual_off")


def _set_cautious(on: bool) -> None:
    vision_runner.cautious = on


def _after_draft(d: dict) -> None:
    out = vauto.finalize(d, _set_cautious)
    bus.publish("vision", status=vision_runner.status(), auto=out)


vision_collector = vcollect.Collector(
    get_session=lambda: session.get().model_dump(),
    get_game_state=lambda: tracker.last.get("game_state"),
    get_settings=user_settings.load,
    on_finalize=_after_draft,
)
vision_runner.on_frame = vision_collector.offer


after_match = after_match_mod.AfterMatch(publish=bus.publish)
config_switcher = dota_configs.ConfigAutoSwitcher(publish=bus.publish)
discord_rpc = discord_rpc_mod.DiscordRPC(
    get_live=lambda: {"phase": tracker.last.get("phase"), "hero_id": tracker.last.get("hero_id"), "live": tracker.live},
    get_draft=lambda: session.get().model_dump(),
)


def _on_gsi(payload: dict) -> None:
    before = tracker.last.get("game_state")
    changes = tracker.handle(payload, session.get().model_dump())
    vision_runner.new_match(tracker.match_id)
    bus.publish("gsi", status=tracker.status(), changes=changes)
    discord_rpc.notify()
    # a match just ended: its breakdown is made by itself (after_match.py)
    after_match.on_state(before, tracker.last.get("game_state"), tracker.match_id, tracker.last.get("hero_id"))


@asynccontextmanager
async def lifespan(app: FastAPI):
    bus.bind(asyncio.get_running_loop())
    if copied := config.ensure_seed():
        print(f"стартовые данные: скопировано {copied}", flush=True)
    if config.FROZEN:
        def _disk_cleanup():
            time.sleep(8)
            try:
                from .. import maintenance
                res = maintenance.cleanup()
                if res["freed_bytes"] >= 1_000_000:
                    print(f"автоочистка: освобождено {res['freed_bytes'] / 1e6:.1f} МБ", flush=True)
            except Exception:  # noqa: BLE001
                pass
        threading.Thread(target=_disk_cleanup, name="disk-cleanup", daemon=True).start()
    from ..vision import migrate as vmigrate
    if (cleaned := vmigrate.run()) and (cleaned["learned"] or cleaned["calibration"] or cleaned["collected"]):
        print(f"чтение экрана: обучение старой версии сброшено один раз ({cleaned})", flush=True)
    server = None
    if os.environ.get("DRAFTER_NO_GSI") != "1":
        try:
            server = gsi.serve(_on_gsi)
        except OSError as e:  # port taken (another copy running): the app still works without GSI
            print(f"GSI-приёмник не запущен: порт {gsi.PORT} занят ({e})", flush=True)
        if gsi.upgrade():
            print("конфиг GSI обновлён (добавлены предметы для подсказок в игре): перезапусти Доту", flush=True)
    vision_runner.cautious = not vauto.proven()
    if _vision_wanted():
        vision_runner.set_enabled(True)
    if os.environ.get("DRAFTER_NO_GSI") != "1":   # without GSI there is never a draft phase to collect
        vision_collector.start()
        config_switcher.start()
        if discord_rpc.status()["enabled"]:
            discord_rpc.start()
    build_service.publish = lambda **data: bus.publish("builds", **data)
    if os.environ.get("DRAFTER_NO_PREFETCH") != "1":
        def _hero_art():
            time.sleep(20)   # after the app is up; at most once a week
            try:
                with httpx.Client(timeout=30, headers={"User-Agent": config.USER_AGENT}) as http:
                    if constants.refresh_hero_art(http):
                        vmatch.reload()   # the draft reader picks the new art up
            except Exception:  # noqa: BLE001 - never a reason to disturb the app
                pass
        threading.Thread(target=_hero_art, name="hero-art", daemon=True).start()
        me.refresh_in_background(max_age=6 * 3600, delay=30,      # the history of the last days
                                 on_done=lambda d: bus.publish("me", fetched=d.get("fetched")))
        def _ui_icons():
            time.sleep(25)
            try:
                from ..data import ui_icons
                if any(ui_icons.ensure().values()):
                    bus.publish("ui-icons", **ui_icons.paths())
            except Exception:  # noqa: BLE001 - the app's own glyphs stay
                pass
        threading.Thread(target=_ui_icons, name="ui-icons", daemon=True).start()
        from .. import patch_watch
        patch_watch.start(lambda kind, **data: bus.publish(kind, **data))
        try:
            build_service.start_prefetch(_pred().pos_mat)
        except HTTPException:
            pass  # no model yet
        lane_bulk.resume_later(lambda: _pred().pos_mat)  # an unfinished lane download goes on by itself
    yield
    build_service.stop_all()
    lane_service.stop_all()
    lane_bulk.shutdown()
    vision_runner.set_enabled(False)
    vision_collector.stop()
    config_switcher.stop()
    discord_rpc.stop()
    if server:
        server.shutdown()


app = FastAPI(title="Dota Drafter API", version="0.2", lifespan=lifespan)
app.add_middleware(CORSMiddleware, allow_origins=ORIGINS, allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def auth(request: Request, call_next):
    t = token()
    if t and request.method != "OPTIONS" and not request.url.path.startswith(OPEN_PATHS):
        got = request.headers.get("x-drafter-token", "")
        if not hmac.compare_digest(got, t):
            return JSONResponse({"detail": "нужен токен X-Drafter-Token"}, status_code=401)
    return await call_next(request)


class IconFiles(StaticFiles):
    """Icons from the local cache; a hero or item icon that is not there yet is downloaded once."""

    async def get_response(self, path, scope):
        try:
            return await super().get_response(path, scope)
        except StarletteHTTPException as e:
            if e.status_code != 404 or not await run_in_threadpool(constants.fetch_icon, path):
                raise
            return await super().get_response(path, scope)


(config.DATA / "icons").mkdir(parents=True, exist_ok=True)
app.mount("/icons", IconFiles(directory=config.DATA / "icons"), name="icons")
# the free fonts of «Оформление игры» (SIL OFL), for the preview in the UI
app.mount("/mod-fonts", StaticFiles(directory=config.SHARED / "dota-fonts", check_dir=False), name="mod-fonts")


# ---------- context ----------------------------------------------------------------------

def _pred() -> predictor.Predictor:
    try:
        return predictor.get()
    except FileNotFoundError:
        raise HTTPException(503, "модель ещё не обучена: запусти обновление данных")


def _rank(rank_tier: int | None) -> int:
    return rank_tier or user_settings.load().rank_tier or me.rank_tier() or 50


def _pool(use_comfort: bool | None):
    s = user_settings.load()
    on = s.use_comfort if use_comfort is None else use_comfort
    return me.hero_pool() if on else None


def _hero_or_404(hero_id: int) -> dict:
    h = constants.hero_by_id().get(hero_id)
    if not h:
        raise HTTPException(404, f"нет героя с id {hero_id}")
    return h


def _term(t) -> dict:
    return {"kind": t.kind, "heroes": [int(h) for h in t.heroes], "value": round(float(t.value), 4),
            "pct": round(float(explain.expit(t.value) - 0.5) * 100, 2), "text": explain.term_text(t), "note": t.note}


# ---------- basics ----------------------------------------------------------------------

@app.get("/health")
def health():
    meta_path = train.ART / "meta.json"
    trained = None
    try:   # the app waits for /health at start: a broken file must not keep it from starting
        trained = json.loads(meta_path.read_text(encoding="utf-8")).get("trained") if meta_path.exists() else None
    except (OSError, ValueError, AttributeError):
        trained = None
    try:
        patch = constants.current_patch()["name"]
    except (FileNotFoundError, ValueError, IndexError, KeyError):
        patch = None
    return {"ok": True, "patch": patch, "model_trained": trained, "matches": matches.summary().get("after_filters", 0),
            "stratz": bool(config.settings().stratz_token), "account_id": config.settings().account_id}


@app.get("/settings", response_model=user_settings.Settings)
def get_settings():
    return user_settings.load()


@app.put("/settings", response_model=user_settings.Settings)
def put_settings(s: user_settings.Settings):
    """Only the fields sent change: a client that doesn't know a newer setting can't reset it."""
    cur = user_settings.load()
    return user_settings.save(cur.model_copy(update=s.model_dump(include=s.model_fields_set)))


@app.get("/heroes")
def heroes():
    pr = _pred()
    out = []
    for h in constants.hero_index():
        shares = [round(float(x), 4) for x in pr.pos_mat[h["id"]]]
        out.append({"id": h["id"], "key": h["key"], "name": h["name"], "ru": h["ru"], "alias": h["alias"],
                    "attr": h["attr"], "attack": h["attack"], "roles": h["roles"], "tags": sorted(pr.tags[h["id"]]),
                    "icon": f"/icons/heroes/{h['key']}.png", "positions": shares,
                    "main_pos": int(max(range(5), key=lambda i: shares[i])) + 1})
    return {"positions_source": pr.positions_source, "heroes": out}


@app.get("/heroes/search")
def hero_search(q: str = Query(..., min_length=1, max_length=40)):
    return {"ids": search.find(q)}


@app.get("/items")
def items():
    out = []
    for key, it in constants._load("items").items():
        if key in constants.RETIRED_ITEMS or key.startswith("recipe_"):
            continue
        if it.get("cost") and it.get("img") and it.get("dname"):
            out.append({"key": key, "name": it["dname"], "cost": it["cost"], "icon": f"/icons/items/{key}.png"})
    return out


@app.get("/ui-icons")
def ui_icons_list():
    """Dota's talent and innate glyphs when downloaded (else null: the app draws its own)."""
    from ..data import ui_icons
    return ui_icons.paths()


@app.get("/heroes/threats")
def hero_threats(ids: str = Query(..., max_length=100)):
    """What to watch out for on each of these heroes (the overlay's «Враги»): abilities with
    cooldown, BKB, dispel and effects."""
    from ..data import abilities as ab
    known = constants.hero_by_id()
    heroes = [int(x) for x in ids.split(",") if x.strip().isdigit() and int(x) in known][:10]
    return {"heroes": [t for t in (ab.threats(h) for h in heroes) if t]}


@app.get("/heroes/{hero_id}")
def hero_page(hero_id: int, rank_tier: int | None = None):
    h = _hero_or_404(hero_id)
    pr = _pred()
    rank = _rank(rank_tier)
    group = int(draft.rank_group(rank))
    pool = me.hero_pool()
    mine = (pool or {}).get("heroes", {}).get(hero_id)
    bracket = stratz.bracket_for(rank)
    # positions with builds: wherever the hero is played in >= 10% of games (loaded on demand)
    builds = [p for p in range(1, 6) if pr.pos_mat[hero_id, p - 1] >= build_service.OFFROLE_SHARE]
    return {
        "hero": {**h, "icon": f"/icons/heroes/{h['key']}.png"},
        "rank_tier": rank, "bracket": bracket,
        "positions": [round(float(x), 4) for x in pr.pos_mat[hero_id]],
        "meta_wr": float(explain.expit(pr.lw[group, hero_id])), "pick_rate": float(pr.pick_rate[group, hero_id]),
        "bans": meta.ban_place(hero_id, bracket),
        "matchups": meta.matchups(hero_id, pr.S, pr.C, pr.pair_games, pr.cal_a),
        "builds_for_positions": builds,
        "me": None if not mine else {"games": mine["games"], "wins": mine["wins"], "edge": round(mine["edge"], 4),
                                     "experience": round(mine["experience"], 4)},
    }


@app.get("/meta/tierlist")
def tierlist(pos: int | None = Query(None, ge=1, le=5), tiers: str | None = None,
             days: int | None = Query(None, ge=1, le=60), rank_tier: int | None = None,
             source: str = "opendota", force: bool = False):
    if source not in ("opendota", "stratz", "immortal", "pro"):
        raise HTTPException(422, "source: opendota, stratz, immortal или pro")
    rank = _rank(rank_tier)
    tier_list = [int(t) for t in tiers.split(",")] if tiers else [rank // 10]
    if not all(1 <= t <= 8 for t in tier_list):
        raise HTTPException(422, "tiers: числа 1..8 через запятую")
    effective_rank = tier_list[0] * 10 if tiers else rank
    pr = _pred()
    return meta.tierlist_for_source(
        source, tier_list, pos, pr.pos_mat, stratz.bracket_for(effective_rank),
        days or user_settings.load().tier_days, pred=pr, force=force,
    )


# ---------- draft ----------------------------------------------------------------------

class DraftIn(BaseModel):
    allies: list[int] = Field(default_factory=list, max_length=5)
    enemies: list[int] = Field(default_factory=list, max_length=5)
    bans: list[int] = Field(default_factory=list, max_length=24)
    pos: int | None = Field(None, ge=1, le=5)
    side: Literal["radiant", "dire"] | None = None
    rank_tier: int | None = Field(None, ge=11, le=80)
    use_comfort: bool | None = None
    comfort_weight: float | None = Field(None, ge=0, le=1)

    @model_validator(mode="after")
    def check(self):
        ids = self.allies + self.enemies + self.bans
        if len(ids) != len(set(ids)):
            raise ValueError("один и тот же герой указан дважды")
        known = constants.hero_by_id()
        if bad := [i for i in ids if i not in known]:
            raise ValueError(f"неизвестные id героев: {bad}")
        return self


def _ctx(d: DraftIn):
    rank = _rank(d.rank_tier)
    return rank, int(draft.rank_group(rank))


@app.post("/draft/evaluate")
def draft_evaluate(d: DraftIn):
    pr = _pred()
    rank, group = _ctx(d)
    ev = pr.evaluate(d.allies, d.enemies, group, d.side)
    return {"p_win": ev.p_win, "rank_tier": rank, "terms": [_term(t) for t in ev.terms[:15]]}


class SuggestIn(DraftIn):
    candidates: list[int] | None = Field(None, min_length=2, max_length=2)

    @model_validator(mode="after")
    def available_candidates(self):
        if self.candidates is not None:
            taken = set(self.allies + self.enemies + self.bans)
            known = constants.hero_by_id()
            if len(self.allies) == 5 or len(set(self.candidates)) != 2 or any(
                h in taken or h not in known for h in self.candidates
            ):
                raise ValueError("Для сравнения нужны два разных свободных героя и место в команде")
        return self


@app.post("/draft/suggest")
def draft_suggest(d: SuggestIn):
    pr = _pred()
    rank, group = _ctx(d)
    s = user_settings.load()
    pos = d.pos or s.pos
    weight = s.comfort_weight if d.comfort_weight is None else d.comfort_weight
    pool = _pool(d.use_comfort)
    res = pr.suggest(d.allies, d.enemies, d.bans, pos, group, d.side, pool,
                     comfort_weight=weight, candidates=d.candidates)
    personal = (pool or me.hero_pool())["heroes"] if d.candidates else {}

    def row(r):
        terms = r["terms"] if d.candidates else r["terms"][:6]
        out = {**r, "terms": [_term(t) for t in terms]}
        if record := personal.get(r["hero"]):
            out["personal"] = {"games": record["games"], "wins": record["wins"]}
        return out

    return {"pos": pos, "rank_tier": rank, "positions_source": pr.positions_source,
            "p_win_now": pr.evaluate(d.allies, d.enemies, group, d.side).p_win,
            "main": [row(r) for r in res["main"]], "offrole": [row(r) for r in res["offrole"]]}


@app.post("/draft/bans")
def draft_bans(d: DraftIn):
    pr = _pred()
    rank, group = _ctx(d)
    pos = d.pos or user_settings.load().pos
    res = pr.bans(d.allies, d.enemies, d.bans, pos, group, _pool(d.use_comfort))
    return {"pos": pos, "bans": [{**{k: v for k, v in r.items() if k != "terms"},
                                   "terms": [_term(t) for t in r["terms"][:4]]} for r in res]}


# ---------- builds ----------------------------------------------------------------------

def _builds(hero_id: int, pos: int, mode: str, rank_tier: int | None, fallback: bool, force: bool = False) -> dict:
    _hero_or_404(hero_id)
    if mode not in ("all", "specialists"):
        raise HTTPException(422, "mode: all или specialists")
    return build_service.get(hero_id, pos, mode, stratz.bracket_for(_rank(rank_tier)), _pred().pos_mat, fallback, force=force)


@app.get("/heroes/{hero_id}/guides")
def hero_guides(hero_id: int, refresh: bool = False):
    """The hero's best Steam Workshop guides (needs the user's Steam Web API key)."""
    from ..data import steam_guides
    _hero_or_404(hero_id)
    return steam_guides.for_hero(hero_id, refresh)


@app.get("/heroes/{hero_id}/neutrals")
def hero_neutrals(hero_id: int, pos: int | None = Query(None, ge=1, le=5), rank_tier: int | None = None):
    """Neutral items by tier with what each does; the hero's players' popular ones first."""
    from ..builds import neutrals
    _hero_or_404(hero_id)
    return neutrals.for_hero(hero_id, pos, stratz.bracket_for(_rank(rank_tier)))


@app.get("/builds/{hero_id}")
def build(hero_id: int, pos: int = Query(..., ge=1, le=5), mode: str = "all", rank_tier: int | None = None,
          fallback: bool = False, force: bool = False):
    """Whole builds from real purchase sequences (loads high-MMR matches in the background if needed:
    poll while status == "loading"); below the minimum, the aggregated build marked approximate."""
    return _builds(hero_id, pos, mode, rank_tier, fallback, force=force)


class VsIn(BaseModel):
    enemies: list[int] = Field(..., min_length=1, max_length=5)
    pos: int = Field(..., ge=1, le=5)
    mode: str = "all"
    rank_tier: int | None = None
    fallback: bool = False
    force: bool = False


@app.post("/builds/{hero_id}/vs")
def build_vs(hero_id: int, body: VsIn):
    known = constants.hero_by_id()
    if bad := [e for e in body.enemies if e not in known]:
        raise HTTPException(422, f"неизвестные id героев: {bad}")
    b = _builds(hero_id, body.pos, body.mode, body.rank_tier, body.fallback, force=body.force)
    recs = counter.against(body.enemies, b["pos"], _pred().pos_mat, hero_items=b["item_share"])
    base = b["builds"][0] if b["builds"] else b["approximate"]
    have = set()
    if base:
        have = {x["key"] for x in base["core"] + base["early"]} | {a["key"] for x in base["core"] for a in x["alternatives"]}
        if base.get("boots"):
            have.add(base["boots"]["key"])
    for r in recs:
        r["in_build"] = r["item"] in have
        r["rare_on_hero"] = r["hero_share"] is not None and r["hero_share"] < counter.RARE_ON_HERO
        r["icon"] = f"/icons/items/{r['item']}.png"
    return {"build": b, "vs": recs}


# ---------- lane ----------------------------------------------------------------------

@app.get("/lane")
def lane(hero: int, enemy: int, pos: int = Query(..., ge=1, le=5), enemy_pos: int | None = Query(None, ge=1, le=5),
         rank_tier: int | None = None, fallback: bool = True):
    """Who wins the lane (Stratz lane outcomes) and how it goes minute by minute in real matches of the
    pair (loads them in the background: poll while status == "loading").
    With fallback, a position the hero almost never plays is replaced by its usual one. Without
    enemy_pos, where the enemy would stand on that lane; if it plays none of the facing positions,
    `off_lane` is set and nothing is loaded."""
    _hero_or_404(hero)
    _hero_or_404(enemy)
    if hero == enemy:
        raise HTTPException(422, "герой не может стоять против себя")
    pos_mat = _pred().pos_mat
    requested = pos
    if fallback:
        pos = lane_service.effective_pos(hero, pos, pos_mat)
    if enemy_pos is None:
        enemy_pos = lane_service.lane_position(enemy, pos, pos_mat)
    if enemy_pos is None:
        return {"hero": hero, "pos": pos, "requested_pos": requested if requested != pos else None, "enemy": enemy,
                "enemy_pos": None, "off_lane": True, "status": "ready"}
    out = lane_service.get(hero, pos, enemy, enemy_pos, stratz.bracket_for(_rank(rank_tier)))
    out.update(requested_pos=requested if requested != pos else None, off_lane=False)
    return out


class LaneOpponentsIn(BaseModel):
    pos: int = Field(..., ge=1, le=5)
    enemies: list[int] = Field(..., min_length=1, max_length=5)
    hero: int | None = None   # my hero: a position it almost never plays is replaced by its usual one


@app.post("/lane/opponents")
def lane_opponents(body: LaneOpponentsIn):
    """Enemies with their likely positions in this draft, the ones on my lane first."""
    known = constants.hero_by_id()
    if bad := [e for e in body.enemies + ([body.hero] if body.hero else []) if e not in known]:
        raise HTTPException(422, f"неизвестные id героев: {bad}")
    pos_mat = _pred().pos_mat
    pos = lane_service.effective_pos(body.hero, body.pos, pos_mat) if body.hero else body.pos
    enemies = [e for e in dict.fromkeys(body.enemies) if e != body.hero]
    return {"pos": pos, "requested_pos": body.pos if body.pos != pos else None,
            "opponents": lane_service.opponents(pos, enemies, pos_mat) if enemies else []}


@app.get("/lane/bulk")
def lane_bulk_status():
    """Background download of lane data (pool heroes first, then frequent core pairs)."""
    return lane_bulk.status()


class LaneBulkIn(BaseModel):
    action: Literal["start", "stop"]


@app.post("/lane/bulk")
def lane_bulk_action(body: LaneBulkIn):
    if body.action == "stop":
        return lane_bulk.stop()
    try:
        return lane_bulk.start(_pred().pos_mat)
    except RuntimeError as e:
        raise HTTPException(409, str(e))


# ---------- me ----------------------------------------------------------------------

@app.get("/me")
def my_profile():
    data = me.load()
    if not data:
        raise HTTPException(404, "истории ещё нет: нажми «Обновить историю»")
    pool = me.hero_pool(data)
    prof = data["profile"].get("profile") or {}
    heroes = sorted(pool["heroes"].items(), key=lambda kv: -kv[1]["games"])[:30]
    return {"account_id": data["account_id"], "name": prof.get("personaname"),
            "avatar": "/me/avatar" if me.AVATAR.exists() else None,
            "rank_tier": me.rank_tier(data), "leaderboard": data["profile"].get("leaderboard_rank"),
            "rank_progress": ranks.progress(me.rank_tier(data), (data["profile"].get("mmr_estimate") or {}).get("estimate")),
            "plus": bool(prof.get("plus")), "fetched": data["fetched"], "overall": pool["overall"],
            "experience": pool["experience"],
            "heroes": [{"hero": h, **{k: (round(v, 4) if isinstance(v, float) else v) for k, v in s.items()}}
                       for h, s in heroes]}


@app.get("/heroes/{hero_id}/abilities")
def hero_abilities_full(hero_id: int):
    """The hero page's «Способности»: what each ability does, its numbers and the talent tree."""
    from ..data import abilities as ab
    if hero_id not in constants.hero_by_id():
        raise HTTPException(404, "нет такого героя")
    return ab.details(hero_id)


@app.get("/ability-video/{hero_key}/{ability_key}")
def hero_ability_video(hero_key: str, ability_key: str):
    """Official dota2.com ability preview (.webm), cached locally on disk."""
    from fastapi.responses import FileResponse
    from ..data import abilities as ab
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") == "1":
        raise HTTPException(404, "видео выключено в тестах")
    path = ab.ability_video(hero_key, ability_key)
    if path is None:
        raise HTTPException(404, "для этой способности нет видео")
    return FileResponse(path, media_type="video/webm", headers=_FOREVER)


@app.get("/me/stats")
def my_stats():
    """The profile's «Статистика»: heroes, time of day, tilt, party, matchups, records (me_stats.py)."""
    from ..data import me_stats
    data = me.load()
    if not data:
        raise HTTPException(404, "истории ещё нет: нажми «Обновить историю»")
    return {**me_stats.stats(data), "fetched": data["fetched"], "has_peers": "peers" in data}


@app.get("/me/climb")
def my_climb(pos: int = Query(1, ge=1, le=5)):
    """«Кем апать MMR»: crosses the user's real hero pool with current Stratz/OpenDota meta on `pos`."""
    pr = _pred()
    rank = _rank(None)
    bracket = stratz.bracket_for(rank)
    source = "stratz" if config.settings().stratz_token else "opendota"
    tl = meta.tierlist_for_source(source, [rank // 10], pos, pr.pos_mat, bracket, user_settings.load().tier_days, pred=pr)
    rows = tl.get("heroes") or []
    pool = (me.hero_pool() or {}).get("heroes") or {}

    best = []
    learn = []
    for r in rows:
        hid = r["hero"]
        m_wr = float(r.get("wr") or 0.5)
        tier = r.get("tier") or "C"
        mine = pool.get(hid)
        my_g = int(mine["games"]) if mine else 0
        my_w = int(mine["wins"]) if mine else 0
        my_wr = (my_w / my_g) if my_g else None
        if my_g >= 5 and my_wr is not None and my_wr >= 0.50 and (tier in ("S", "A") or m_wr >= 0.505):
            score = (m_wr - 0.5) * 1.4 + (my_wr - 0.5) * 1.2 + min(my_g, 40) / 40 * 0.04 + (0.03 if tier == "S" else 0.015 if tier == "A" else 0.0)
            best.append({
                "hero": hid, "tier": tier, "meta_wr": round(m_wr, 4), "pick_rate": r.get("pick_rate"),
                "my_games": my_g, "my_wins": my_w, "my_wr": round(my_wr, 4), "score": round(score, 4),
            })
        elif tier in ("S", "A") and my_g < 8 and m_wr >= 0.515:
            score = (m_wr - 0.5) * 2.0 + (0.04 if tier == "S" else 0.0) + min(float(r.get("pick_rate") or 0), 0.15) * 0.4
            learn.append({
                "hero": hid, "tier": tier, "meta_wr": round(m_wr, 4), "pick_rate": r.get("pick_rate"),
                "my_games": my_g, "my_wr": round(my_wr, 4) if my_wr is not None else None, "score": round(score, 4),
            })

    best.sort(key=lambda x: -x["score"])
    learn.sort(key=lambda x: -x["score"])
    return {"pos": pos, "source": tl.get("source") or source, "best": best[:6], "learn": learn[:4]}


@app.get("/me/history")
def my_history(offset: int = Query(0, ge=0), limit: int = Query(50, ge=1, le=200), hero: int | None = None,
               result: Literal["win", "loss"] | None = None, party: Literal["solo", "party"] | None = None):
    """Every ranked match of the history with the user's numbers (and the rating of those broken down)."""
    from ..data import me_stats
    data = me.load()
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") != "1":   # older than an hour: fresh one in the background
        me.refresh_in_background(on_done=lambda d: bus.publish("me", fetched=d.get("fetched")))
    if not data:
        raise HTTPException(404, "истории ещё нет: нажми «Обновить историю»")
    return {**me_stats.history(data, after_match_mod.load(), offset, limit, hero, result, party),
            "refreshing": me.refreshing()}


@app.get("/me/ratings")
def my_ratings():
    """The user's rating in every match broken down (after each match by itself, or backfilled)."""
    return {"matches": after_match_mod.history(), "backfill": after_match_mod.BACKFILL}


@app.post("/me/ratings/backfill")
def my_ratings_backfill():
    """Rate the last ranked matches of the history (a job; one OpenDota request per match)."""
    return jobs.start("ratings", after_match_mod.backfill).public()


@app.get("/me/avatar")
def my_avatar():
    from fastapi.responses import FileResponse
    if not me.AVATAR.exists():
        raise HTTPException(404, "аватар ещё не загружен: обнови историю")
    return FileResponse(me.AVATAR, media_type="image/jpeg")


# ---------- patch notes (data/patchnotes.py) ---------------------------------------------------

def _my_heroes() -> set[int]:
    """The heroes the user plays (5+ games, the 20 most played): their changes come first."""
    try:
        pool = me.hero_pool()
    except Exception:  # noqa: BLE001 - no history yet: nothing is «mine»
        return set()
    ranked = sorted(pool["heroes"].items(), key=lambda kv: -kv[1]["games"])[:20]
    return {int(h) for h, st in ranked if st["games"] >= 5}


@app.get("/patches")
def patches_list(refresh: bool = False):
    try:
        if refresh:
            patchnotes.ensure(refresh=True)
        return patchnotes.patch_list(_my_heroes())
    except patchnotes.PatchNotesError as e:
        raise HTTPException(502, str(e))


@app.get("/patches/{version}")
def patch_notes(version: str):
    if not re.fullmatch(r"\d+\.\d+[a-z]?", version):
        raise HTTPException(422, "неверный номер патча")
    try:
        return patchnotes.patch(version, _my_heroes())
    except patchnotes.PatchNotesError as e:
        raise HTTPException(404 if "нет патча" in str(e) else 502, str(e))


# ---------- GridStudio's workshop (data/gridstudio.py) ----------------------------------------

# a work's picture and a background's files never change under the same address (a new revision
# is a new address): the window keeps them instead of asking again on every visit
_FOREVER = {"Cache-Control": "public, max-age=31536000, immutable"}

def _workshop(fn, *a, **kw):
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") == "1":   # tests: never hit the network
        raise HTTPException(503, "мастерская выключена в тестах")
    try:
        return fn(*a, **kw)
    except gridstudio.WorkshopError as e:
        raise HTTPException(404 if "больше нет" in str(e) else 502, str(e))


@app.get("/workshop/meta")
def workshop_meta():
    return gridstudio.meta()


@app.get("/workshop/grids")
def workshop_grids(q: str = "", tag: str = "", sort: str = "popular", page: int = 0):
    return _workshop(gridstudio.grids, q, tag, sort, page)


@app.get("/workshop/grids/{work_id}")
def workshop_grid(work_id: str):
    return _workshop(gridstudio.grid_file, work_id)


@app.get("/workshop/backgrounds")
def workshop_backgrounds(q: str = "", tag: str = "", aspect: str = "", sort: str = "popular", page: int = 0):
    return _workshop(gridstudio.backgrounds, q, tag, aspect, sort, page)


@app.get("/workshop/arts")
def workshop_arts():
    return _workshop(gridstudio.arts)


@app.get("/workshop-media/grid/{work_id}.jpg")
def workshop_grid_preview(work_id: str, rev: str = ""):
    from fastapi.responses import FileResponse
    return FileResponse(_workshop(gridstudio.grid_preview, work_id, rev), media_type="image/jpeg", headers=_FOREVER)


@app.get("/workshop-media/bg/{bg_id}/{name}")
def workshop_background_file(bg_id: str, name: str):
    from fastapi.responses import FileResponse
    path, kind = _workshop(gridstudio.background_file, bg_id, name)
    return FileResponse(path, media_type=kind, headers=_FOREVER)


# ---------- Dota2PornFxWeb VPK catalog (h6rd.github.io/Dota2PornFxWeb) -------------------------

def _d2pfx(fn, *a, **kw):
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") == "1":
        raise HTTPException(503, "каталог модов выключен в тестах")
    try:
        return fn(*a, **kw)
    except d2pfx.CatalogError as e:
        raise HTTPException(404 if "не найден" in str(e) or "нет превью" in str(e) else 502, str(e))


@app.get("/d2pfx/meta")
def d2pfx_meta(force: bool = False):
    return _d2pfx(d2pfx.meta, force=force)


@app.get("/d2pfx/mods")
def d2pfx_mods(section: str = "", category: str = "", q: str = "", sort: str = "downloads", page: int = Query(1, ge=1),
               limit: int = Query(24, ge=1, le=60)):
    return _d2pfx(d2pfx.search, category, q, sort, page, limit, section=section)


@app.get("/d2pfx-media/{mod_id}")
def d2pfx_media(mod_id: str, kind: str = "image"):
    from fastapi.responses import FileResponse, Response
    if kind == "video":
        path, mime = _d2pfx(d2pfx.preview_video_file, mod_id)
        return FileResponse(path, media_type=mime, headers={"Cache-Control": "public, max-age=604800"})
    data, mime = _d2pfx(d2pfx.preview, mod_id)
    return Response(content=data, media_type=mime, headers={"Cache-Control": "public, max-age=604800"})


@app.post("/d2pfx/install/{mod_id}")
def d2pfx_install(mod_id: str, accept: bool = False):
    """Download a VPK/ZIP mod from Dota2PornFxWeb with SHA-256 verification and install it
    safely through game_mods.install (requires accept=true and Dota closed)."""
    if not accept:
        raise HTTPException(400, "сначала включи «Оформление игры» и подтверди предупреждение о рисках")
    from ..game_mods import install as gm_install
    # Check Dota is installed & closed BEFORE downloading potentially large files
    try:
        gm_install._require_not_safe_mode()
        st = gm_install.status(config.settings().account_id)
        if st.get("error"):
            raise gm_install.ModError(st["error"])
        if st.get("running"):
            raise gm_install.ModError("Дота запущена: закрой её полностью (в том числе из трея Steam) и повтори")
        cat_preview = _d2pfx(d2pfx.load_catalog)
        mod_meta = (cat_preview.get("by_id") or {}).get(mod_id) or {}
        if not st.get("usable") and str(mod_meta.get("category") or "").lower() != "cursors":
            raise gm_install.ModError("язык озвучки — английский: Дота не читает папку dota_english. Поставь другой язык озвучки и повтори")
    except gm_install.ModError as e:
        raise HTTPException(400, str(e))
    path, mod = _d2pfx(d2pfx.download_mod, mod_id, gm_install.incoming_dir())
    try:
        label = f"{mod['name']} ({mod['category_label']})"
        cat = str(mod.get("category") or "")
        if path.suffix.lower() == ".zip":
            res = gm_install.install_zip(config.settings().account_id, path, label, category=cat)
        else:
            res = gm_install.install_pack(config.settings().account_id, path, label, category=cat)
        pack_ids = [x["id"] for x in (res.get("installed") or []) if x.get("id")] or ([res["id"]] if res.get("id") else [])
        look_downloads.record(
            "d2pfx",
            mod["name"],
            ref_id=mod_id,
            subtitle=mod.get("category_label", ""),
            author=mod.get("author", ""),
            size=int(mod.get("size") or 0),
            preview=f"/d2pfx-media/{mod_id}" if mod.get("has_preview") else "",
            pack_ids=pack_ids,
        )
        return {**res, "mod_id": mod_id, "mod_name": mod["name"]}
    except gm_install.ModError as e:
        raise HTTPException(400, str(e))
    finally:
        path.unlink(missing_ok=True)


# ---------- links to the sites the app shows data from ------------------------------------------
# The app window has no browser of its own: a link opens in the default browser, for these
# sites only (a page can't make the backend open anything else).

LINK_HOSTS = ("stratz.com", "www.dotabuff.com", "dotabuff.com", "www.opendota.com", "opendota.com",
              "steamcommunity.com", "gridstudio.me", "github.com", "t.me", "h6rd.github.io",
              "youtube.com", "www.youtube.com", "youtu.be",
              "console.groq.com", "aistudio.google.com", "openrouter.ai", "platform.openai.com")


class OpenUrlIn(BaseModel):
    url: str = Field(..., max_length=500)


@app.post("/open-url")
def open_url(body: OpenUrlIn):
    from urllib.parse import urlparse
    u = urlparse(body.url)
    if u.scheme != "https" or (u.hostname or "") not in LINK_HOSTS:
        raise HTTPException(422, "эту ссылку программа не открывает")
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") != "1":   # tests: nothing opens
        import webbrowser
        webbrowser.open(body.url)
    return {"opened": body.url}


# ---------- any player, searched by hand (data/players.py) --------------------------------------
# Only what the user typed: players of the current match are never looked up by themselves.

@app.get("/players/lookup")
def player_lookup(q: str = Query(..., max_length=300), refresh: bool = False):
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") == "1":   # tests: never hit the network
        raise HTTPException(503, "поиск игроков выключен в тестах")
    try:
        return players.lookup(q, refresh)
    except players.PlayerError as e:
        raise HTTPException(422, str(e))


# ---------- hero models on a transparent background (data/renders.py) -------------------------
# The files themselves are served from /icons/renders/ (open, like every icon).

def _render_call(fn, *a):
    try:
        return fn(*a)
    except renders.RenderError as e:
        raise HTTPException(422, str(e))
    except httpx.HTTPError as e:
        raise HTTPException(502, f"CDN Valve не ответил: {e}")


@app.get("/hero-render/{key}")
def hero_render_info(key: str):
    return _render_call(renders.info, key)


@app.post("/hero-render/{key}/video")
def hero_render_video(key: str):
    """Download the animated render once (about 5-10 MB); the app takes its first frame."""
    _render_call(renders.video, key)
    return renders.info(key)


@app.post("/hero-render/{key}/still")
async def hero_render_still(key: str, request: Request):
    """The first frame of the render as PNG with alpha, drawn by the app (raw bytes in the body)."""
    data = await request.body()
    return await run_in_threadpool(_render_call, renders.save_still, key, data)


@app.post("/hero-render/{key}/segment")
def hero_render_segment(key: str):
    """No transparent render: remove the background locally, once."""
    return _render_call(renders.segment, key)


@app.get("/me/summary")
def my_summary():
    return me.summary(_pred().pos_mat)


@app.get("/match/{match_id}/ruin")
def match_ruin(match_id: int, refresh: bool = False):
    """«Кто заруинил»: every player of the match rated, the ruiner and the MVP named (ruin.py)."""
    if match_id <= 0:
        raise HTTPException(422, "нужен номер матча")
    try:
        return ruin.breakdown(match_id, refresh)
    except ruin.RuinError as e:
        raise HTTPException(404, str(e)) from e


class MatchCoachIn(BaseModel):
    hero: int = Field(..., ge=1)
    force: bool = False


@app.post("/match/{match_id}/coach")
def match_ai_coach(match_id: int, body: MatchCoachIn):
    """Post-match AI replay breakdown («Ты сделал → Надо было») for one player."""
    from .. import ai_coach
    if match_id <= 0:
        raise HTTPException(422, "нужен номер матча")
    try:
        return ai_coach.coach_match(match_id, body.hero, force=body.force)
    except (ruin.RuinError, ValueError) as e:
        raise HTTPException(404, str(e)) from e


@app.get("/me/matches")
def my_matches_list(refresh: bool = False):
    """Recent ranked matches with an estimate of how I played. Answers from the cache at once and
    refreshes from Stratz in the background when it is stale: poll while job.status == "loading"."""
    if not config.settings().account_id:
        raise HTTPException(409, "не указан аккаунт: укажи Steam ID в «Настройки → Аккаунт»")
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") != "1":   # tests: never hit the network
        my_matches.ensure_fresh(force=refresh)
    return my_matches.history()


@app.post("/me/refresh")
def my_refresh():
    if not config.settings().account_id:
        raise HTTPException(409, "не указан аккаунт: укажи Steam ID в «Настройки → Аккаунт»")
    d = me.refresh()
    my_matches.ensure_fresh(force=True)
    return {"matches": len(d["matches"]), "rank_tier": me.rank_tier(d)}


# ---------- first-run setup ----------------------------------------------------------------

@app.get("/setup")
def get_setup():
    s = config.settings()
    return {"account_id": s.account_id, "has_stratz_token": bool(s.stratz_token), "has_steam_key": bool(s.steam_api_key),
            "env_file": str(config.ENV_FILE),
            "installed": config.FROZEN, "has_matches": matches.summary().get("matches", 0) > 0}


class SetupIn(BaseModel):
    account_id: int | None = Field(None, gt=0, lt=2**32)
    stratz_token: str | None = Field(None, max_length=2000)
    steam_key: str | None = Field(None, max_length=64)


@app.put("/setup")
def put_setup(body: SetupIn):
    """Saves the user's own Steam32 id and (optionally) their Stratz token to .env."""
    values = {}
    if body.account_id:
        values["DOTA_ACCOUNT_ID"] = str(body.account_id)
    if body.stratz_token is not None:
        token = body.stratz_token.strip()
        if token and not re.fullmatch(r"[A-Za-z0-9._\-]+", token):
            raise HTTPException(422, "токен Stratz выглядит неправильно")
        values["STRATZ_TOKEN"] = token
    if body.steam_key is not None:
        key = body.steam_key.strip()
        if key and not re.fullmatch(r"[A-Fa-f0-9]{32}", key):
            raise HTTPException(422, "ключ Steam Web API — 32 знака 0–9 и A–F (steamcommunity.com/dev/apikey)")
        values["STEAM_API_KEY"] = key
    if values:
        config.write_env(**values)
    return get_setup()


@app.get("/setup/dota")
def get_setup_dota():
    """The Dota folder in use: picked by hand in the setup, or found through Steam."""
    manual = user_settings.load().dota_dir
    auto = dota_paths.auto_dota_path()
    used = dota_paths.dota_path()
    return {"path": str(used) if used else None, "auto": str(auto) if auto else None, "manual": manual,
            "manual_ok": bool(manual) and dota_paths.is_dota_dir(Path(manual))}


class DotaDirIn(BaseModel):
    path: str | None = Field(None, max_length=1000)


@app.put("/setup/dota")
def put_setup_dota(body: DotaDirIn):
    """A folder picked by hand (anything inside «dota 2 beta» will do); null goes back to Steam's."""
    root = None
    if body.path and body.path.strip():
        root = dota_paths.find_dota_root(Path(body.path.strip().strip('"')))
        if root is None:
            raise HTTPException(422, "в этой папке нет Доты: нужна «dota 2 beta» (Steam → steamapps → common)")
    s = user_settings.load()
    user_settings.save(s.model_copy(update={"dota_dir": str(root) if root else None}))
    return get_setup_dota()


@app.post("/setup/dota/browse")
def browse_dota_dir():
    """Windows' own folder picker (the app window has no file dialog of its own); null if cancelled."""
    import subprocess
    script = ("Add-Type -AssemblyName System.Windows.Forms;"
              "$d=New-Object System.Windows.Forms.FolderBrowserDialog;"
              "$d.Description='Папка Доты: dota 2 beta';$d.ShowNewFolderButton=$false;"
              "if($d.ShowDialog() -eq 'OK'){[Console]::OutputEncoding=[Text.Encoding]::UTF8;$d.SelectedPath}")
    try:
        r = subprocess.run(["powershell", "-NoProfile", "-STA", "-Command", script], capture_output=True,
                           timeout=600, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except (OSError, subprocess.TimeoutExpired) as e:
        raise HTTPException(503, f"окно выбора папки не открылось: {e}")
    picked = r.stdout.decode("utf-8", errors="replace").strip()
    return {"path": picked or None}


@app.get("/setup/accounts")
def setup_accounts():
    """Steam accounts that signed in on this PC, the last one first (to fill the Friend ID)."""
    return {"accounts": dota_paths.steam_accounts()}


class StratzCheckIn(BaseModel):
    token: str = Field(..., max_length=2000)


@app.post("/setup/stratz-check")
def stratz_check(body: StratzCheckIn):
    """Whether a Stratz token works, before it is saved: one tiny query with it."""
    token = body.token.strip()
    if not token or not re.fullmatch(r"[A-Za-z0-9._\-]+", token):
        return {"ok": False, "error": "токен выглядит неправильно: это длинная строка с сайта stratz.com/api"}
    try:
        r = httpx.post(config.STRATZ, json={"query": "{ player(steamAccountId: 86745912) { steamAccountId } }"}, timeout=20,
                       headers={"Authorization": f"Bearer {token}", "User-Agent": "STRATZ_API"})
    except httpx.HTTPError as e:
        return {"ok": False, "error": f"Stratz не ответил: {e}"}
    if r.status_code in (401, 403):
        return {"ok": False, "error": "Stratz не принял токен: скопируй его заново (stratz.com/api → API Token)"}
    if r.status_code == 429:
        return {"ok": True, "error": None, "note": "токен верный, но Stratz просит подождать: лимит запросов"}
    if r.status_code >= 400:
        return {"ok": False, "error": f"Stratz ответил {r.status_code}"}
    return {"ok": True, "error": None}


# ---------- shared live draft ----------------------------------------------------------------

@app.get("/session", response_model=session.Session)
def get_session():
    return session.get()


class SessionPut(session.Session):
    base_rev: int | None = None    # the rev the window's edit was made from (see session.put_from)


@app.put("/session", response_model=session.Session)
def put_session(s: SessionPut):
    return session.put_from(session.Session.model_validate(s.model_dump(exclude={"base_rev"})), s.base_rev)


# ---------- Dota install: display mode and key bindings (read-only) -----------------------------

@app.get("/dota/display")
def dota_display():
    acc = config.settings().account_id
    vm = dota_paths.video_mode(acc) if acc else None
    if not vm:
        return {"found": False}
    return {"found": True, "width": vm.width, "height": vm.height, "fullscreen": vm.fullscreen,
            "borderless": vm.borderless, "label": vm.label}


@app.get("/dota/keybinds")
def dota_keybinds():
    acc = config.settings().account_id
    return {"keys": sorted(keybinds.bound_keys(acc)) if acc else []}


# ---------- Hero grids: the user's hero_grid_config.json ----------------------------------------
# The one Dota file we write besides the GSI config: it is the user's own grid file in Steam's
# userdata. Only with Dota closed, with a backup, and only our own "Драфтер · …" grids (hero_grid.py).

GridId = Literal["roles", "meta", "pool", "counters"]


class GridWriteIn(BaseModel):
    grids: list[GridId] = Field(min_length=1)


class GridRestoreIn(BaseModel):
    name: str = Field(max_length=120)


class GridConfigsIn(BaseModel):
    """Grids from the editor, in the file's own shape (config_name, categories)."""
    configs: list[dict] = Field(min_length=1, max_length=hero_grid.MAX_CONFIGS)


def _grid_args() -> tuple[int | None, int, str | None, int]:
    rank = _rank(None)
    return config.settings().account_id, rank, stratz.bracket_for(rank), user_settings.load().tier_days


def _grid_call(fn, *args):
    try:
        return fn(*args)
    except hero_grid.DotaRunning as e:
        raise HTTPException(409, str(e))
    except hero_grid.GridError as e:
        raise HTTPException(422, str(e))


@app.get("/hero-grids")
def hero_grids():
    """The grids we would write, built from the current data (for the preview)."""
    _, rank, bracket, days = _grid_args()
    built = _grid_call(grid_builder.build, _pred(), list(grid_builder.GRIDS), rank, bracket, days)
    out = []
    for gid, (name, desc) in grid_builder.GRIDS.items():
        cfg = built.get(gid)
        cats = [{"name": c["category_name"], "heroes": c["hero_ids"]} for c in cfg["categories"]] if cfg else []
        out.append({"id": gid, "name": name, "description": desc, "config_name": hero_grid.PREFIX + name,
                    "categories": cats, "heroes": sum(len(c["heroes"]) for c in cats)})
    return {"rank_tier": rank, "bracket": bracket, "days": days, "prefix": hero_grid.PREFIX, "grids": out}


@app.get("/hero-grids/state")
def hero_grids_state():
    """File, backups and whether Dota runs: cheap, the settings card polls it."""
    account = config.settings().account_id
    try:
        running, check_error = hero_grid.dota_running(), None
    except hero_grid.GridError as e:
        running, check_error = None, str(e)
    return {"account_id": account, "dota_running": running, "check_error": check_error, **hero_grid.status(account)}


@app.post("/hero-grids/write")
def hero_grids_write(body: GridWriteIn):
    account, rank, bracket, days = _grid_args()
    built = _grid_call(grid_builder.build, _pred(), list(dict.fromkeys(body.grids)), rank, bracket, days)
    if not built:
        raise HTTPException(422, "по этим данным сетки получились пустыми: нечего записывать")
    return _grid_call(hero_grid.apply, account, list(built.values()))


@app.get("/hero-grids/file")
def hero_grids_file():
    """Every grid of the user's file, for the editor's import (read only)."""
    return {"prefix": hero_grid.PREFIX, **_grid_call(hero_grid.read_configs, config.settings().account_id)}


@app.post("/hero-grids/write-configs")
def hero_grids_write_configs(body: GridConfigsIn):
    """The editor's grids into Dota: each gets our prefix, so only our grids are added or replaced;
    our grids that are not among them leave the file. Same checks as /hero-grids/write."""
    ours = _grid_call(hero_grid.clean_configs, body.configs)
    return _grid_call(hero_grid.apply, config.settings().account_id, ours)


@app.post("/hero-grids/export")
def hero_grids_export(body: GridConfigsIn):
    """A hero_grid_config.json of the editor's grids (names as they are), saved in exports/."""
    configs = _grid_call(hero_grid.clean_configs, body.configs, False)
    text = hero_grid.export_text(configs)
    folder = config.ROOT / "exports"
    folder.mkdir(parents=True, exist_ok=True)
    path = folder / f"hero_grid_config-{time.strftime('%Y%m%d-%H%M%S')}.json"
    path.write_text(text, encoding="utf-8", newline="")
    return {"path": str(path), "folder": str(folder), "text": text}


@app.post("/hero-grids/open-exports")
def hero_grids_open_exports():
    folder = config.ROOT / "exports"
    folder.mkdir(parents=True, exist_ok=True)
    if not hasattr(os, "startfile"):
        raise HTTPException(501, "открыть папку можно только в Windows")
    os.startfile(folder)  # Explorer on our own folder
    return {"folder": str(folder)}


@app.post("/hero-grids/remove")
def hero_grids_remove():
    return _grid_call(hero_grid.remove_ours, config.settings().account_id)


@app.post("/hero-grids/restore")
def hero_grids_restore(body: GridRestoreIn):
    return _grid_call(hero_grid.restore, config.settings().account_id, body.name)


# ---------- Game State Integration ---------------------------------------------------------------

@app.get("/gsi/status")
def gsi_status():
    return {"port": gsi.PORT, **gsi.installed(), **tracker.status()}


def _live() -> dict | None:
    live = tracker.live
    if live and time.time() - live["ts"] > 15:
        live = None  # Dota closed or the match ended without a final message
    if live and live.get("clock") is not None and not live.get("paused"):
        # the clock of the last message, moved on by the time since it came (Dota sends a few a
        # second, the overlay asks twice a second: without this the timers ran ~1 s behind the game)
        live = {**live, "clock": live["clock"] + min(2.0, max(0.0, time.time() - live["ts"]))}
    return live


@app.get("/game/live")
def game_live(targets: str = "", skills: str = "", pos: int | None = Query(None, ge=1, le=5)):
    """In-game hints for the overlay (ingame.py): timers, the next item and skill of the build,
    buyback, neutral tiers, Roshan and the Tormentor. `targets` is the build's item order and
    `skills` its skill order by level, comma-separated. null live: no match or GSI silent."""
    live = _live()
    keys = [k for k in targets.split(",") if re.fullmatch(r"[a-z0-9_]{1,60}", k)][:30]
    order = [k for k in skills.split(",") if re.fullmatch(r"[a-z0-9_]{1,80}", k)][:30]
    out = ingame.hints(live, keys, order, pos=pos)
    out["pace"] = pace.pace(live, (live or {}).get("hero_id"), pos)
    return out


class SkipIn(BaseModel):
    key: str = Field(..., pattern=r"^[a-z0-9_]{1,60}$")
    undo: bool = False


@app.post("/game/skip")
def game_skip(body: SkipIn):
    """The player won't build the shown next item (a Nullifier instead of the Basher): the hint
    moves on to the build's next one, for this match."""
    live = _live()
    if not live:
        raise HTTPException(409, "нет данных матча от Доты")
    return {"skipped": ingame.mark_skip(body.key, live, body.undo)}


class MarkIn(BaseModel):
    kind: str = Field(..., pattern="^(roshan|tormentor)$")
    undo: bool = False


@app.post("/game/mark")
def game_mark(body: MarkIn):
    """The user marks a Roshan / Tormentor kill (the overlay's button): timers count from now."""
    live = _live()
    if not live and not body.undo:
        raise HTTPException(409, "нет данных матча от Доты")
    ingame.mark(body.kind, live, body.undo)
    return ingame.objectives(live)


@app.post("/gsi/install")
def gsi_install():
    try:
        return gsi.install()
    except FileNotFoundError as e:
        raise HTTPException(404, str(e))


# ---------- screen reading (experimental) ---------------------------------------------------------

SNAPSHOTS = vcollect.SNAPSHOTS


def _snapshot_path(snap_id: str):
    """Snapshots from the wizard are PNG; frames collected during drafts (auto-...) are JPEG."""
    if not re.fullmatch(r"[0-9a-z_\-]{1,40}", snap_id):
        raise HTTPException(422, "неверный id снимка")
    for ext in (".png", ".jpg"):
        p = SNAPSHOTS / f"{snap_id}{ext}"
        if p.exists():
            return p
    raise HTTPException(404, "снимок не найден")


def _save_snapshot(img) -> dict:
    import cv2
    SNAPSHOTS.mkdir(parents=True, exist_ok=True)
    snap_id = time.strftime("%Y%m%d-%H%M%S") + f"-{int(time.time() * 1000) % 1000:03d}"
    cv2.imencode(".png", img)[1].tofile(str(SNAPSHOTS / f"{snap_id}.png"))
    h, w = img.shape[:2]
    return {"id": snap_id, "width": w, "height": h}


@app.get("/vision/status")
def vision_status():
    labeled = len(list(veval.LABELED.glob("*.json"))) if veval.LABELED.exists() else 0
    report = veval.REPORT.read_text(encoding="utf-8") if veval.REPORT.exists() else None
    cal = vcal.load()
    auto_state = vauto.state()
    return {**vision_runner.status(), "calibrated": vcal.PATH.exists(), "calibration_auto": cal.auto,
            "layout_base": vlayout.base()[1], "fits": sorted(vlayout._detected()),
            "labeled_frames": labeled, "required_precision": veval.REQUIRED_PRECISION, "report": report,
            "dota_window": vcap.find_window() is not None, "collect": vision_collector.status(),
            "auto": {"last": auto_state.get("last"), "proven": bool(auto_state.get("proven")),
                     "proven_at": auto_state.get("proven_at"),
                     "rule": {"drafts": vauto.AUTO_MIN_DRAFTS, "frames": vauto.AUTO_MIN_FRAMES,
                              "filled": vauto.AUTO_MIN_FILLED}}}


@app.post("/vision/scan-ingame")
def vision_scan_ingame():
    try:
        return vision_runner.scan_ingame()
    except vcap.CaptureError as exc:
        raise HTTPException(409, str(exc)) from exc


@app.post("/vision/snapshot")
def vision_snapshot():
    try:
        return _save_snapshot(vcap.grab())
    except vcap.CaptureError as e:
        raise HTTPException(409, str(e))


@app.post("/vision/upload")
async def vision_upload(request: Request):
    """Raw image bytes in the body (a screenshot saved with F12 in Steam, for example)."""
    import cv2
    import numpy as np
    data = await request.body()
    if len(data) > 40_000_000:
        raise HTTPException(413, "файл больше 40 МБ")
    img = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise HTTPException(422, "это не картинка (нужен PNG или JPG)")
    return _save_snapshot(img)


@app.get("/vision/snapshots")
def vision_snapshots():
    files = sorted(SNAPSHOTS.glob("*.png"), reverse=True)[:30] if SNAPSHOTS.exists() else []
    return [p.stem for p in files]


@app.get("/vision/snapshots/{snap_id}.png")
def vision_snapshot_file(snap_id: str):
    from fastapi.responses import FileResponse
    p = _snapshot_path(snap_id)
    return FileResponse(p, media_type="image/jpeg" if p.suffix == ".jpg" else "image/png")


@app.get("/vision/collected")
def vision_collected():
    """Drafts collected by themselves (newest first): frames, labels from the draft board."""
    return vcollect.drafts()


class AutocalIn(BaseModel):
    snapshot: str
    radiant: list[int] | None = None   # teams on this frame; default: the labels of its draft
    dire: list[int] | None = None


@app.post("/vision/autocal")
def vision_autocal(body: AutocalIn):
    """Fit the rects to a frame with known heroes. Not saved: the wizard shows it for a check first."""
    frame = vmatch._read(_snapshot_path(body.snapshot))
    radiant, dire = body.radiant, body.dire
    if radiant is None or dire is None:
        draft_id = body.snapshot.removeprefix("auto-").rsplit("-", 1)[0] if body.snapshot.startswith("auto-") else None
        lab = ((vcollect.load_draft(draft_id) or {}).get("labels") if draft_id else None) or {}
        radiant, dire = radiant or lab.get("radiant"), dire or lab.get("dire")
    if not radiant or not dire:
        raise HTTPException(409, "для автокалибровки нужны составы обеих команд на этом кадре")
    cal, info = vautocal.locate(frame, radiant, dire)
    return {"calibration": cal, "info": info}


@app.get("/vision/calibration", response_model=vcal.Calibration)
def vision_get_calibration(width: int | None = None, height: int | None = None):
    """The rects the reader uses on a frame of this size (saved, detected or built-in)."""
    if width and height:
        return vlayout.for_frame(width, height)
    return vcal.load()


@app.put("/vision/calibration", response_model=vcal.Calibration)
def vision_put_calibration(c: vcal.Calibration):
    """Rects the user placed or approved: they win over everything automatic for this aspect."""
    return vcal.save(c.model_copy(update={"preset": False, "auto": False, "source": "manual"}))


@app.delete("/vision/calibration")
def vision_reset_calibration():
    """Back to reading without calibration: the saved rects and the detected fits are dropped."""
    had = vcal.PATH.exists()
    vcal.PATH.unlink(missing_ok=True)
    vlayout.forget_fits()
    return {"removed": had}


@app.delete("/vision/learning")
def vision_reset_learning():
    """Everything screen reading learned and saved about this screen goes: learned portraits,
    confirmed and collected frames, the rects (saved and detected) and the accuracy record. Reading
    starts again from the colour bars and the hero art, cautiously, as on a new computer. The on/off
    choice and the wizard's own snapshots stay."""
    import shutil
    removed = 0
    for folder in (vmatch.LEARNED, vmatch.QUARANTINE, veval.LABELED, vcollect.DRAFTS):
        if folder.exists():
            removed += sum(1 for p in folder.rglob("*") if p.is_file())
            shutil.rmtree(folder, ignore_errors=True)
    for p in vcollect.SNAPSHOTS.glob("auto-*.jpg") if vcollect.SNAPSHOTS.exists() else []:
        p.unlink(missing_ok=True)
        removed += 1
    vcal.PATH.unlink(missing_ok=True)
    vlayout.forget_fits()
    vauto._save_state({k: v for k, v in vauto.state().items() if k == "manual_off"})
    vmatch.reload()
    vision_collector.draft = None
    vision_runner.reset_learning()
    bus.publish("vision", status=vision_runner.status())
    return {"removed": removed}


@app.get("/vision/calibration/preset", response_model=vcal.Calibration)
def vision_preset(width: int = 1920, height: int = 1080):
    return vlayout.profile(width, height)


@app.get("/vision/layout")
def vision_layout():
    """What reading without calibration knows: the built-in resolutions, the fits found on frames."""
    _, origin = vlayout.base()
    fits = vlayout._detected()
    return {"base": origin,
            "profiles": [{"width": w, "height": h, "aspect": vlayout.aspect_label(w, h),
                          "source": vlayout.for_frame(w, h).source} for w, h in vlayout.PROFILES],
            "fits": [{"size": k, **{f: v.get(f) for f in ("scale", "score", "portraits", "at", "base")}} for k, v in fits.items()],
            "last_fit": vision_runner.autofit.last_info}


class DetectIn(BaseModel):
    snapshot: str
    save: bool = False


@app.post("/vision/detect")
def vision_detect(body: DetectIn):
    """Fit the layout to this frame by the portraits on it (no heroes need to be known)."""
    frame = vmatch._read(_snapshot_path(body.snapshot))
    h, w = frame.shape[:2]
    fit, info = vlayout.detect(frame)
    if fit and body.save:
        vlayout.save_fit(w, h, fit)
    cal = vlayout._make(vlayout.base()[0], w, h, "detected", fit) if fit else None
    return {"calibration": cal, "info": info, "saved": bool(fit and body.save)}


class ReadIn(BaseModel):
    snapshot: str
    calibration: vcal.Calibration | None = None   # try unsaved rects from the wizard


@app.post("/vision/read")
def vision_read(body: ReadIn):
    frame = vmatch._read(_snapshot_path(body.snapshot))
    return vread.as_json(vread.read(frame, body.calibration))


class CropsIn(BaseModel):
    snapshot: str
    calibration: vcal.Calibration


@app.post("/vision/crops")
def vision_crops(body: CropsIn):
    """Exactly what the reader cuts out of this frame with these rectangles (the same crop code),
    as small PNGs: the wizard shows them under the frame right after a rectangle moves."""
    import base64
    import cv2
    frame = vmatch._read(_snapshot_path(body.snapshot))
    h, w = frame.shape[:2]
    out: dict = {"width": w, "height": h, "warnings": []}
    if abs(w / h - body.calibration.aspect) > 0.02:
        out["warnings"].append(f"соотношение сторон кадра {w}×{h} не совпадает с этими рамками: "
                               "нажми «Встроенный профиль» или «Найти рамки по кадру»")
    for group, items in vread.crops(frame, body.calibration).items():
        out[group] = []
        for crop in items:
            if crop.size == 0:
                out[group].append(None)
                continue
            scale = min(1.0, 96 / max(crop.shape[1], 1))
            small = cv2.resize(crop, (max(1, round(crop.shape[1] * scale)), max(1, round(crop.shape[0] * scale))),
                               interpolation=cv2.INTER_AREA) if scale < 1 else crop
            ok, buf = cv2.imencode(".png", small)
            out[group].append("data:image/png;base64," + base64.b64encode(buf.tobytes()).decode() if ok else None)
    return out


class LabelIn(BaseModel):
    snapshot: str
    calibration: vcal.Calibration | None = None
    radiant: list[int | None] = Field(..., min_length=5, max_length=5)
    dire: list[int | None] = Field(..., min_length=5, max_length=5)
    bans: list[int | None] = Field(default_factory=list)


@app.post("/vision/label")
def vision_label(body: LabelIn):
    """The user confirmed what is really on this frame: every filled slot becomes a learned template,
    and the frame joins the labelled set used to measure accuracy."""
    import shutil
    known = constants.hero_by_id()
    if bad := [h for h in body.radiant + body.dire + body.bans if h and h not in known]:
        raise HTTPException(422, f"неизвестные id героев: {bad}")
    src = _snapshot_path(body.snapshot)
    frame = vmatch._read(src)
    cal = body.calibration or vcal.load()
    crops = vread.crops(frame, cal)
    learned = 0
    for group in ("radiant", "dire", "bans"):
        for crop, hero in zip(crops[group], getattr(body, group)):
            if hero and crop.size and vmatch.learn(hero, crop):
                learned += 1
    veval.LABELED.mkdir(parents=True, exist_ok=True)
    shutil.copy(src, veval.LABELED / src.name)
    (veval.LABELED / f"{src.stem}.json").write_text(
        json.dumps({"radiant": body.radiant, "dire": body.dire, "bans": body.bans}), encoding="utf-8")
    return {"learned": learned}


@app.post("/vision/evaluate")
def vision_evaluate():
    results = []
    if veval.LABELED.exists() and any(veval.LABELED.glob("*.json")):
        results.append(veval.evaluate(veval.LABELED))
    if veval.SYNTH.exists() and any(veval.SYNTH.glob("*.json")):
        results.append(veval.evaluate(veval.SYNTH))
    veval.write_report(results)
    total = vauto.evaluate_all()
    return {"results": [{k: v for k, v in r.items() if k != "groups"} for r in results],
            "collected": total["collected"], "total": {k: total[k] for k in ("drafts", "frames", "filled", "correct",
                                                                          "precision", "required", "auto_rule")}}


class EnableIn(BaseModel):
    on: bool


@app.post("/vision/enable")
def vision_enable(body: EnableIn):
    """On or off by hand, at any time. While the accuracy is unproven the reader is cautious
    (only confident reads), so switching it on early fills fewer slots, not wrong ones."""
    _set_vision(body.on)
    st = vauto.state()
    st["manual_off"] = not body.on
    st.pop("auto_enabled", None)
    vauto._save_state(st)
    return vision_runner.status()


# ---------- jobs & events ----------------------------------------------------------------

class DebugLogIn(BaseModel):
    lines: list[str] = Field(..., max_length=500)


UI_DEBUG_MAX = 2_000_000


# ---------- «Игры топов» ----------------------------------------------------------------------

@app.get("/top-games/{hero_id}")
def top_games(hero_id: int, source: Literal["immortal", "divine", "pro"] = "immortal", refresh: bool = False):
    """Recent current-patch matches of the hero by Immortal / Divine+ players or pros; starts a
    background load when needed (poll while `loading`)."""
    from .. import topgames
    if hero_id not in constants.hero_by_id():
        raise HTTPException(404, "нет такого героя")
    return topgames.get(hero_id, source, refresh)


class PlanIn(BaseModel):
    allies: list[int] = Field(default_factory=list, max_length=5)
    enemies: list[int] = Field(default_factory=list, max_length=5)
    me: int | None = None
    minute: float | None = Field(default=None, ge=0, le=300)


@app.post("/game/plan")
def game_plan(body: PlanIn):
    """The overlay's «План»: when each team is strongest, how to play and finish this draft, and
    which enemies my hero can kill (gameplan.py)."""
    from .. import gameplan
    known = constants.hero_by_id()
    if bad := [h for h in body.allies + body.enemies + ([body.me] if body.me else []) if h not in known]:
        raise HTTPException(422, f"неизвестные id героев: {bad}")
    minute = body.minute
    if minute is None and (tracker.live or {}).get("clock") is not None:
        minute = max(0.0, tracker.live["clock"] / 60)      # in a match: GSI's clock
    out = gameplan.plan(body.allies, body.enemies, minute)
    out["minute"] = minute
    if body.me and body.enemies:
        P = _pred()
        n = P.C.shape[0]
        out["kill"] = gameplan.killable(body.me, body.enemies, lambda a, b: P.cal_a * P.C[a, b] if a < n and b < n else 0.0,
                                        minute if minute is not None else 10.0)
    else:
        out["kill"] = []
    return out


class TopVsIn(BaseModel):
    hero: int
    enemies: list[int] = Field(default_factory=list, max_length=5)
    pos: int | None = Field(default=None, ge=1, le=5)


@app.get("/top-games/{hero_id}/timings")
def top_games_timings(hero_id: int, pos: int | None = Query(None, ge=1, le=5)):
    """When top players finish each item on the hero (a good game's pace): {items: {key: {minute, n}}}."""
    from .. import topgames
    _hero_or_404(hero_id)
    return topgames.timings(hero_id, pos)


@app.post("/top-games/vs")
def top_games_vs(body: TopVsIn):
    """The build of top players on the hero in games where the enemy team had this draft (the
    overlay's Build mode); {found: false} when there is no such game. Loads in the background."""
    from .. import topgames
    if body.hero not in constants.hero_by_id():
        raise HTTPException(404, "нет такого героя")
    out = topgames.vs_draft(body.hero, body.enemies, body.pos)
    if not out.get("found") and body.pos and body.enemies:
        # no game against the whole draft: games against my lane (its likely heroes in this draft)
        pos_mat = _pred().pos_mat
        lane = [o["hero"] for o in lane_service.opponents(body.pos, [e for e in body.enemies if e != body.hero], pos_mat)
                if o["on_lane"]]
        out["lane"] = topgames.vs_lane(body.hero, lane, body.pos) if lane else None
    return out


# ---------- «Оформление игры»: the menu background and fonts (off by default) -----------------

MOD_BUNDLE_MAX = 80_000_000


def _unbundle(body: bytes) -> tuple[dict, list[bytes]]:
    """The UI's upload: 4-byte length + JSON, then 4-byte length + data for each file (no
    multipart parser in the bundled backend)."""
    import struct as _struct
    if len(body) > MOD_BUNDLE_MAX:
        raise HTTPException(413, "слишком большой файл")
    try:
        n = _struct.unpack_from("<I", body, 0)[0]
        meta = json.loads(body[4:4 + n].decode("utf-8"))
        at, blobs = 4 + n, []
        while at < len(body):
            size = _struct.unpack_from("<I", body, at)[0]
            blobs.append(body[at + 4:at + 4 + size])
            at += 4 + size
    except (ValueError, _struct.error, UnicodeDecodeError):
        raise HTTPException(400, "повреждённая отправка") from None
    if not isinstance(meta, dict):
        raise HTTPException(400, "повреждённая отправка")
    return meta, blobs


def _mods_call(fn, *args):
    from ..game_mods import fonts as mod_fonts, install as mod_install, menu as mod_menu
    try:
        return fn(*args)
    except (mod_install.ModError, mod_menu.PackError, mod_fonts.FontError) as e:
        raise HTTPException(422, str(e))
    except hero_grid.GridError as e:
        raise HTTPException(422, str(e))


@app.get("/game-mods/status")
def game_mods_status():
    from ..game_mods import install as mod_install
    return mod_install.status(config.settings().account_id)


@app.get("/game-mods/fonts")
def game_mods_fonts():
    from ..game_mods import fonts as mod_fonts
    return {"fonts": mod_fonts.catalog(), "families": mod_fonts.FAMILIES, "base": "/mod-fonts"}


@app.post("/game-mods/font-check")
async def game_mods_font_check(request: Request):
    """A font of the user's: can Dota use it, which letters it lacks."""
    from ..game_mods import fonts as mod_fonts
    data = await request.body()
    if len(data) > 30_000_000:
        raise HTTPException(413, "файл шрифта больше 30 МБ")
    font = _mods_call(mod_fonts.read_font, data)
    return {"family": font.names.get(16) or font.names.get(1) or "", "style": font.names.get(17) or font.names.get(2) or "",
            "weight": font.weight, "italic": font.italic, "missing": font.missing()}


@app.post("/game-mods/background")
async def game_mods_background(request: Request):
    """meta: {clean, hero: off|menu|own, grid: menu|dim|own, grid_dim, has_menu, accept: true};
    files in order: the menu video (if has_menu), the hero's (hero=own), the grid's (grid=own)."""
    from ..game_mods import install as mod_install, menu as mod_menu
    meta, blobs = _unbundle(await request.body())
    if meta.get("accept") is not True:
        raise HTTPException(422, "сначала включи «Оформление игры» и прочитай предупреждение")
    queue = list(blobs)
    take = lambda: queue.pop(0) if queue else None  # noqa: E731
    video = take() if meta.get("has_menu") else None
    hero, grid = str(meta.get("hero", "off")), str(meta.get("grid", "menu"))
    hero_video = take() if hero == "own" else None
    grid_video = take() if grid == "own" else None
    pack = _mods_call(lambda: mod_menu.build_pack(video, clean=bool(meta.get("clean")), hero=hero, hero_video=hero_video,
                                                  grid=grid, grid_dim=float(meta.get("grid_dim", 0.5)), grid_video=grid_video))
    info = {"clean": bool(meta.get("clean")), "hero": hero, "grid": grid, "menu": video is not None, "label": str(meta.get("label", ""))[:120]}
    res = await run_in_threadpool(_mods_call, mod_install.install_background, config.settings().account_id, pack, info)
    look_downloads.record("background", info["label"] or "Фон меню Dota 2", ref_id="menu-bg", subtitle="Установлен в игру")
    return res


@app.post("/game-mods/fonts")
async def game_mods_install_fonts(request: Request):
    """meta: {catalog: id | null, families: [...], keep_grid, accept: true}; files: the user's own fonts."""
    from ..game_mods import fonts as mod_fonts, install as mod_install
    meta, blobs = _unbundle(await request.body())
    if meta.get("accept") is not True:
        raise HTTPException(422, "сначала включи «Оформление игры» и прочитай предупреждение")
    families = [f for f in meta.get("families", []) if f in mod_fonts.FAMILIES]
    if not families:
        raise HTTPException(422, "выбери, какой текст Доты заменить")
    if meta.get("catalog"):
        faces = _mods_call(mod_fonts.catalog_fonts, str(meta["catalog"]))
        label = str(meta["catalog"])
    else:
        if not blobs:
            raise HTTPException(422, "нет файла шрифта")
        faces = [_mods_call(mod_fonts.read_font, b) for b in blobs]
        label = "свой шрифт"
    keep = [mod_fonts.GRID_FONT_FILE] if meta.get("keep_grid") else []
    files = _mods_call(mod_fonts.font_pack, faces, families, keep)
    res = await run_in_threadpool(_mods_call, mod_install.install_fonts, files, {"font": label, "families": families, "keep_grid": bool(keep)})
    look_downloads.record("font", label, ref_id=label, subtitle=", ".join(families))
    return res


@app.post("/game-mods/packs")
async def game_mods_install_pack(request: Request, name: str = Query("", max_length=200), accept: bool = False):
    """A VPK of the user's (raw body) into the voice language folder («Свои VPK»)."""
    from ..game_mods import install as mod_install
    if not accept:
        raise HTTPException(422, "сначала включи «Оформление игры» и прочитай предупреждение")
    size = int(request.headers.get("content-length") or 0)
    if size > mod_install.PACK_MAX:
        raise HTTPException(413, "VPK больше 1,5 ГБ")
    # streamed to a file: a pack can be a gigabyte, it is never held in memory whole
    folder = mod_install.incoming_dir()
    folder.mkdir(parents=True, exist_ok=True)
    part = folder / f"upload-{os.getpid()}-{time.time_ns()}.vpk"
    try:
        written = 0
        with part.open("wb") as f:
            async for chunk in request.stream():
                written += len(chunk)
                if written > mod_install.PACK_MAX:
                    raise HTTPException(413, "VPK больше 1,5 ГБ")
                f.write(chunk)
        with part.open("rb") as f:
            is_zip = f.read(4) == mod_install.ZIP_MAGIC
        fn = mod_install.install_zip if is_zip else mod_install.install_pack
        res = await run_in_threadpool(_mods_call, fn, config.settings().account_id, part, name)
        pack_ids = [x["id"] for x in (res.get("installed") or []) if x.get("id")] or ([res["id"]] if res.get("id") else [])
        look_downloads.record("pack", name or "Свой VPK", ref_id=pack_ids[0] if pack_ids else "", size=written, pack_ids=pack_ids)
        return res
    finally:
        part.unlink(missing_ok=True)


class LookDownloadIn(BaseModel):
    kind: Literal["d2pfx", "pack", "background", "font", "grid", "workshop_bg", "art"]
    name: str = Field(..., min_length=1, max_length=160)
    ref_id: str = Field("", max_length=120)
    subtitle: str = Field("", max_length=160)
    author: str = Field("", max_length=100)
    size: int = Field(0, ge=0)
    preview: str = Field("", max_length=300)
    url: str = Field("", max_length=300)


@app.get("/look-downloads")
def look_downloads_list():
    from ..game_mods import install as mod_install
    try:
        st = mod_install.status(config.settings().account_id)
    except Exception:
        st = None
    return {"items": look_downloads.list_entries(st)}


@app.post("/look-downloads")
def look_downloads_add(body: LookDownloadIn):
    return look_downloads.record(
        body.kind,
        body.name,
        ref_id=body.ref_id,
        subtitle=body.subtitle,
        author=body.author,
        size=body.size,
        preview=body.preview,
        url=body.url,
    )


@app.delete("/look-downloads/{entry_id}")
def look_downloads_delete(entry_id: str):
    if not look_downloads.remove_entry(entry_id):
        raise HTTPException(404, "запись не найдена")
    return {"ok": True}


@app.delete("/look-downloads")
def look_downloads_clear():
    return {"cleared": look_downloads.clear_entries()}


@app.post("/game-mods/remove")
def game_mods_remove(body: dict):
    from ..game_mods import install as mod_install
    what = body.get("what", "all")
    if what == "pack":
        return {"removed": _mods_call(mod_install.remove_pack, str(body.get("id", "")))}
    fn = {"all": mod_install.remove_all, "background": mod_install.remove_background, "fonts": mod_install.remove_fonts,
          "packs": mod_install.remove_packs, "cursor": mod_install.remove_cursor}.get(what)
    if fn is None:
        raise HTTPException(422, "непонятно, что убрать")
    return {"removed": _mods_call(fn)}


class SafeModeIn(BaseModel):
    enabled: bool
    restore: bool = False


@app.post("/game-mods/safe-mode")
def game_mods_safe_mode(body: SafeModeIn):
    from ..game_mods import install as mod_install
    acc = config.settings().account_id
    if body.enabled:
        return _mods_call(mod_install.enable_safe_mode, acc)
    return _mods_call(mod_install.disable_safe_mode, acc, body.restore)


# ---------- Dota 2 per-account configs (dota_configs.py) ---------------------------------------

def _cfg_call(fn, *args, **kwargs):
    try:
        return fn(*args, **kwargs)
    except dota_configs.ConfigError as e:
        raise HTTPException(422, str(e))


class ConfigCaptureIn(BaseModel):
    account_id: int = Field(..., ge=1)
    name: str = Field(..., min_length=1, max_length=80)
    note: str = Field("", max_length=240)
    categories: list[str] | None = None
    profile_id: str | None = None


class ConfigUpdateIn(BaseModel):
    name: str | None = None
    note: str | None = None
    autoexec_text: str | None = None
    remove_files: list[str] | None = None


class ConfigApplyIn(BaseModel):
    profile_id: str
    account_id: int = Field(..., ge=1)
    categories: list[str] | None = None


class ConfigApplyAllIn(BaseModel):
    profile_id: str
    categories: list[str] | None = None


class ConfigRestoreIn(BaseModel):
    account_id: int = Field(..., ge=1)
    backup_id: str


class ConfigBindingIn(BaseModel):
    account_id: int = Field(..., ge=1)
    profile_id: str | None = None


class ConfigAutoIn(BaseModel):
    auto_switch: bool | None = None
    default_profile: str | None = None


class LaunchOptionsIn(BaseModel):
    account_id: int = Field(..., ge=1)
    launch_options: str = Field("", max_length=500)


@app.put("/dota-configs/launch-options")
def dota_configs_launch_options(body: LaunchOptionsIn):
    return _cfg_call(dota_configs.write_launch_options, body.account_id, body.launch_options)


class MediaControlIn(BaseModel):
    action: str = Field(..., pattern="^(prev|toggle|next)$")


@app.get("/media/now")
def media_now():
    return media_control.now_playing()


@app.get("/media/volume")
def media_player_volume(app_id: str):
    return media_control.player_volume(app_id) or {"volume_scope": "none"}


class MediaVolumeIn(BaseModel):
    app: str | None = Field(None, max_length=128)
    volume: float | None = Field(None, ge=0.0, le=1.0)
    muted: bool | None = None


@app.post("/media/control")
def media_send_control(body: MediaControlIn):
    return media_control.send_action(body.action)


@app.post("/media/volume")
def media_set_volume(body: MediaVolumeIn):
    if body.app:
        return media_control.set_volume(body.volume, body.muted, app_hint=body.app)
    return media_control.set_volume(body.volume, body.muted)


# ---------- AI Coach (Groq / Google Gemini AI Studio / OpenRouter / OpenAI / Local) ------------

class AiSettingsIn(BaseModel):
    provider: str | None = Field(None, pattern=r"^(auto|groq|gemini|openrouter|openai|local)$")
    model: str | None = Field(None, max_length=120)
    groq_key: str | None = Field(None, max_length=300)
    gemini_key: str | None = Field(None, max_length=300)
    openrouter_key: str | None = Field(None, max_length=300)
    openai_key: str | None = Field(None, max_length=300)


class AiCoachIn(BaseModel):
    hero: int | None = None
    pos: int = Field(1, ge=1, le=5)
    allies: list[int] = Field(default_factory=list)
    enemies: list[int] = Field(default_factory=list)
    mode: str = Field("game", pattern=r"^(draft|game)$")
    force: bool = False
    lane_opp: int | None = None


class DefenseIn(BaseModel):
    hero: int | None = None
    pos: int = Field(2, ge=1, le=5)
    enemies: list[int] = Field(default_factory=list)
    lane_opp: int | None = None


@app.get("/ai/status")
def ai_status():
    from .. import ai_coach
    return ai_coach.status()


@app.post("/ai/settings")
def ai_save_settings(body: AiSettingsIn):
    from .. import ai_coach
    return ai_coach.save_settings(
        provider=body.provider,
        model=body.model,
        groq_key=body.groq_key,
        gemini_key=body.gemini_key,
        openrouter_key=body.openrouter_key,
        openai_key=body.openai_key,
    )


@app.post("/ai/test")
def ai_test():
    from .. import ai_coach
    return ai_coach.test_connection()


@app.post("/ai/coach")
def ai_coach_analyze(body: AiCoachIn):
    from .. import ai_coach
    live = _live()
    return ai_coach.coach(
        hero_id=body.hero or (live.get("hero_id") if live else None),
        pos=body.pos,
        allies=body.allies[:5],
        enemies=body.enemies[:5],
        owned=list(live.get("items") or []) if live else [],
        clock=live.get("clock") if live else None,
        gold=live.get("gold") if live else None,
        mode=body.mode,
        force=body.force,
        lane_opp=body.lane_opp,
    )


@app.post("/game/defense")
def game_defense_matrix(body: DefenseIn):
    """Defense Matrix (BKB-piercing disables, Linken's breakers, MK tree-breakers) + 1v1 mid plan."""
    from .. import defense
    live = _live()
    return defense.analyze(
        hero_id=body.hero or (live.get("hero_id") if live else None),
        enemies=body.enemies[:5],
        pos=body.pos,
        lane_opp=body.lane_opp,
    )


@app.get("/trainer/mobile")
def trainer_mobile_html(download: bool = False):
    """Serve the standalone offline mobile HTML trainer for Mid / Monkey King (7.42a)."""
    from fastapi.responses import HTMLResponse
    from .. import trainer_export
    html, _ = trainer_export.render_html()
    headers = {"Content-Disposition": 'attachment; filename="dota-mid-trainer-742a.html"'} if download else {}
    return HTMLResponse(content=html, headers=headers)


@app.post("/trainer/export")
def trainer_mobile_export():
    """Write the standalone offline mobile trainer HTML to exports/mid_trainer.html."""
    from .. import trainer_export
    return trainer_export.export_file()


# ---------- Personal MMR Leaks Audit (me_audit.py) ---------------------------------------------

@app.get("/me/audit")
def me_personal_audit(limit: int = Query(80, ge=20, le=200)):
    from .. import me_audit
    return me_audit.audit(limit=limit)


# ---------- 1-Click VPK Mod Profiles (game_mods/profiles.py) -----------------------------------

class ModProfileIn(BaseModel):
    name: str = Field(..., min_length=1, max_length=60)


@app.get("/mods/profiles")
def mods_profiles_list():
    from ..game_mods import profiles as gm_profiles
    return {"profiles": gm_profiles.list_profiles()}


@app.post("/mods/profiles")
def mods_profiles_save(body: ModProfileIn):
    from ..game_mods import install as gm_install, profiles as gm_profiles
    try:
        return gm_profiles.save_profile(body.name)
    except gm_install.ModError as e:
        raise HTTPException(400, str(e))


@app.post("/mods/profiles/{profile_id}/apply")
def mods_profiles_apply(profile_id: str):
    from ..game_mods import install as gm_install, profiles as gm_profiles
    try:
        return gm_profiles.apply_profile(profile_id, config.settings().account_id)
    except gm_install.ModError as e:
        raise HTTPException(400, str(e))


@app.delete("/mods/profiles/{profile_id}")
def mods_profiles_delete(profile_id: str):
    from ..game_mods import install as gm_install, profiles as gm_profiles
    try:
        return {"deleted": gm_profiles.delete_profile(profile_id)}
    except gm_install.ModError as e:
        raise HTTPException(400, str(e))


class DiscordRpcIn(BaseModel):
    enabled: bool


class DiscordActivityIn(BaseModel):
    page: str = Field("draft", max_length=32)
    hero_id: int | None = None


@app.get("/discord-rpc/status")
def discord_rpc_status():
    return discord_rpc.status()


@app.put("/discord-rpc")
def discord_rpc_toggle(body: DiscordRpcIn):
    return discord_rpc.set_enabled(body.enabled)


@app.post("/discord-rpc/activity")
def discord_rpc_activity(body: DiscordActivityIn):
    return discord_rpc.set_ui_context(body.page, body.hero_id)


@app.get("/dota-guide/{hero_id}")
def dota_guide_for_hero(hero_id: int):
    """Read the user's currently selected Dota 2 guide for `hero_id` from herobuilds.cfg / Workshop / cloud."""
    return dota_guides.active_guide(hero_id, config.settings().account_id)


@app.get("/dota-configs/status")
def dota_configs_status():
    return dota_configs.status(config_switcher)


@app.post("/dota-configs/capture")
def dota_configs_capture(body: ConfigCaptureIn):
    return _cfg_call(
        dota_configs.capture_from_account,
        body.account_id, body.name, body.note, body.categories, body.profile_id,
    )


@app.post("/dota-configs/import")
async def dota_configs_import(request: Request):
    meta, blobs = _unbundle(await request.body())
    names = meta.get("filenames") or []
    if not isinstance(names, list) or len(names) != len(blobs):
        raise HTTPException(400, "не совпадает список файлов")
    pairs = [(str(n), b) for n, b in zip(names, blobs)]
    return _cfg_call(
        dota_configs.create_from_upload,
        str(meta.get("name") or ""), str(meta.get("note") or ""), pairs,
        meta.get("profile_id"),
    )


@app.patch("/dota-configs/profiles/{profile_id}")
def dota_configs_update(profile_id: str, body: ConfigUpdateIn):
    return _cfg_call(
        dota_configs.update_profile,
        profile_id, body.name, body.note, body.autoexec_text, body.remove_files,
    )


@app.delete("/dota-configs/profiles/{profile_id}")
def dota_configs_delete(profile_id: str):
    return _cfg_call(dota_configs.delete_profile, profile_id)


@app.post("/dota-configs/apply")
def dota_configs_apply(body: ConfigApplyIn):
    return _cfg_call(dota_configs.apply_profile, body.profile_id, body.account_id, body.categories, False)


@app.post("/dota-configs/apply-all")
def dota_configs_apply_all(body: ConfigApplyAllIn):
    return _cfg_call(dota_configs.apply_to_all, body.profile_id, body.categories)


@app.post("/dota-configs/restore")
def dota_configs_restore(body: ConfigRestoreIn):
    return _cfg_call(dota_configs.restore_backup, body.account_id, body.backup_id)


@app.put("/dota-configs/binding")
def dota_configs_binding(body: ConfigBindingIn):
    return _cfg_call(dota_configs.set_binding, body.account_id, body.profile_id)


@app.put("/dota-configs/auto")
def dota_configs_auto(body: ConfigAutoIn):
    kwargs = {}
    if "auto_switch" in body.model_fields_set:
        kwargs["auto_switch"] = body.auto_switch
    if "default_profile" in body.model_fields_set:
        kwargs["default_profile"] = body.default_profile
    res = _cfg_call(dota_configs.set_auto_settings, **kwargs)
    if res.get("auto_switch"):
        config_switcher.sync_now()
    return res


@app.post("/dota-configs/sync-now")
def dota_configs_sync_now():
    return {"applied": _cfg_call(config_switcher.sync_now)}


class DailyBackupSettingsIn(BaseModel):
    enabled: bool | None = None
    keep_days: int | None = Field(None, ge=3, le=90)


class DailyCaptureIn(BaseModel):
    account_id: int | None = Field(None, ge=1)


class DailyRestoreIn(BaseModel):
    account_id: int = Field(..., ge=1)
    day: str = Field(..., min_length=10, max_length=10)


@app.put("/dota-configs/daily-settings")
def dota_configs_daily_settings(body: DailyBackupSettingsIn):
    return _cfg_call(dota_configs.set_daily_backup_settings, body.enabled, body.keep_days)


@app.post("/dota-configs/daily-capture")
def dota_configs_daily_capture(body: DailyCaptureIn):
    return {"created": _cfg_call(dota_configs.ensure_daily_snapshots, True, body.account_id)}


@app.post("/dota-configs/daily-restore")
def dota_configs_daily_restore(body: DailyRestoreIn):
    return _cfg_call(dota_configs.restore_daily_snapshot, body.account_id, body.day)


@app.delete("/dota-configs/daily/{account_id}/{day}")
def dota_configs_daily_delete(account_id: int, day: str):
    return _cfg_call(dota_configs.delete_daily_snapshot, account_id, day)


@app.post("/debug/log")
def debug_log(body: DebugLogIn):
    """The UI's hidden debug mode (wheel events and the like) appends here: logs/ui-debug.log in
    the user's data folder. Kept under ~2 MB: the older half goes when it grows past that."""
    path = config.ROOT / "logs" / "ui-debug.log"
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists() and path.stat().st_size > UI_DEBUG_MAX:
        data = path.read_bytes()
        path.write_bytes(data[len(data) // 2:])
    with path.open("a", encoding="utf-8") as f:
        for line in body.lines:
            f.write(line[:4000].replace("\n", " ") + "\n")
    return {"ok": True, "path": str(path)}


@app.get("/data/patch-status")
def data_patch_status(check: bool = False):
    """Is the data behind Dota's newest patch (Valve's patch list, checked in the background)?
    `check`: ask Valve now."""
    from .. import patch_watch
    if check:
        patch_watch.check()
    return patch_watch.status()


@app.post("/data/refresh")
def data_refresh():
    return jobs.start("refresh", refresh.run).public()


# ---------- updates of the app (updates.py) ------------------------------------------------------

@app.get("/update/check")
def update_check(current: str = Query(..., max_length=20)):
    if os.environ.get("DRAFTER_NO_BUILD_LOAD") == "1":   # tests: never hit the network
        raise HTTPException(503, "проверка обновлений выключена в тестах")
    try:
        return updates.check(current)
    except updates.UpdateError as e:
        raise HTTPException(502, str(e)) from e


@app.post("/update/download")
def update_download():
    return jobs.start("update", updates.download).public()


@app.get("/update/ready")
def update_ready():
    return {"ready": updates.ready()}


@app.get("/jobs")
def job_list():
    return [j.public() for j in sorted(jobs.jobs.values(), key=lambda j: -j.started)]


@app.get("/jobs/{job_id}")
def job(job_id: str):
    j = jobs.jobs.get(job_id)
    if not j:
        raise HTTPException(404, "нет такой задачи")
    return j.public()


@app.websocket("/events")
async def events(ws: WebSocket):
    t = token()
    if t and not hmac.compare_digest(ws.query_params.get("token", ""), t):
        await ws.close(code=4401)
        return
    await ws.accept()
    q = bus.subscribe()
    try:
        await ws.send_json({"type": "hello"})
        while True:
            await ws.send_json(await q.get())
    except WebSocketDisconnect:
        pass
    finally:
        bus.unsubscribe(q)
