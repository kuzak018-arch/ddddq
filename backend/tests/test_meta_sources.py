"""Tests for multi-source Meta tierlist (Stratz, Immortal, OpenDota, Pro) and hover enrichment."""

import numpy as np
import pytest

from drafter.data import constants, meta_sources
from drafter.model import meta

pytestmark = pytest.mark.skipif(not (constants.DIR / "hero_index.json").exists(), reason="нужны константы")


def _fake_pos_mat():
    m = np.full((200, 5), 0.2, dtype=float)
    m[1] = [0.95, 0.02, 0.01, 0.01, 0.01]
    m[13] = [0.05, 0.90, 0.03, 0.01, 0.01]
    m[26] = [0.01, 0.04, 0.05, 0.30, 0.60]
    return m


def test_stratz_and_immortal_per_position_tierlist(monkeypatch):
    fake_stratz = {
        "bracket": "IMMORTAL",
        "fetched": 1795000000,
        "by_pos": {
            "1": {"1": [5000, 2700], "13": [100, 45], "18": [4000, 2200]},
            "2": {"13": [6000, 3300], "1": [50, 20]},
            "3": {"2": [3000, 1600]},
            "4": {"26": [1200, 610]},
            "5": {"26": [4000, 2150]},
        },
        "bans": {"1": 800, "13": 1200, "18": 500, "26": 300},
    }
    fake_od = {
        "fetched": 1795000000,
        "heroes": {
            "1": {"pro_pick": 40, "pro_win": 22, "pro_ban": 60, "pub_pick": 1000, "pub_win": 520,
                  "pub_pick_trend": [100, 110, 120, 130], "pub_win_trend": [50, 56, 62, 70], "brackets": {}},
            "13": {"pro_pick": 80, "pro_win": 45, "pro_ban": 90, "pub_pick": 900, "pub_win": 470,
                   "pub_pick_trend": [100, 100, 100, 100], "pub_win_trend": [48, 50, 52, 55], "brackets": {}},
            "18": {"pro_pick": 25, "pro_win": 12, "pro_ban": 10, "pub_pick": 800, "pub_win": 400,
                   "pub_pick_trend": [], "pub_win_trend": [], "brackets": {}},
            "26": {"pro_pick": 50, "pro_win": 26, "pro_ban": 30, "pub_pick": 700, "pub_win": 360,
                   "pub_pick_trend": [], "pub_win_trend": [], "brackets": {}},
        },
    }
    monkeypatch.setattr(meta_sources, "stratz_meta", lambda br, force=False: fake_stratz)
    monkeypatch.setattr(meta_sources, "opendota_hero_stats", lambda force=False: fake_od)

    res = meta.tierlist_for_source("immortal", [8], pos=1, pos_mat=_fake_pos_mat(), bracket="DIVINE_IMMORTAL")
    assert res["source"] == "immortal"
    ids = {r["hero"] for r in res["heroes"]}
    assert {1, 18} <= ids
    assert 13 not in ids  # Puck pos1 share is 100/6100 < 8%
    am = next(r for r in res["heroes"] if r["hero"] == 1)
    assert am["games"] == 5000 and abs(am["wr"] - 0.54) < 1e-6
    assert am["pro"]["picks"] == 40 and am["pro"]["bans"] == 60
    assert len(am["positions"]) == 5 and am["positions"][0]["games"] == 5000
    assert am["trend_delta"] is not None and am["trend_delta"] > 0

    pro = meta.tierlist_for_source("pro", [8], pos=None, pos_mat=_fake_pos_mat(), bracket=None)
    assert pro["source"] == "pro" and len(pro["heroes"]) == 4
    puck = next(r for r in pro["heroes"] if r["hero"] == 13)
    assert puck["contest_rate"] > 0 and puck["games"] == 80
