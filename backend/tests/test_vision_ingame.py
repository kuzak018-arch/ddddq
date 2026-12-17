"""HUD geometry, recognition and atomic application without private match data."""
import cv2
import numpy as np
import pytest

from drafter.api import session
from drafter.vision import capture, matcher, topbar
from tests.test_vision_bars import frame


@pytest.mark.parametrize("w,h", [(1920, 1080), (1680, 1050), (2560, 1080), (3440, 1440)])
def test_hud_grid_scales_from_clock_and_locks_onto_colour_bars(w, h):
    blank = np.zeros((h, w, 3), np.uint8)
    cal = topbar.locate(blank)
    assert len(cal.radiant) == len(cal.dire) == 5
    for a, b in zip(cal.radiant, reversed(cal.dire)):
        assert a[0] + a[2] + b[0] == pytest.approx(1)
        assert 0 < a[0] < .5 < b[0] < 1 - b[2]
        assert a[1] + a[3] < .06
        assert .035 < a[2] * w / h < .09
    slot = round(.047 * h)
    img, lefts, _ = frame(w, h, slot=slot, pitch=round(slot * 1.12), gap=round(.18 * h))
    cal = topbar.locate(img)
    for rect, left in zip(cal.radiant + cal.dire, lefts):
        assert abs((rect[0] + rect[2] / 2) * w - left - slot / 2) <= 2


def result():
    return {side: [matcher.SlotResult(i, .94, .2, []) for i in ids]
            for side, ids in (("radiant", range(1, 6)), ("dire", range(6, 11)))}


@pytest.mark.parametrize("side,first,enemy", [("radiant", 1, 6), ("dire", 6, 1)])
def test_sides_and_stability(side, first, enemy):
    streak = topbar.Streak()
    assert not streak.offer(result(), side)
    noisy = result()
    noisy["dire"][1].score = .65
    noisy["dire"][2].margin = .01
    noisy["dire"][3].hero = noisy["dire"][4].hero
    assert not streak.offer(noisy, side)
    picks = streak.offer(result(), side)
    assert picks["allies", 0] == first
    assert picks["enemies", 0] == enemy
    assert len(picks) == 6
    assert len(streak.offer(result(), side)) == 6
    assert len(streak.offer(result(), side)) == 10


def test_manual_slots_clears_and_stale_capture(monkeypatch):
    monkeypatch.setattr(session.constants, "hero_by_id", lambda: dict.fromkeys(range(1, 20)))
    state = session.Session(phase="game", side="dire", allies=[7, None, None, None, None],
                            enemies=[1, 2, None, None, None], my_hero=7)
    monkeypatch.setattr(session, "_state", state)
    monkeypatch.setattr(session, "_history", {0: state})
    monkeypatch.setattr(session, "_manual", set())
    edits = session.put_from(state.model_copy(update={"enemies": [10, None, None, None, None]}), 0)
    picks = {("enemies", 0): 3, ("enemies", 1): 2, ("enemies", 2): 5,
             ("enemies", 3): 7, ("allies", 0): 6, ("allies", 1): 7}
    assert not session.fill_ingame(state.rev, "dire", picks)
    assert not session.fill_ingame(edits.rev, "radiant", picks)
    assert session.fill_ingame(edits.rev, "dire", picks)
    assert session.get().enemies == [10, None, 5, None, None]
    assert session.get().allies == [7, 6, None, None, None]


@pytest.mark.parametrize("with_bars", [True, False])
def test_topbar_matches_shipped_portraits_without_local_data(monkeypatch, tmp_path, with_bars):
    arts = sorted(matcher.TEMPLATES.glob("*.jpg"))
    assert len(arts) >= 100
    heroes = [{"id": i + 1, "key": p.stem} for i, p in enumerate(arts)]
    monkeypatch.setattr(matcher.constants, "hero_index", lambda: heroes)
    monkeypatch.setattr(matcher, "LEARNED", tmp_path)
    matcher.reload()
    try:
        img, _, _ = frame(slot=60, pitch=66, gap=208, art=[cv2.imread(str(p)) for p in arts[:10]])
        if not with_bars:
            img[:6] = 45
            assert topbar.locate(img).source == "hud-clock"
        res = topbar.read(img)
        assert [x.hero for x in res["radiant"] + res["dire"]] == list(range(1, 11))
    finally:
        matcher.reload()


def test_scan_endpoint_no_capture_outside_game_and_manual_burst(monkeypatch):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    client = TestClient(api.app)
    monkeypatch.setattr(session.constants, "hero_by_id", lambda: dict.fromkeys(range(1, 11)))
    monkeypatch.setattr(session, "_state", session.Session())
    monkeypatch.setattr(session, "_manual", set())
    monkeypatch.setattr(session, "_history", {})
    monkeypatch.setattr(api.tracker, "last", {"team": "dire"})
    frames = []

    class Burst:
        def __init__(self, **kw):
            frames.append("open")

        def latest(self, *, consume):
            assert consume
            frames.append("frame")
            return object()

        def stop(self):
            frames.append("close")

    monkeypatch.setattr(capture, "Grabber", Burst)
    monkeypatch.setattr(topbar, "read", lambda _: result())
    assert client.post("/vision/scan-ingame").status_code == 200
    assert not frames
    session.patch("gsi", phase="game", side="dire")
    response = client.post("/vision/scan-ingame")
    assert response.json()["enemies"] == 5
    assert session.get().enemies == [1, 2, 3, 4, 5]
    assert frames == ["open", "frame", "frame", "frame", "close"]


def test_auto_scan_on_game_entry_and_no_capture_when_complete(monkeypatch):
    from drafter.vision.runner import Runner

    state = {"phase": "game", "allies": [1, 2, 3, 4, 5], "enemies": [None] * 5, "rev": 0}
    r = Runner(lambda: state, None, None, game_side=lambda: "radiant")
    calls = []
    r.enabled = True
    monkeypatch.setattr(r, "scan_ingame", lambda *, automatic: calls.append(automatic))
    monkeypatch.setattr(r._stop, "wait", lambda seconds: r._stop.set())
    r._loop()
    assert calls == [True]
    r._stop.clear()
    r.new_match("second")
    state["enemies"] = [6, 7, 8, 9, 10]
    r._loop()
    assert calls == [True]


def test_wgc_consumes_each_frame_once(monkeypatch):
    import threading

    grabber = object.__new__(capture.Grabber)
    grabber._lock = threading.Lock()
    grabber._hwnd = 1
    frame = grabber._frame = object()
    monkeypatch.setattr(capture, "_cut", lambda img, hwnd: img)
    assert grabber.latest(consume=True) is frame
    assert grabber.latest(consume=True) is None
