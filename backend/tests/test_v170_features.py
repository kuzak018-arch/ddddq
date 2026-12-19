"""Tests for v1.7.0 features: AI Coach (local + item validation), Personal MMR Leaks Audit,
Live Power Spikes, and 1-Click VPK Mod Profiles."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from drafter import ai_coach, ingame, me_audit
from drafter.api import app as api
from drafter.data import constants
from drafter.game_mods import install as gm_install, profiles as gm_profiles, vpk

_SYNTH_HEROES = [
    {"id": 1, "key": "antimage", "name": "Anti-Mage", "roles": ["Carry", "Escape"]},
    {"id": 2, "key": "axe", "name": "Axe", "roles": ["Initiator", "Durable"]},
    {"id": 14, "key": "pudge", "name": "Pudge", "roles": ["Disabler", "Initiator"]},
    {"id": 17, "key": "storm_spirit", "name": "Storm Spirit", "roles": ["Carry", "Nuker", "Escape"]},
    {"id": 26, "key": "lion", "name": "Lion", "roles": ["Support", "Disabler", "Nuker"]},
    {"id": 44, "key": "phantom_assassin", "name": "Phantom Assassin", "roles": ["Carry", "Escape"]},
    {"id": 150, "key": "bex_and_bogg", "name": "Bex & Bogg", "roles": ["Support", "Nuker"]},
]
_SYNTH_ITEMS = {
    "power_treads": {"dname": "Power Treads", "cost": 1400},
    "black_king_bar": {"dname": "Black King Bar", "cost": 4050},
    "monkey_king_bar": {"dname": "Monkey King Bar", "cost": 4700},
    "orchid": {"dname": "Orchid Malevolence", "cost": 3275},
    "manta": {"dname": "Manta Style", "cost": 4650},
    "lotus_orb": {"dname": "Lotus Orb", "cost": 3850},
}


@pytest.fixture(autouse=True)
def _fallback_constants_without_data(monkeypatch):
    """Allow v1.7.0 tests to run on clean CI runners without local data/constants/*.json."""
    if (constants.DIR / "hero_index.json").exists() and (constants.DIR / "items.json").exists():
        return
    orig_load = constants._load

    def fake_load(name: str):
        if name == "hero_index":
            return _SYNTH_HEROES
        if name == "heroes":
            return {str(h["id"]): h for h in _SYNTH_HEROES}
        if name == "items":
            return _SYNTH_ITEMS
        if name == "ru_items":
            return {}
        return orig_load(name)

    monkeypatch.setattr(constants, "_load", fake_load)
    monkeypatch.setattr(constants, "hero_index", lambda: _SYNTH_HEROES)
    monkeypatch.setattr(constants, "hero_by_id", lambda: {h["id"]: h for h in _SYNTH_HEROES})


def test_ai_coach_local_and_item_validation(monkeypatch):
    monkeypatch.setenv("DRAFTER_NO_NET", "1")
    res = ai_coach.coach(hero_id=1, pos=1, allies=[1, 2], enemies=[44, 17, 26], owned=["power_treads"], clock=720, mode="game")
    assert res["provider"] == "local"
    assert res["summary"]
    assert len(res["plan"]) >= 1

    # Retired items (eternal_shroud, javelin) must be stripped by _validate_items
    validated = ai_coach._validate_items([
        {"key": "eternal_shroud", "name": "Eternal Shroud", "reason": "removed"},
        {"key": "javelin", "name": "Javelin", "reason": "removed"},
        {"key": "black_king_bar", "name": "Black King Bar", "timing": "~20 мин", "reason": "против стана"},
    ])
    assert [x["key"] for x in validated] == ["black_king_bar"]


def test_gemini_fallback_and_friendly_errors(monkeypatch):
    # Never reference retired gemini-2.0-flash or gemini-2.5-flash in provider config
    gem = ai_coach.PROVIDERS["gemini"]
    assert "gemini-2.0-flash" not in str(gem)
    assert "gemini-2.5-flash" not in str(gem)

    # Friendly messages for region block, quota, invalid key, timeout
    assert "VPN" in ai_coach._friendly_api_error(400, '{"error":{"message":"User location is not supported for the API use."}}')
    assert "429" in ai_coach._friendly_api_error(429, '{"error":{"message":"Quota exceeded"}}')
    assert "Ключ" in ai_coach._friendly_api_error(403, '{"error":{"message":"API_KEY_INVALID"}}')
    assert "таймаут" in ai_coach._friendly_api_error(408, "Request timed out").lower()

    # Auto-fallback from 404/timeout model to next live Flash model
    seen: list[str] = []

    def fake_once(_http, _key, model, _sys, _usr):
        seen.append(model)
        if model == "gemini-3.1-flash-lite":
            return 408, "", "Request timed out"
        return 200, '{"summary":"ok","plan":["p"],"items":[]}', ""

    monkeypatch.setattr(ai_coach, "_DISCOVERED_GEMINI_MODEL", None)
    monkeypatch.setattr(ai_coach, "_call_gemini_once", fake_once)
    text, used = ai_coach._call_gemini("test-key", "gemini-3.1-flash-lite", "sys", "usr")
    assert used == "gemini-3.1-flash-lite-preview"
    assert '"ok"' in text
    assert seen == ["gemini-3.1-flash-lite", "gemini-3.1-flash-lite-preview"]


def test_me_audit_detects_climbers_leakers_and_high_deaths(monkeypatch):
    matches = []
    # 10 wins on hero 150 (low deaths, fast games)
    for i in range(10):
        matches.append({
            "hero_id": 150,
            "player_slot": 0,
            "radiant_win": True,
            "duration": 1800,
            "kills": 12,
            "deaths": 3,
            "assists": 10,
            "start_time": 1796000000 - i * 3600,
            "party_size": 1,
        })
    # 8 losses on hero 14 (high deaths, late games)
    for i in range(8):
        matches.append({
            "hero_id": 14,
            "player_slot": 0,
            "radiant_win": False,
            "duration": 3100,
            "kills": 3,
            "deaths": 11,
            "assists": 7,
            "start_time": 1795900000 - i * 3600,
            "party_size": 1,
        })
    monkeypatch.setattr(me_audit.me, "load", lambda: {"matches": matches})
    res = me_audit.audit(limit=50)
    assert res["available"] is True
    assert res["games"] == 18 and res["wins"] == 10
    assert res["climbers"][0]["hero"] == 150
    assert res["leakers"][0]["hero"] == 14
    assert any(l["kind"] == "hero" for l in res["leaks"])
    assert any(l["kind"] == "deaths" for l in res["leaks"])


def test_ingame_power_spikes_detects_early_blink_and_enemy_bkb_window():
    items = {"blink": {"dname": "Blink Dagger", "cost": 2250}}
    spikes = ingame.power_spikes({"clock": 12 * 60, "level": 12, "items": ["blink"]}, items)
    ids = {s["id"] for s in spikes}
    assert "item-blink" in ids
    assert "lvl-12" in ids

    enemy_bkb = ingame.power_spikes({"clock": 20 * 60, "level": 14, "items": []}, items)
    assert any(s["id"] == "enemy-bkb" for s in enemy_bkb)


def test_mod_profiles_save_apply_and_delete(monkeypatch, tmp_path):
    dota = tmp_path / "dota 2 beta"
    (dota / "game" / "dota" / "cfg").mkdir(parents=True)
    (dota / "game" / "dota" / "cfg" / "boot.vcfg").write_text('"AudioLanguage" "russian"\n', encoding="utf-8")
    (dota / "game" / "dota_russian").mkdir(parents=True)

    monkeypatch.setattr(gm_install, "root", lambda: tmp_path / "mods_data")
    monkeypatch.setattr(gm_install.dota_paths, "dota_path", lambda: dota)
    monkeypatch.setattr(gm_install.hero_grid, "dota_running", lambda: False)

    # Install a terrain VPK + a regular VPK
    terrain_blob = vpk.build_vpk([("maps/dota.vmap_c", b"winter-map-bytes")])
    skin_blob = vpk.build_vpk([("particles/custom_fx.vpcf_c", b"fx-bytes")])
    gm_install.install_pack(None, terrain_blob, "Winter.vpk", source_hint="maps/dota.vpk")
    gm_install.install_pack(None, skin_blob, "FX.vpk")

    saved = gm_profiles.save_profile("Зима + Эффекты")
    assert saved["pack_count"] == 2
    assert len(gm_profiles.list_profiles()) == 1

    # Remove all mods, then re-apply profile in 1 click
    gm_install.remove_all()
    assert not (dota / "game" / "dota_russian" / "maps" / "dota.vpk").exists()

    applied = gm_profiles.apply_profile(saved["id"], None)
    assert applied["applied"]["packs"] == 2
    assert (dota / "game" / "dota_russian" / "maps" / "dota.vpk").is_file()

    assert gm_profiles.delete_profile(saved["id"]) is True
    assert gm_profiles.list_profiles() == []


def test_v170_http_endpoints(monkeypatch):
    monkeypatch.delenv("DRAFTER_TOKEN", raising=False)
    monkeypatch.setenv("DRAFTER_NO_NET", "1")
    with TestClient(api.app) as c:
        r1 = c.get("/ai/status")
        assert r1.status_code == 200 and "active" in r1.json()
        r2 = c.post("/ai/coach", json={"hero": 1, "pos": 1, "allies": [1], "enemies": [44], "mode": "game"})
        assert r2.status_code == 200 and "plan" in r2.json()
        r3 = c.get("/mods/profiles")
        assert r3.status_code == 200 and "profiles" in r3.json()
