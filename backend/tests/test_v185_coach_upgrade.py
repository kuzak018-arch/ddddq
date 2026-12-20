"""Tests for v1.8.5 personal coaching upgrades:
1. Live GSI anti-mistake guard alerts (ingame.coach_guards)
2. Defense Matrix (BKB-pierce / Linken's / MK tree-breakers) + 1v1 Mid Matchup plan (defense.py)
3. Post-match AI replay breakdown (ruin_detail.player_replay_digest & ai_coach.coach_match)
5. Offline mobile HTML Mid & Monkey King trainer (trainer_export.py)
"""

from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from drafter import ai_coach, defense, ingame, ruin_detail, trainer_export
from drafter.api.app import app
from drafter.data import constants

HAS_CONSTANTS = (constants.DIR / "heroes.json").exists() and (constants.DIR / "items.json").exists()
HAS_VALVE_HEROES = (constants.DIR / "valve_heroes").exists() and any((constants.DIR / "valve_heroes").glob("*.json"))


def test_gsi_live_extracts_kda_and_coach_guards():
    ingame.reset_guards()
    items = {
        "boots": {"cost": 500, "dname": "Boots of Speed"},
        "berserkers_sabatons": {"cost": 1600, "dname": "Berserker's Sabatons"},
        "hand_of_midas": {"cost": 2200, "dname": "Hand of Midas"},
        "ward_observer": {"cost": 0, "dname": "Observer Ward"},
    }
    payload = {
        "map": {"clock_time": 300, "daytime": True, "paused": False, "matchid": "999001"},
        "player": {"gold": 450, "gpm": 350, "xpm": 400, "last_hits": 20, "kills": 0, "deaths": 2, "assists": 1},
        "hero": {"id": 22, "level": 5, "alive": True},
        "items": {"slot0": {"name": "item_bottle"}},
    }
    live = ingame.live_from_payload(payload)
    assert live["deaths"] == 2
    assert live["kills"] == 0
    assert live["assists"] == 1

    guards = ingame.coach_guards(live, items, pos=2)
    ids = {g["id"] for g in guards}
    assert "no-boots" in ids
    assert "early-deaths-2" in ids

    # Buying boots clears no-boots; 7.42a boots (berserkers_sabatons) also counts
    live_boots = {**live, "items": ["bottle", "berserkers_sabatons"], "deaths": 4, "clock": 750, "last_hits": 72}
    guards2 = ingame.coach_guards(live_boots, items, pos=2)
    ids2 = {g["id"] for g in guards2}
    assert "no-boots" not in ids2
    assert "death-cap-4" in ids2
    assert "free-obs" in ids2

    # Seeing an observer ward clears free-obs
    live_obs = {**live_boots, "items": ["bottle", "berserkers_sabatons", "ward_observer"], "clock": 760}
    guards3 = ingame.coach_guards(live_obs, items, pos=2)
    assert "free-obs" not in {g["id"] for g in guards3}


def test_gsi_lh_stall_guard():
    ingame.reset_guards()
    items = {"boots": {"cost": 500, "dname": "Boots of Speed"}}
    base = {
        "match_id": "999002", "hero_id": 114, "paused": False, "alive": True,
        "has_items": True, "items": ["boots"], "deaths": 0,
    }
    ingame.coach_guards({**base, "clock": 300, "last_hits": 28}, items, pos=2)
    guards = ingame.coach_guards({**base, "clock": 430, "last_hits": 29}, items, pos=2)
    assert any(g["id"].startswith("lh-stall-") for g in guards)


@pytest.mark.skipif(not (HAS_CONSTANTS and HAS_VALVE_HEROES), reason="requires local Valve hero constants")
def test_defense_matrix_linken_bkb_and_mid_plan():
    # Exact enemy team from BS replay: LC (104), Clinkz (56), Void Spirit (126), Chen (66), Ringmaster (131)
    res = defense.analyze(hero_id=4, enemies=[104, 56, 126, 66, 131], pos=1)
    bkb_abilities = {x["ability"] for x in res["bkb_pierce"]}
    assert "legion_commander_duel" in bkb_abilities
    assert res["linken_verdict"]["grade"] == "great"
    assert res["recommended_save"] and res["recommended_save"]["key"] == "sphere"

    # Monkey King vs Viper mid + Timbersaw (98) + Batrider (65)
    mk_res = defense.analyze(hero_id=114, enemies=[47, 98, 65, 104, 66], pos=2, lane_opp=47)
    assert mk_res["is_monkey_king"] is True
    tree_heroes = {t["hero"] for t in mk_res["tree_breakers"]}
    assert 98 in tree_heroes and 65 in tree_heroes
    assert mk_res["mid_plan"] is not None
    assert mk_res["mid_plan"]["matchup"] == "hard"

    # Monkey King vs melee mid (Ember Spirit 106)
    mk_melee = defense.mid_matchup_plan(114, 106)
    assert mk_melee is not None and mk_melee["matchup"] == "favored"

    # Zeus vs Viper mid
    zeus_viper = defense.mid_matchup_plan(22, 47)
    assert zeus_viper is not None and zeus_viper["matchup"] == "hard"
    assert "Arc Lightning" in zeus_viper["skills"]


@pytest.mark.skipif(not HAS_CONSTANTS, reason="requires local hero/item constants")
def test_post_match_digest_and_local_match_coach():
    od = {
        "version": 21,
        "duration": 1980,
        "radiant_win": True,
        "players": [
            {
                "hero_id": 22, "player_slot": 128, "kills": 3, "deaths": 8, "assists": 4,
                "gold_per_min": 410, "xp_per_min": 520, "last_hits": 120, "denies": 0,
                "net_worth": 11000, "hero_damage": 18000, "tower_damage": 0,
                "obs_placed": 0, "sen_placed": 0,
                "lh_t": [0, 3, 6, 9, 13, 18, 19, 23, 28, 28, 28, 34, 38],
                "gold_t": [0, 300, 500, 700, 950, 1250, 1400, 1600, 1950, 2400, 2500, 2900, 3200],
                "xp_t": [0, 300, 700, 1100, 1450, 1950, 2250, 2700, 3050, 3800, 3940, 4400, 4780],
                "purchase_log": [
                    {"time": 90, "key": "bottle"},
                    {"time": 680, "key": "hand_of_midas"},
                    {"time": 770, "key": "boots"},
                    {"time": 1200, "key": "black_king_bar"},
                ],
                "ability_upgrades_arr": [5111, 5110, 5111, 5112, 5111, 5113],
                "item_uses": {"black_king_bar": 1},
                "gold_reasons": {"1": -1550},
                "kills_log": [],
            },
            {
                "hero_id": 47, "player_slot": 0, "kills": 12, "deaths": 2, "assists": 4,
                "gold_per_min": 620, "xp_per_min": 900, "last_hits": 200, "denies": 11,
                "net_worth": 18000, "hero_damage": 24000, "tower_damage": 4000,
                "lh_t": [0, 2, 5, 11, 16, 22, 29, 31, 38, 41, 48, 56, 61],
                "gold_t": [0, 240, 450, 780, 1150, 1780, 2460, 2620, 3060, 3590, 4018, 4580, 5440],
                "xp_t": [0, 340, 750, 1350, 1940, 2820, 3870, 4270, 4950, 5440, 6050, 6580, 8010],
                "purchase_log": [{"time": 150, "key": "boots"}, {"time": 720, "key": "maelstrom"}],
                "kills_log": [
                    {"time": 273, "key": "npc_dota_hero_zuus"},
                    {"time": 335, "key": "npc_dota_hero_zuus"},
                    {"time": 1350, "key": "npc_dota_hero_zuus"},
                ],
            },
        ],
        "teamfights": [
            {
                "start": 1340, "end": 1370,
                "players": [
                    {"deaths": 1, "item_uses": {}, "damage": 300},
                    {"deaths": 0, "item_uses": {}, "damage": 900},
                ],
            }
        ],
    }
    players = [
        {"hero": 22, "radiant": False, "win": False, "pos": 2, "lane": "mid", "k": 3, "d": 8, "a": 4, "gpm": 410, "xpm": 520, "lh": 120, "dn": 0, "nw": 11000, "hd": 18000, "td": 0, "deaths_t": [273, 335, 1350]},
        {"hero": 47, "radiant": True, "win": True, "pos": 2, "lane": "mid", "k": 12, "d": 2, "a": 4, "gpm": 620, "xpm": 900, "lh": 200, "dn": 11, "nw": 18000, "hd": 24000, "td": 4000, "deaths_t": []},
    ]
    digest = ruin_detail.player_replay_digest(od, players, 22)
    assert digest is not None
    assert digest["boots_min"] == 12.8
    assert digest["gold_lost_deaths"] == 1550
    assert len(digest["bkb_unused_deaths"]) == 1
    assert any("8–10" in s for s in digest["lh_stalls"])

    coach_res = ai_coach._local_match_coach(digest)
    assert coach_res["provider"] == "local"
    assert len(coach_res["mistakes"]) >= 3
    assert any("сапог" in m["what_happened"].lower() for m in coach_res["mistakes"])
    assert any("bkb" in m["what_happened"].lower() for m in coach_res["mistakes"])


@pytest.mark.skipif(not HAS_CONSTANTS, reason="requires local hero constants")
def test_mobile_trainer_export_and_endpoints(tmp_path: Path, monkeypatch):
    monkeypatch.setenv("DRAFTER_NO_NET", "1")
    html, meta = trainer_export.render_html()
    assert "<!doctype html>" in html.lower()
    assert "Monkey King" in html
    assert meta["scenarios"] >= 10
    assert meta["heroes"] >= 100

    out_path = tmp_path / "mid_trainer.html"
    info = trainer_export.export_file(out_path)
    assert out_path.exists()
    assert info["size_kb"] > 10

    client = TestClient(app)
    r_def = client.post("/game/defense", json={"hero": 114, "pos": 2, "enemies": [47, 104], "lane_opp": 47})
    assert r_def.status_code == 200
    assert r_def.json()["is_monkey_king"] is True

    r_tr = client.get("/trainer/mobile")
    assert r_tr.status_code == 200
    assert "Monkey King" in r_tr.text
