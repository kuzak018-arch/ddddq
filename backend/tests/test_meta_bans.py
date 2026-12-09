"""Ban share and the place by bans for the hero page; needs no data (a bracket file is written here)."""

import json

from drafter.data import stratz
from drafter.model import meta


def test_ban_place(monkeypatch, tmp_path):
    monkeypatch.setattr(stratz, "DIR", tmp_path)
    assert meta.ban_place(1, "LEGEND_ANCIENT") is None          # not downloaded
    assert meta.ban_place(1, None) is None
    (tmp_path / "LEGEND_ANCIENT").mkdir()
    rows = [{"heroId": 1, "matchCount": 50}, {"heroId": 2, "matchCount": 30}, {"heroId": 3, "matchCount": 20}]
    (tmp_path / "LEGEND_ANCIENT" / "bans.json").write_text(json.dumps(rows), encoding="utf-8")
    assert meta.ban_place(1, "LEGEND_ANCIENT") == {"share": 0.5, "place": 1, "of": 3}
    assert meta.ban_place(3, "LEGEND_ANCIENT") == {"share": 0.2, "place": 3, "of": 3}
    assert meta.ban_place(99, "LEGEND_ANCIENT") == {"share": 0.0, "place": None, "of": 3}  # never banned


def test_tierlist_for_immortal_and_empty_tiers(monkeypatch):
    import datetime as dt

    import numpy as np
    import polars as pl

    from drafter.model import aggregates
    day = dt.date(2026, 10, 1)
    daily = pl.DataFrame({"day": [day, day], "tier": [7, 7], "hero": [1, 2], "games": [100, 50], "wins": [60, 20]},
                         schema={"day": pl.Date, "tier": pl.Int16, "hero": pl.Int16, "games": pl.Int64, "wins": pl.Int64})
    monkeypatch.setattr(aggregates, "load", lambda: daily)
    monkeypatch.setattr(meta.constants, "hero_by_id", lambda: {1: {}, 2: {}})
    pos_mat = np.full((3, 5), 0.2)
    out = meta.tierlist([8], None, pos_mat, None)   # no tier-8 rows: Immortal reads the Divine tier
    assert out["tiers"] == [8] and {r["hero"] for r in out["heroes"]} == {1, 2}
    assert meta.tierlist([1], None, pos_mat, None)["heroes"] == []   # no data at all: empty, not an error



def test_contextual_ranking_and_calibrated_probability():
    import numpy as np
    from drafter.model import composition
    from drafter.model.predictor import Predictor

    p = Predictor.__new__(Predictor)
    p.n_ids = 8
    p.cal_a, p.cal_b, p.intercept = 1.0, 0.0, 0.0
    p.heroes = {i: {"name": f"Hero {i}"} for i in range(1, 8)}
    p.tags = {i: set() for i in p.heroes}
    p.tags[1] = p.tags[4] = composition.tags({"roles": ["Carry"]}, None, 0.8)
    p.tags[5] = composition.tags({"roles": ["Disabler"]}, None, 0.05)
    p.lw = p.hero_group_w = np.zeros((3, 8))
    p.hero_w = np.zeros(8)
    p.S, p.C = np.zeros((8, 8)), np.zeros((8, 8))
    p.pick_rate = np.full((3, 8), 0.03)
    p.pos_mat = np.ones((8, 5))
    p.pair_games = (np.full((8, 8), 800), np.full((8, 8), 800))

    picks = p.suggest([1, 2], [], [], 4, 1)["main"]
    assert picks[0]["hero"] == 5 and "контроль" in picks[0]["composition"]
    assert picks[-1]["hero"] == 4 and "фарм" in picks[-1]["composition"]
    assert all(r["p_win"] == 0.5 and r["delta"] == 0 for r in picks)
    assert not any(r["composition"] for r in p.suggest([1], [], [], 4, 1)["main"])
    assert composition.adjustment({"control"}, [{"control"}, set()], 4) == (0, "")

    p.hero_w[7], p.pick_rate[:, 7] = 0.09, 0.2
    p.C[4, 1], p.S[5, 3] = 0.22, 0.20
    assert p.bans([], [], [], 4, 1)[0]["hero"] == 7
    rows = p.bans([1], [3], [6], 4, 1)
    assert [r["hero"] for r in rows[:2]] == [4, 5]
    assert "Hero 1" in rows[0]["reason"] and "Hero 3" in rows[1]["reason"]
    assert not {1, 3, 6}.intersection(r["hero"] for r in rows)
    p.pair_games[1][4, 1] = 5
    assert p.bans([1], [], [], 4, 1)[0]["hero"] == 7



def test_valve_tags_distinguish_minor_control_and_base_abilities():
    from drafter.model.composition import tags

    hero = {"roles": ["Carry", "Disabler"]}
    valve = {"role_levels": [3, 0, 0, 1], "abilities": []}
    assert tags(hero, valve, 0.8) == {"damage", "farm"}
    heal = {"target_team": 1, "special_values": [{"name": "heal_amount"}]}
    valve["abilities"] = [{**heal, "ability_is_granted_by_shard": True}]
    assert "save" not in tags(hero, valve, 0.8)
    valve["abilities"] = [heal, {"target_team": 2, "behavior": 8, "special_values": [{"name": "stun_duration"}]}]
    assert tags(hero, valve, 0.2) == {"damage", "control", "save"}
