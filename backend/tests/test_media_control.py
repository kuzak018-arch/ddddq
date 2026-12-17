"""Tests for Windows media control (SoundCloud / browser track switching & GSMTC session selection)."""

from __future__ import annotations

from drafter import media_control


def test_missing_player_never_redirects_to_master_or_other_browser(monkeypatch):
    from drafter import audio_volume as audio

    sessions = [{"stem": "dota2", "state": 1}, {"stem": "chrome", "state": 1}]
    assert audio._select_sessions(sessions, "Spotify.exe") == []
    assert audio._select_sessions(sessions, "dota2.exe") == []
    monkeypatch.setattr(audio, "_with_endpoint", lambda fn: fn(0))
    monkeypatch.setattr(audio, "_list_sessions", lambda _: ([], []))
    monkeypatch.setattr(audio, "_endpoint_volume", lambda *a, **kw: {"scope": "system"}, raising=False)
    assert audio.get_volume("chrome")["scope"] == "none"
    assert audio.set_volume(0.1, muted=True, app_hint="chrome")["scope"] == "none"


def test_native_volume_is_independent_of_powershell(monkeypatch):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    monkeypatch.setattr(media_control, "now_playing", lambda: 1 / 0)
    monkeypatch.setattr(media_control.audio_volume, "get_volume", lambda hint: {
        "volume": 0.4, "muted": False, "app": hint, "scope": "app",
    })
    client = TestClient(api.app)
    result = client.get("/media/volume", params={"app_id": "chrome"}).json()
    assert result["volume_app"] == "chrome"
    assert result["volume_scope"] == "app"


def test_pick_session_prefers_playing_and_soundcloud():
    sessions = [
        {"app": "Spotify.exe", "title": "Old Song", "artist": "X", "status": 5, "current": True},
        {"app": "Chrome", "title": "Night Drive - SoundCloud", "artist": "DJ", "status": 4, "current": False},
        {"app": "Edge", "title": "Video", "artist": "Y", "status": 4, "current": False},
    ]
    best = media_control._pick_session(sessions)
    assert best is not None
    assert "SoundCloud" in best["title"]
    assert media_control._friendly_source(best["app"], best["title"], best["artist"]) == "SoundCloud"


def test_media_http_endpoints(monkeypatch):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    monkeypatch.setattr(
        media_control,
        "now_playing",
        lambda: {"available": True, "playing": True, "title": "Track 1", "artist": "Artist", "source": "SoundCloud", "ts": 1.0},
    )
    sent: list[str] = []
    monkeypatch.setattr(
        media_control,
        "send_action",
        lambda action: (sent.append(action) or {"ok": True, "action": action, "playing": True}),
    )

    client = TestClient(api.app)
    r1 = client.get("/media/now")
    assert r1.status_code == 200
    assert r1.json()["source"] == "SoundCloud"

    r2 = client.post("/media/control", json={"action": "next"})
    assert r2.status_code == 200
    assert sent == ["next"]

    r_bad = client.post("/media/control", json={"action": "explode"})
    assert r_bad.status_code == 422


def test_process_cover_normalizes_and_extracts_accent():
    import base64
    import cv2
    import numpy as np

    # Create a 200x120 bright orange test cover (like a SoundCloud artwork)
    img = np.zeros((120, 200, 3), dtype=np.uint8)
    img[:, :] = (30, 120, 245)  # BGR orange
    ok, buf = cv2.imencode(".png", img)
    assert ok
    raw_b64 = base64.b64encode(buf.tobytes()).decode("ascii")

    digest, data_url, accent = media_control._process_cover(raw_b64)
    assert len(digest) == 12
    assert data_url.startswith("data:image/jpeg;base64,")
    assert accent.startswith("#") and len(accent) == 7
