"""Lightweight in-process Windows Core Audio (WASAPI) volume controller via pure `ctypes`.

Targets the active music / browser audio session (SoundCloud in browser, Spotify, Yandex Music,
etc.) while explicitly excluding `dota2.exe`, so sliding the volume bar in the overlay media
widget adjusts your music volume in <3 ms without ever changing Dota 2's volume or spawning
any subprocess. Falls back to system master volume (`IAudioEndpointVolume`) if no media audio
session is currently open.
"""

from __future__ import annotations

import ctypes
import os
import threading
import uuid
from ctypes import POINTER, Structure, byref, c_float, c_int, c_uint, c_ulong, c_void_p, c_wchar_p
from pathlib import Path

_MEDIA_EXES = (
    "spotify",
    "yandex",
    "applemusic",
    "aimp",
    "foobar2000",
    "musicbee",
    "vlc",
    "chrome",
    "msedge",
    "firefox",
    "opera",
    "brave",
    "vivaldi",
    "zen",
    "floorp",
    "waterfox",
    "librewolf",
    "arc",
    "browser",  # Yandex Browser (browser.exe)
)

_EXCLUDED_EXES = ("dota2",)

_lock = threading.Lock()


class _GUID(Structure):
    _fields_ = [
        ("Data1", c_ulong),
        ("Data2", ctypes.c_ushort),
        ("Data3", ctypes.c_ushort),
        ("Data4", ctypes.c_ubyte * 8),
    ]


def _guid(s: str) -> _GUID:
    u = uuid.UUID(s)
    d4 = (ctypes.c_ubyte * 8)(*u.bytes[8:])
    return _GUID(u.time_low, u.time_mid, u.time_hi_version, d4)


if os.name == "nt":
    _ole32 = ctypes.windll.ole32
    _kernel32 = ctypes.windll.kernel32

    _CLSID_MMDeviceEnumerator = _guid("BCDE0395-E52F-467C-8E3D-C4579291692E")
    _IID_IMMDeviceEnumerator = _guid("A95664D2-9614-4F35-A746-DE8DB63617E6")
    _IID_IAudioSessionManager2 = _guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F")
    _IID_IAudioSessionControl2 = _guid("BFB7FF88-7239-4FC9-8FA2-07C950BE9C6D")
    _IID_ISimpleAudioVolume = _guid("87CE5498-68D6-44E5-9215-6DA47EF883D8")
    _IID_IAudioEndpointVolume = _guid("5CDF2C82-841E-4546-9722-0CF74078229A")

    _CLSCTX_ALL = 23
    _COINIT_MULTITHREADED = 0x0
    _E_RENDER = 0
    _E_MULTIMEDIA = 1
    _PROCESS_QUERY_LIMITED_INFORMATION = 0x1000

    _ole32.CoInitializeEx.argtypes = [c_void_p, c_uint]
    _ole32.CoInitializeEx.restype = ctypes.c_long
    _ole32.CoCreateInstance.argtypes = [POINTER(_GUID), c_void_p, c_uint, POINTER(_GUID), POINTER(c_void_p)]
    _ole32.CoCreateInstance.restype = ctypes.c_long

    _kernel32.OpenProcess.argtypes = [c_uint, c_int, c_uint]
    _kernel32.OpenProcess.restype = c_void_p
    _kernel32.CloseHandle.argtypes = [c_void_p]
    _kernel32.CloseHandle.restype = c_int
    _kernel32.QueryFullProcessImageNameW.argtypes = [c_void_p, c_uint, c_wchar_p, POINTER(c_uint)]
    _kernel32.QueryFullProcessImageNameW.restype = c_int


def _vcall(ptr: int, index: int, restype, *argtypes):
    vtbl = ctypes.cast(c_void_p(ptr), POINTER(POINTER(c_void_p))).contents
    fn_type = ctypes.WINFUNCTYPE(restype, c_void_p, *argtypes)
    return fn_type(vtbl[index])


def _release(ptr: int | None) -> None:
    if ptr:
        try:
            _vcall(ptr, 2, c_ulong)(ptr)
        except Exception:
            pass


def _qi(ptr: int, iid: _GUID) -> int:
    out = c_void_p()
    hr = _vcall(ptr, 0, ctypes.c_long, POINTER(_GUID), POINTER(c_void_p))(ptr, byref(iid), byref(out))
    return out.value if hr == 0 and out.value else 0


def _proc_stem(pid: int) -> str:
    if not pid:
        return ""
    h = _kernel32.OpenProcess(_PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
    if not h:
        return ""
    try:
        buf = ctypes.create_unicode_buffer(512)
        sz = c_uint(512)
        if _kernel32.QueryFullProcessImageNameW(h, 0, buf, byref(sz)):
            return Path(buf.value).stem.lower()
        return ""
    finally:
        _kernel32.CloseHandle(h)


def _hint_tokens(app_hint: str) -> list[str]:
    low = (app_hint or "").lower()
    if not low:
        return []
    tokens: list[str] = []
    if "chrome" in low:
        tokens.append("chrome")
    if "msedge" in low or "edge" in low:
        tokens.append("msedge")
    if "firefox" in low or "308046b0af4a39cb" in low:
        tokens.append("firefox")
    if "8df5d1878565e047" in low:
        tokens.extend(["browser", "yandex", "chrome", "msedge", "firefox", "opera", "brave", "zen"])
    if "opera" in low:
        tokens.append("opera")
    if "brave" in low:
        tokens.append("brave")
    if "vivaldi" in low:
        tokens.append("vivaldi")
    if "spotify" in low:
        tokens.append("spotify")
    if "yandex" in low:
        tokens.extend(["yandex", "browser"])
    if low.endswith(".exe"):
        tokens.append(Path(low).stem)
    return tokens


def _select_sessions(sessions: list[dict], app_hint: str = "") -> list[dict]:
    """Pick the audio sessions belonging to the active music player (excluding Dota 2)."""
    usable = [s for s in sessions if s["stem"] and not any(ex in s["stem"] for ex in _EXCLUDED_EXES)]
    if not usable:
        return []

    tokens = _hint_tokens(app_hint)
    if tokens:
        matched = [s for s in usable if any(tok in s["stem"] for tok in tokens)]
        active_matched = [s for s in matched if s["state"] == 1]
        if active_matched:
            # Target every session of the winning executable (browsers often spawn multiple sessions)
            win_stem = active_matched[0]["stem"]
            return [s for s in matched if s["stem"] == win_stem]
        if matched:
            win_stem = matched[0]["stem"]
            return [s for s in matched if s["stem"] == win_stem]

    # Next: any actively playing known media / browser session
    media_active = [s for s in usable if s["state"] == 1 and any(m in s["stem"] for m in _MEDIA_EXES)]
    if media_active:
        win_stem = media_active[0]["stem"]
        return [s for s in usable if s["stem"] == win_stem]

    # Next: any open known media / browser session (even paused)
    media_any = [s for s in usable if any(m in s["stem"] for m in _MEDIA_EXES)]
    if media_any:
        win_stem = media_any[0]["stem"]
        return [s for s in usable if s["stem"] == win_stem]

    return []


def _with_endpoint(fn):
    """Initialize COM, obtain default render IMMDevice, run `fn(dev_ptr)`, and release cleanly."""
    if os.name != "nt":
        return None
    with _lock:
        _ole32.CoInitializeEx(None, _COINIT_MULTITHREADED)
        enum_ptr = c_void_p()
        hr = _ole32.CoCreateInstance(
            byref(_CLSID_MMDeviceEnumerator),
            None,
            _CLSCTX_ALL,
            byref(_IID_IMMDeviceEnumerator),
            byref(enum_ptr),
        )
        if hr != 0 or not enum_ptr.value:
            return None
        dev_ptr = c_void_p()
        try:
            # IMMDeviceEnumerator::GetDefaultAudioEndpoint (vtable 4)
            hr = _vcall(enum_ptr.value, 4, ctypes.c_long, c_int, c_int, POINTER(c_void_p))(
                enum_ptr.value, _E_RENDER, _E_MULTIMEDIA, byref(dev_ptr)
            )
            if hr != 0 or not dev_ptr.value:
                return None
            return fn(dev_ptr.value)
        finally:
            _release(dev_ptr.value)
            _release(enum_ptr.value)


def _list_sessions(dev_ptr: int) -> tuple[list[dict], list[int]]:
    """Return `(sessions_info, com_ptrs_to_release)` for all audio sessions on `dev_ptr`."""
    mgr = c_void_p()
    hr = _vcall(dev_ptr, 3, ctypes.c_long, POINTER(_GUID), c_uint, c_void_p, POINTER(c_void_p))(
        dev_ptr, byref(_IID_IAudioSessionManager2), _CLSCTX_ALL, None, byref(mgr)
    )
    if hr != 0 or not mgr.value:
        return [], []
    senum = c_void_p()
    ptrs: list[int] = [mgr.value]
    try:
        # IAudioSessionManager2::GetSessionEnumerator (vtable 5)
        hr = _vcall(mgr.value, 5, ctypes.c_long, POINTER(c_void_p))(mgr.value, byref(senum))
        if hr != 0 or not senum.value:
            return [], ptrs
        ptrs.append(senum.value)
        count = c_int(0)
        hr = _vcall(senum.value, 3, ctypes.c_long, POINTER(c_int))(senum.value, byref(count))
        if hr != 0 or count.value <= 0:
            return [], ptrs
        out: list[dict] = []
        for i in range(count.value):
            ctrl = c_void_p()
            hr = _vcall(senum.value, 4, ctypes.c_long, c_int, POINTER(c_void_p))(senum.value, i, byref(ctrl))
            if hr != 0 or not ctrl.value:
                continue
            ptrs.append(ctrl.value)
            state = c_int(0)
            _vcall(ctrl.value, 3, ctypes.c_long, POINTER(c_int))(ctrl.value, byref(state))
            ctrl2 = _qi(ctrl.value, _IID_IAudioSessionControl2)
            vol = _qi(ctrl.value, _IID_ISimpleAudioVolume)
            if ctrl2:
                ptrs.append(ctrl2)
            if vol:
                ptrs.append(vol)
            if not ctrl2 or not vol:
                continue
            pid = c_uint(0)
            # IAudioSessionControl2::GetProcessId (vtable 14)
            _vcall(ctrl2, 14, ctypes.c_long, POINTER(c_uint))(ctrl2, byref(pid))
            stem = _proc_stem(pid.value)
            cur_v = c_float(1.0)
            cur_m = c_int(0)
            _vcall(vol, 4, ctypes.c_long, POINTER(c_float))(vol, byref(cur_v))
            _vcall(vol, 6, ctypes.c_long, POINTER(c_int))(vol, byref(cur_m))
            out.append({
                "pid": int(pid.value),
                "stem": stem,
                "state": int(state.value),
                "volume": float(max(0.0, min(1.0, cur_v.value))),
                "muted": bool(cur_m.value),
                "vol_ptr": vol,
            })
        return out, ptrs
    except Exception:
        return [], ptrs


def _endpoint_volume(dev_ptr: int, *, set_level: float | None = None, set_mute: bool | None = None) -> dict | None:
    epv = c_void_p()
    hr = _vcall(dev_ptr, 3, ctypes.c_long, POINTER(_GUID), c_uint, c_void_p, POINTER(c_void_p))(
        dev_ptr, byref(_IID_IAudioEndpointVolume), _CLSCTX_ALL, None, byref(epv)
    )
    if hr != 0 or not epv.value:
        return None
    try:
        # IAudioEndpointVolume: SetMasterVolumeLevelScalar=7, GetMasterVolumeLevelScalar=9, SetMute=14, GetMute=15
        if set_level is not None:
            lvl = max(0.0, min(1.0, float(set_level)))
            _vcall(epv.value, 7, ctypes.c_long, c_float, c_void_p)(epv.value, c_float(lvl), None)
        if set_mute is not None:
            _vcall(epv.value, 14, ctypes.c_long, c_int, c_void_p)(epv.value, 1 if set_mute else 0, None)
        cur_v = c_float(1.0)
        cur_m = c_int(0)
        _vcall(epv.value, 9, ctypes.c_long, POINTER(c_float))(epv.value, byref(cur_v))
        _vcall(epv.value, 15, ctypes.c_long, POINTER(c_int))(epv.value, byref(cur_m))
        return {
            "volume": round(max(0.0, min(1.0, float(cur_v.value))), 3),
            "muted": bool(cur_m.value),
            "scope": "system",
            "app": "Система",
        }
    finally:
        _release(epv.value)


def get_volume(app_hint: str = "") -> dict:
    """Return `{volume: 0..1, muted: bool, scope: 'app'|'system'|'none', app: str}`."""
    def run(dev_ptr: int) -> dict:
        sessions, ptrs = _list_sessions(dev_ptr)
        try:
            picked = _select_sessions(sessions, app_hint)
            if picked:
                # Prefer an active session's reported level when multiple browser sessions exist
                lead = next((s for s in picked if s["state"] == 1), picked[0])
                return {
                    "volume": round(lead["volume"], 3),
                    "muted": bool(lead["muted"]),
                    "scope": "app",
                    "app": lead["stem"],
                }
        finally:
            for p in reversed(ptrs):
                _release(p)
        return _endpoint_volume(dev_ptr) or {"volume": 1.0, "muted": False, "scope": "none", "app": ""}

    res = _with_endpoint(run)
    return res if isinstance(res, dict) else {"volume": 1.0, "muted": False, "scope": "none", "app": ""}


def set_volume(level: float | None = None, *, muted: bool | None = None, app_hint: str = "") -> dict:
    """Set volume (`0.0..1.0`) and/or mute on the active music app session (fallback: master)."""
    def run(dev_ptr: int) -> dict:
        sessions, ptrs = _list_sessions(dev_ptr)
        try:
            picked = _select_sessions(sessions, app_hint)
            if picked:
                for s in picked:
                    if level is not None:
                        lvl = max(0.0, min(1.0, float(level)))
                        _vcall(s["vol_ptr"], 3, ctypes.c_long, c_float, c_void_p)(s["vol_ptr"], c_float(lvl), None)
                    if muted is not None:
                        _vcall(s["vol_ptr"], 5, ctypes.c_long, c_int, c_void_p)(s["vol_ptr"], 1 if muted else 0, None)
                lead = next((s for s in picked if s["state"] == 1), picked[0])
                cur_v = c_float(lead["volume"])
                cur_m = c_int(1 if lead["muted"] else 0)
                _vcall(lead["vol_ptr"], 4, ctypes.c_long, POINTER(c_float))(lead["vol_ptr"], byref(cur_v))
                _vcall(lead["vol_ptr"], 6, ctypes.c_long, POINTER(c_int))(lead["vol_ptr"], byref(cur_m))
                return {
                    "volume": round(max(0.0, min(1.0, float(cur_v.value))), 3),
                    "muted": bool(cur_m.value),
                    "scope": "app",
                    "app": lead["stem"],
                }
        finally:
            for p in reversed(ptrs):
                _release(p)
        return _endpoint_volume(dev_ptr, set_level=level, set_mute=muted) or {
            "volume": 1.0,
            "muted": False,
            "scope": "none",
            "app": "",
        }

    res = _with_endpoint(run)
    return res if isinstance(res, dict) else {"volume": 1.0, "muted": False, "scope": "none", "app": ""}
