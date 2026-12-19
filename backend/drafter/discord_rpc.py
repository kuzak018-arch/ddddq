"""Discord Rich Presence via Discord's local Windows Named Pipe (`\\\\.\\pipe\\discord-ipc-0..9`).

Zero external dependencies: uses standard Discord IPC framing (`<II` opcode + length + UTF-8 JSON).
Shows live Dota 2 match state (hero, clock, net worth / CS), active draft state (picks, role),
or current Dota Drafter activity (viewing a hero / build / meta / profile / grids / settings).
Never blocks the API and reconnects automatically when Discord starts.
"""

from __future__ import annotations

import json
import os
import struct
import threading
import time
import uuid
from pathlib import Path
from typing import Callable

from . import config
from .data import constants

# Verified Discord Detectable Application ID for Dota 2 (handshake READY confirmed against Discord Desktop)
DEFAULT_APP_ID = "356875988589740042"
STATE_FILE = "discord_rpc.json"
POLL_SECONDS = 15.0

PAGE_ACTIVITY: dict[str, tuple[str, str]] = {
    "draft": ("Планирует драфт", "Dota Drafter"),
    "hero": ("Выбирает героя", "Dota Drafter · база героев"),
    "builds": ("Смотрит сборки героев", "Dota Drafter · билды"),
    "top": ("Смотрит игры топов", "Dota Drafter · реплеи"),
    "meta": ("Изучает мету патча", "Dota Drafter · тир-лист"),
    "profile": ("Смотрит профиль и MMR", "Dota Drafter · статистика"),
    "grids": ("Настраивает сетки и моды", "Dota Drafter · оформление"),
    "patches": ("Читает патчноут", "Dota Drafter"),
    "settings": ("Настраивает Dota Drafter", "Dota Drafter"),
    "vision": ("Калибрует чтение экрана", "Dota Drafter"),
}


def _hero_name(hero_id: int | None) -> str | None:
    if not hero_id:
        return None
    try:
        h = constants.hero_by_id().get(int(hero_id))
        return str(h.get("name")) if h and h.get("name") else None
    except Exception:  # noqa: BLE001
        return None


class DiscordRPC:
    def __init__(
        self,
        get_live: Callable[[], dict | None],
        get_draft: Callable[[], dict | None] | None = None,
    ):
        self._get_live = get_live
        self._get_draft = get_draft
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._wake = threading.Event()
        self._thread: threading.Thread | None = None
        self._pipe = None
        self._connected = False
        self._last_error: str | None = None
        self._last_payload_key: str | None = None
        self._last_activity: dict | None = None
        self._started_at = int(time.time())
        self._ui: dict[str, object] = {"page": "draft", "hero_id": None}
        self._enabled = self._load_enabled()

    def _app_id(self) -> str:
        return os.getenv("DISCORD_APP_ID", "").strip() or DEFAULT_APP_ID

    def _state_path(self) -> Path:
        return config.DATA / STATE_FILE

    def _load_enabled(self) -> bool:
        try:
            raw = json.loads(self._state_path().read_text(encoding="utf-8"))
            if isinstance(raw, dict) and "enabled" in raw:
                return bool(raw["enabled"])
        except (OSError, ValueError):
            pass
        return True

    def _save_enabled(self, enabled: bool) -> None:
        p = self._state_path()
        p.parent.mkdir(parents=True, exist_ok=True)
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps({"enabled": bool(enabled)}, indent=2), encoding="utf-8")
        os.replace(tmp, p)

    def set_enabled(self, enabled: bool) -> dict:
        with self._lock:
            self._save_enabled(enabled)
            self._enabled = bool(enabled)
            if not self._enabled:
                self._clear_and_close()
            else:
                self._last_payload_key = None
        if self._enabled:
            self.start()
            self._wake.set()
        return self.status()

    def set_ui_context(self, page: str, hero_id: int | None = None) -> dict:
        clean_page = (page or "draft").strip().lower()
        clean_hero = int(hero_id) if hero_id else None
        with self._lock:
            self._ui = {"page": clean_page, "hero_id": clean_hero}
            activity = self._build_activity()
            new_key = f"{activity.get('details')}|{activity.get('state')}"
            changed = new_key != self._last_payload_key
            self._last_activity = {"details": activity.get("details"), "state": activity.get("state")}
        if changed and self._enabled:
            self._wake.set()
        return self.status()

    def notify(self) -> None:
        if self._enabled:
            self._wake.set()

    def status(self) -> dict:
        with self._lock:
            return {
                "enabled": self._enabled,
                "connected": self._connected,
                "error": self._last_error if self._enabled and not self._connected else None,
                "activity": self._last_activity if self._enabled else None,
            }

    def start(self) -> None:
        with self._lock:
            if self._thread and self._thread.is_alive():
                return
            self._stop.clear()
            self._thread = threading.Thread(target=self._loop, name="discord-rpc", daemon=True)
            self._thread.start()

    def stop(self) -> None:
        self._stop.set()
        self._wake.set()
        with self._lock:
            self._clear_and_close()

    def _send(self, opcode: int, payload: dict) -> None:
        if not self._pipe:
            raise OSError("pipe closed")
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        header = struct.pack("<II", opcode, len(raw))
        if self._pipe.write(header + raw) != len(header) + len(raw):
            raise OSError("incomplete Discord IPC write")
        self._pipe.flush()

    def _read_once(self) -> dict | None:
        if not self._pipe:
            return None
        deadline = time.monotonic() + 1.5

        def read_exact(size: int) -> bytes | None:
            data = bytearray()
            while len(data) < size and time.monotonic() < deadline and not self._stop.is_set():
                try:
                    chunk = self._pipe.read(size - len(data))
                except BlockingIOError:
                    chunk = None
                except OSError as exc:
                    if getattr(exc, "winerror", None) != 232:  # ERROR_NO_DATA on a nonblocking Windows pipe
                        raise
                    chunk = None
                if chunk == b"":
                    break
                if chunk:
                    data.extend(chunk)
                else:
                    self._stop.wait(0.01)
            return bytes(data) if len(data) == size else None

        hdr = read_exact(8)
        if not hdr or len(hdr) < 8:
            return None
        _op, length = struct.unpack("<II", hdr)
        if length <= 0 or length > 1 << 20:
            return None
        body = read_exact(length)
        return json.loads(body.decode("utf-8", errors="replace")) if body else None

    def _connect(self) -> bool:
        if os.name != "nt":
            self._last_error = "Поддерживается только на Windows"
            return False
        app_id = self._app_id()
        for i in range(10):
            path = rf"\\.\pipe\discord-ipc-{i}"
            try:
                self._pipe = open(path, "r+b", buffering=0)
                if hasattr(os, "set_blocking"):
                    try:
                        os.set_blocking(self._pipe.fileno(), False)
                    except OSError:
                        pass
                self._send(0, {"v": 1, "client_id": app_id})
                reply = self._read_once()
                if not isinstance(reply, dict) or reply.get("evt") != "READY":
                    msg = reply.get("message") if isinstance(reply, dict) else "handshake failed"
                    raise OSError(f"Discord IPC: {msg}")
                self._connected = True
                self._last_error = None
                return True
            except (OSError, ValueError) as exc:
                if self._pipe:
                    try:
                        self._pipe.close()
                    except OSError:
                        pass
                    self._pipe = None
                # Remember a concrete handshake error if a pipe actually existed
                if "Discord IPC:" in str(exc):
                    self._last_error = str(exc)
        self._connected = False
        if not self._last_error:
            self._last_error = "Discord не запущен"
        return False

    def _clear_and_close(self) -> None:
        if self._pipe:
            try:
                self._send(
                    1,
                    {"cmd": "SET_ACTIVITY", "args": {"pid": os.getpid(), "activity": None}, "nonce": str(uuid.uuid4())},
                )
            except OSError:
                pass
            try:
                self._pipe.close()
            except OSError:
                pass
            self._pipe = None
        self._connected = False
        self._last_payload_key = None

    def _build_activity(self) -> dict:
        snap = None
        try:
            snap = self._get_live()
        except Exception:  # noqa: BLE001
            snap = None

        draft = None
        if self._get_draft:
            try:
                draft = self._get_draft()
            except Exception:  # noqa: BLE001
                draft = None

        # 1. Live Dota 2 match via GSI takes top priority
        if snap and snap.get("phase") == "game" and snap.get("live"):
            live = snap["live"]
            hero = _hero_name(live.get("hero_id") or snap.get("hero_id"))
            clock = live.get("clock")
            parts: list[str] = []
            start_ts = self._started_at
            if isinstance(clock, (int, float)):
                minutes, seconds = divmod(abs(int(clock)), 60)
                parts.append(f"{'-' if clock < 0 else ''}{minutes}:{seconds:02d}")
                if clock >= 0:
                    start_ts = int(time.time() - int(clock))
            if live.get("net_worth"):
                parts.append(f"NW {int(live['net_worth']):,}".replace(",", " "))
            elif live.get("last_hits") is not None:
                parts.append(f"CS {int(live['last_hits'])}")
            details = f"В матче за {hero}" if hero else "В матче Dota 2"
            state = f"{' · '.join(parts)} · Dota Drafter" if parts else "Dota Drafter"
            return {"details": details, "state": state, "timestamps": {"start": start_ts}}

        allies = [h for h in (draft.get("allies") or []) if h] if isinstance(draft, dict) else []
        enemies = [h for h in (draft.get("enemies") or []) if h] if isinstance(draft, dict) else []
        bans = [h for h in (draft.get("bans") or []) if h] if isinstance(draft, dict) else []
        pos = int(draft.get("pos") or 1) if isinstance(draft, dict) else 1
        my_hero = _hero_name(draft.get("my_hero") if isinstance(draft, dict) else None)

        # 2. Live GSI hero selection / drafting
        if snap and snap.get("phase") == "draft":
            if my_hero:
                details = f"Драфтит в матче · {my_hero}"
            elif allies or enemies:
                details = f"Драфтит в матче ({len(allies)}v{len(enemies)})"
            else:
                details = "Выбор героев в матче"
            return {
                "details": details,
                "state": f"Dota Drafter · pos {pos}",
                "timestamps": {"start": self._started_at},
            }

        # 3. Current Dota Drafter UI activity (hero page, draft planner, meta, profile, grids, etc.)
        page = str(self._ui.get("page") or "draft")
        ui_hero = _hero_name(self._ui.get("hero_id") if isinstance(self._ui.get("hero_id"), int) else None)

        if page in ("hero", "builds", "top") and ui_hero:
            prefix = "Смотрит билд" if page == "builds" else "Игры топов" if page == "top" else "Смотрит героя"
            sub = "Dota Drafter · билды и контры" if page == "builds" else "Dota Drafter · реплеи" if page == "top" else "Dota Drafter · способности и билды"
            return {
                "details": f"{prefix}: {ui_hero}",
                "state": sub,
                "timestamps": {"start": self._started_at},
            }

        if page == "draft":
            if my_hero:
                details = f"Драфтит · {my_hero} ({len(allies)}v{len(enemies)})"
            elif allies or enemies:
                details = f"Драфтит ({len(allies)}v{len(enemies)})"
            else:
                details = "Планирует драфт"
            extra = f" · {len(bans)} бан." if bans else ""
            return {
                "details": details,
                "state": f"Dota Drafter · pos {pos}{extra}",
                "timestamps": {"start": self._started_at},
            }

        details, state = PAGE_ACTIVITY.get(page, ("В Dota Drafter", "Помощник по Dota 2"))
        return {"details": details, "state": state, "timestamps": {"start": self._started_at}}

    def _tick(self) -> None:
        with self._lock:
            if not self._enabled:
                if self._pipe:
                    self._clear_and_close()
                return
            if not self._connected:
                if not self._connect():
                    return
            activity = self._build_activity()
            key = f"{activity.get('details')}|{activity.get('state')}"
            self._last_activity = {"details": activity.get("details"), "state": activity.get("state")}
            if key == self._last_payload_key:
                return
            try:
                self._send(
                    1,
                    {
                        "cmd": "SET_ACTIVITY",
                        "args": {"pid": os.getpid(), "activity": activity},
                        "nonce": str(uuid.uuid4()),
                    },
                )
                self._read_once()
                self._last_payload_key = key
            except OSError:
                self._clear_and_close()
                self._last_error = "Соединение с Discord потеряно"

    def _loop(self) -> None:
        if self._stop.wait(1.2):
            return
        while not self._stop.is_set():
            try:
                if self._enabled:
                    self._tick()
            except Exception:  # noqa: BLE001
                pass
            self._wake.wait(POLL_SECONDS)
            self._wake.clear()
