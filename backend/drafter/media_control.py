"""Windows media playback info & track controls for the in-game overlay (SoundCloud, browsers, Spotify, etc.).

- Track switching (`prev`, `toggle`, `next`) uses Win32 hardware media keys (`VK_MEDIA_*` via
  `user32.keybd_event`): <1 ms latency, works for SoundCloud in any browser (Chrome, Edge,
  Firefox, Brave, Opera) and desktop players without ever stealing focus from Dota 2.
- Live track metadata (title, artist, playing/paused, app name) is polled lazily via Windows
  GSMTC (GlobalSystemMediaTransportControls) in a background thread with `CREATE_NO_WINDOW`,
  so HTTP requests never block and no console window ever flashes.
"""

from __future__ import annotations

import base64
import ctypes
import hashlib
import json
import os
import subprocess
import threading
import time

try:
    import cv2
    import numpy as np
except Exception:  # pragma: no cover - optional in lightweight test envs
    cv2 = None  # type: ignore[assignment]
    np = None  # type: ignore[assignment]

from . import audio_volume

VK_MEDIA_NEXT_TRACK = 0xB0
VK_MEDIA_PREV_TRACK = 0xB1
VK_MEDIA_PLAY_PAUSE = 0xB3
KEYEVENTF_EXTENDEDKEY = 0x0001
KEYEVENTF_KEYUP = 0x0002

_ACTION_VK = {
    "next": VK_MEDIA_NEXT_TRACK,
    "prev": VK_MEDIA_PREV_TRACK,
    "toggle": VK_MEDIA_PLAY_PAUSE,
}

_GSMTC_SCRIPT = r"""
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
})[0]
function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(2500) | Out-Null
    $netTask.Result
}
[Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager, Windows.Media.Control, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IRandomAccessStreamWithContentType, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
[Windows.Storage.Streams.IInputStream, Windows.Storage.Streams, ContentType=WindowsRuntime] | Out-Null
$asStream = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1
})[0]
$mgr = Await ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager]::RequestAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionManager])
$cur = $mgr.GetCurrentSession()
$curId = if ($cur) { $cur.SourceAppUserModelId } else { '' }
$out = @()
foreach ($s in $mgr.GetSessions()) {
    try {
        $p = Await ($s.TryGetMediaPropertiesAsync()) ([Windows.Media.Control.GlobalSystemMediaTransportControlsSessionMediaProperties])
        $pb = $s.GetPlaybackInfo()
        $thumb = ''
        if ($p.Thumbnail -and $asStream) {
            try {
                $rs = Await ($p.Thumbnail.OpenReadAsync()) ([Windows.Storage.Streams.IRandomAccessStreamWithContentType])
                $ns = $asStream.Invoke($null, @($rs))
                $ms = New-Object System.IO.MemoryStream
                $ns.CopyTo($ms)
                $bytes = $ms.ToArray()
                if ($bytes.Length -gt 0 -and $bytes.Length -le 6291456) {
                    $thumb = [Convert]::ToBase64String($bytes)
                }
                $ms.Dispose()
                $ns.Dispose()
            } catch {}
        }
        $out += @{
            app = [string]$s.SourceAppUserModelId
            title = [string]$p.Title
            artist = [string]$p.Artist
            status = [int]$pb.PlaybackStatus
            current = ($s.SourceAppUserModelId -eq $curId)
            thumb = $thumb
        }
    } catch {}
}
if ($out.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($out) -Compress }
"""

_lock = threading.Lock()
_cache: dict = {
    "available": os.name == "nt",
    "playing": False,
    "title": "",
    "artist": "",
    "source": "",
    "app_id": "",
    "cover": "",
    "cover_hash": "",
    "accent": "",
    "volume": 1.0,
    "muted": False,
    "volume_scope": "none",
    "volume_app": "",
    "volume_ts": 0.0,
    "ts": 0.0,
}
_refreshing = False
_TTL = 2.0
_cover_memo: tuple[str, str, str] = ("", "", "")  # (raw_sha1, data_url, accent_hex)


def _process_cover(raw_b64: str) -> tuple[str, str, str]:
    """Normalize a raw GSMTC thumbnail into a compact 112x112 JPEG data URL + dominant accent hex."""
    global _cover_memo
    if not raw_b64:
        return "", "", ""
    digest = hashlib.sha1(raw_b64.encode("ascii", errors="ignore")).hexdigest()[:12]
    if _cover_memo[0] == digest:
        return _cover_memo
    try:
        raw = base64.b64decode(raw_b64)
    except Exception:
        return "", "", ""
    if not raw:
        return "", "", ""
    if cv2 is not None and np is not None:
        arr = np.frombuffer(raw, dtype=np.uint8)
        img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
        if img is not None and img.size > 0:
            h, w = img.shape[:2]
            side = min(h, w)
            y0, x0 = (h - side) // 2, (w - side) // 2
            sq = img[y0 : y0 + side, x0 : x0 + side]
            if side != 112:
                interp = cv2.INTER_AREA if side > 112 else cv2.INTER_LINEAR
                sq = cv2.resize(sq, (112, 112), interpolation=interp)
            # Dominant bright saturated hue for subtle widget rim glow
            accent = ""
            try:
                small = cv2.resize(sq, (24, 24), interpolation=cv2.INTER_AREA)
                hsv = cv2.cvtColor(small, cv2.COLOR_BGR2HSV).reshape(-1, 3)
                sat = hsv[:, 1].astype(np.float32)
                val = hsv[:, 2].astype(np.float32)
                wgt = (sat / 255.0) * (val / 255.0) * (sat > 45) * (val > 45)
                if float(wgt.sum()) > 0.2:
                    bgr = small.reshape(-1, 3).astype(np.float32)
                    mean_bgr = (bgr * wgt[:, None]).sum(axis=0) / wgt.sum()
                    hsv1 = cv2.cvtColor(np.uint8([[mean_bgr]]), cv2.COLOR_BGR2HSV)[0, 0].astype(int)
                    hsv1[1] = max(int(hsv1[1]), 145)
                    hsv1[2] = max(int(hsv1[2]), 210)
                    b, g, r = cv2.cvtColor(np.uint8([[hsv1]]), cv2.COLOR_HSV2BGR)[0, 0]
                    accent = f"#{int(r):02x}{int(g):02x}{int(b):02x}"
            except Exception:
                accent = ""
            ok, enc = cv2.imencode(".jpg", sq, [int(cv2.IMWRITE_JPEG_QUALITY), 86])
            if ok:
                data_url = "data:image/jpeg;base64," + base64.b64encode(enc.tobytes()).decode("ascii")
                _cover_memo = (digest, data_url, accent)
                return _cover_memo
    # Fallback without cv2: detect magic bytes for mime type
    mime = "image/png" if raw[:4] == b"\x89PNG" else "image/webp" if raw[:4] == b"RIFF" else "image/jpeg"
    data_url = f"data:{mime};base64,{raw_b64}"
    _cover_memo = (digest, data_url, "")
    return _cover_memo


def _friendly_source(app_id: str, title: str, artist: str) -> str:
    low = f"{app_id} {title} {artist}".lower()
    if "soundcloud" in low:
        return "SoundCloud"
    if "spotify" in low:
        return "Spotify"
    if "yandex" in low:
        return "Яндекс Музыка"
    if "chrome" in low:
        return "Chrome"
    if "msedge" in low or "edge" in low:
        return "Edge"
    if "firefox" in low or "308046b0af4a39cb" in low or "8df5d1878565e047" in low:
        return "Браузер"
    if "brave" in low:
        return "Brave"
    if "opera" in low:
        return "Opera"
    return "Медиа"


def _pick_session(sessions: list[dict]) -> dict | None:
    if not sessions:
        return None

    def score(s: dict) -> tuple[int, int, int, int]:
        title = str(s.get("title") or "").strip()
        artist = str(s.get("artist") or "").strip()
        app = str(s.get("app") or "").lower()
        is_sc = 1 if "soundcloud" in f"{app} {title} {artist}".lower() else 0
        is_playing = 1 if int(s.get("status") or 0) == 4 else 0
        has_title = 1 if title else 0
        is_cur = 1 if s.get("current") else 0
        return (is_playing, is_sc, has_title, is_cur)

    return max(sessions, key=score)


def _probe_gsmtc() -> dict | None:
    if os.name != "nt":
        return None
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        proc = subprocess.run(
            ["powershell", "-NoProfile", "-NonInteractive", "-Command", _GSMTC_SCRIPT],
            capture_output=True,
            timeout=5.0,
            creationflags=flags,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    if proc.returncode != 0:
        return None
    raw = proc.stdout.decode("utf-8", errors="replace").strip()
    if not raw:
        return None
    try:
        parsed = json.loads(raw)
    except ValueError:
        return None
    sessions = parsed if isinstance(parsed, list) else ([parsed] if isinstance(parsed, dict) else [])
    best = _pick_session(sessions)
    if not best:
        return {
            "available": False,
            "app_id": "",
            "playing": False,
            "title": "",
            "artist": "",
            "source": "",
            "cover": "",
            "cover_hash": "",
            "accent": "",
            "ts": time.time(),
        }
    title = str(best.get("title") or "").strip()
    artist = str(best.get("artist") or "").strip()
    app = str(best.get("app") or "")
    # Clean trailing " - SoundCloud" from browser tab titles
    if title.lower().endswith(" - soundcloud"):
        title = title[:-13].strip()
    cover_hash, cover, accent = _process_cover(str(best.get("thumb") or ""))
    return {
        "available": True,
        "playing": int(best.get("status") or 0) == 4,
        "title": title,
        "artist": artist,
        "source": _friendly_source(app, title, artist),
        "app_id": app,
        "cover": cover,
        "cover_hash": cover_hash,
        "accent": accent,
        "ts": time.time(),
    }


def player_volume(app_hint: str) -> dict | None:
    if os.name != "nt":
        return None
    try:
        v = audio_volume.get_volume(app_hint)
        return {
            "volume": v["volume"],
            "muted": v["muted"],
            "volume_scope": v["scope"],
            "volume_app": v["app"],
            "volume_ts": time.time(),
        }
    except Exception:
        return None


def _refresh_bg(delay: float = 0.0) -> None:
    global _refreshing
    try:
        if delay > 0:
            time.sleep(delay)
        res = _probe_gsmtc()
        app_hint = str((res or {}).get("app_id") or "")
        vol = player_volume(app_hint) if app_hint else None
        with _lock:
            if res is not None:
                _cache.update(res)
            else:
                _cache["ts"] = time.time()
            if vol is not None:
                _cache.update(vol)
            else:
                _cache.update(volume_scope="none", volume_app="")
    finally:
        with _lock:
            _refreshing = False


def now_playing() -> dict:
    """Return latest cached track metadata + audio session volume and refresh lazily in background."""
    global _refreshing
    with _lock:
        snap = dict(_cache)
        stale = (time.time() - snap.get("ts", 0.0)) >= _TTL
        vol_stale = (time.time() - snap.get("volume_ts", 0.0)) >= 3.0
        if os.name == "nt" and stale and not _refreshing:
            _refreshing = True
            threading.Thread(target=_refresh_bg, name="media-gsmtc", daemon=True).start()
    if os.name == "nt" and vol_stale and snap.get("volume_scope") == "none":
        # Fast first read (<25 ms) so the initial slider matches real volume right away
        vol = player_volume(str(snap.get("app_id") or ""))
        if vol is not None:
            with _lock:
                _cache.update(vol)
                snap.update(vol)
    snap.pop("app_id", None)
    snap.pop("volume_ts", None)
    return snap


def set_volume(volume: float | None = None, muted: bool | None = None, *, app_hint: str = "") -> dict:
    """Adjust the active music player's WASAPI volume (0..1) or mute state without affecting Dota 2."""
    with _lock:
        app_hint = app_hint or str(_cache.get("app_id") or "")
    res = audio_volume.set_volume(volume, muted=muted, app_hint=app_hint)
    with _lock:
        _cache["volume"] = res["volume"]
        _cache["muted"] = res["muted"]
        _cache["volume_scope"] = res["scope"]
        _cache["volume_app"] = res["app"]
        _cache["volume_ts"] = time.time()
    return {
        "ok": True,
        "volume": res["volume"],
        "muted": res["muted"],
        "volume_scope": res["scope"],
        "volume_app": res["app"],
    }


def send_action(action: str) -> dict:
    """Send a hardware media key (`prev`, `toggle`, `next`) without stealing game focus."""
    vk = _ACTION_VK.get(action)
    if vk is None:
        raise ValueError(f"неизвестная команда медиа: {action}")
    if os.name == "nt":
        user32 = ctypes.windll.user32
        user32.keybd_event(vk, 0, KEYEVENTF_EXTENDEDKEY, 0)
        user32.keybd_event(vk, 0, KEYEVENTF_EXTENDEDKEY | KEYEVENTF_KEYUP, 0)
    # Schedule quick metadata refresh so track title/play state updates promptly
    global _refreshing
    with _lock:
        if action == "toggle":
            _cache["playing"] = not _cache.get("playing", False)
        if os.name == "nt" and not _refreshing:
            _refreshing = True
            threading.Thread(target=_refresh_bg, args=(0.45,), name="media-gsmtc-post", daemon=True).start()
    return {"ok": True, "action": action, "playing": _cache.get("playing", False)}
