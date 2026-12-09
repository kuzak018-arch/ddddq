"""Optional Discord Rich Presence via Discord's local Windows Named Pipe (`\\\\.\\pipe\\discord-ipc-0..9`).

Zero external dependencies: uses standard Discord IPC framing (`<II` opcode + length + UTF-8 JSON).
Disabled by default; when enabled by the user in Settings -> Программа, shows current Dota 2
match stage (menu / draft / in-match hero + game clock + net worth / LH) in Discord Desktop.
Never blocks the API and fails silently when Discord is not running.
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

# Official Valve Dota 2 Discord App ID (public, standard across Dota tools)
DEFAULT_APP_ID = "418560220407300097"
STATE_FILE = "discord_rpc.json"
POLL_SECONDS = 15.0


class DiscordRPC:
    def __init__(self, get_live: Callable[[], dict | None]):
        self._get_live = get_live
        self._lock = threading.RLock()
        self._stop = threading.Event()
        self._thread: threading.Thread | None = None
        self._pipe = None
        self._connected = False
        self._last_error: str | None = None
        self._last_payload_key: str | None = None
        self._enabled = self._load_enabled()

    def _state_path(self) -> Path:
        return config.DATA / STATE_FILE

    def _load_enabled(self) -> bool:
        try:
            raw = json.loads(self._state_path().read_text(encoding="utf-8"))
            return isinstance(raw, dict) and raw.get("enabled") is True
        except (OSError, ValueError):
            return False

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
        return self.status()

    def status(self) -> dict:
        with self._lock:
            return {
                "enabled": self._enabled,
                "connected": self._connected,
                "error": self._last_error if self._enabled and not self._connected else None,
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
        deadline = time.monotonic() + 1.0

        def read_exact(size):
            data = bytearray()
            while len(data) < size and time.monotonic() < deadline and not self._stop.is_set():
                try:
                    chunk = self._pipe.read(size - len(data))
                except BlockingIOError:
                    chunk = None
                except OSError as exc:
                    if exc.winerror != 232:  # ERROR_NO_DATA on a nonblocking Windows pipe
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
        for i in range(10):
            path = rf"\\.\pipe\discord-ipc-{i}"
            try:
                self._pipe = open(path, "r+b", buffering=0)
                os.set_blocking(self._pipe.fileno(), False)
                self._send(0, {"v": 1, "client_id": DEFAULT_APP_ID})
                reply = self._read_once()
                if not isinstance(reply, dict) or reply.get("evt") != "READY":
                    raise OSError("Discord IPC handshake failed")
                self._connected = True
                self._last_error = None
                return True
            except (OSError, ValueError):
                if self._pipe:
                    try:
                        self._pipe.close()
                    except OSError:
                        pass
                    self._pipe = None
        self._connected = False
        self._last_error = "Discord не запущен"
        return False

    def _clear_and_close(self) -> None:
        if self._pipe:
            try:
                self._send(1, {"cmd": "SET_ACTIVITY", "args": {"pid": os.getpid(), "activity": None}, "nonce": str(uuid.uuid4())})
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

        if snap and snap.get("phase") == "game" and snap.get("live"):
            live = snap["live"]
            hid = live.get("hero_id") or snap.get("hero_id")
            hero_name = None
            if hid:
                try:
                    h = constants.hero_by_id().get(int(hid))
                    hero_name = h.get("name") if h else None
                except Exception:  # noqa: BLE001
                    hero_name = None
            clock = live.get("clock")
            mm = None
            if isinstance(clock, (int, float)):
                minutes, seconds = divmod(abs(int(clock)), 60)
                mm = f"{'-' if clock < 0 else ''}{minutes}:{seconds:02d}"
            parts = []
            if mm:
                parts.append(mm)
            if live.get("net_worth"):
                parts.append(f"NW {int(live['net_worth']):,}".replace(",", " "))
            elif live.get("last_hits") is not None:
                parts.append(f"CS {int(live['last_hits'])}")
            details = f"В матче · {hero_name}" if hero_name else "В матче Dota 2"
            state = " · ".join(parts) if parts else "Dota Drafter"
            return {"details": details, "state": state}

        if snap and snap.get("phase") == "draft":
            return {"details": "Выбор героев (драфт)", "state": "Dota Drafter"}

        return {"details": "В меню Dota 2", "state": "Dota Drafter"}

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
                self._last_payload_key = key
            except OSError:
                self._clear_and_close()
                self._last_error = "Соединение с Discord потеряно"

    def _loop(self) -> None:
        if self._stop.wait(2.0):
            return
        while not self._stop.is_set():
            try:
                if self._enabled:
                    self._tick()
            except Exception:  # noqa: BLE001
                pass
            self._stop.wait(POLL_SECONDS)
