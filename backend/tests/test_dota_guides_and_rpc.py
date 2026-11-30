"""Tests for Dota 2 active guide sync (dota_guides.py) and Discord RPC endpoints."""

from __future__ import annotations

import struct

from drafter import config, dota_guides, dota_paths
from drafter.data import constants


def _make_vbkv(builds: dict[str, str]) -> bytes:
    """Encode a minimal valid Valve VBKV HeroBuildConfig matching real herobuilds.cfg."""
    out = bytearray(b"VBKV\x00\x00\x00\x00")
    out += b"\x00HeroBuildConfig\x00"
    out += b"\x02version\x00" + struct.pack("<i", 1)
    out += b"\x00HeroBuilds\x00"
    for k, v in builds.items():
        out += b"\x01" + k.encode("utf-8") + b"\x00" + v.encode("utf-8") + b"\x00"
    out += b"\x0b\x0b\x0b"
    return bytes(out)


SAMPLE_GUIDE = '''"guidedata"
{
\t"Hero"\t\t"alchemist"
\t"Title"\t\t"Мой гайд через Радик"
\t"GameplayVersion"\t\t"7.41f"
\t"ItemBuild"
\t{
\t\t"Items"
\t\t{
\t\t\t"#DOTA_Item_Build_Starting_Items"
\t\t\t{
\t\t\t\t"item"\t\t"item_tango"
\t\t\t\t"item"\t\t"item_branches"
\t\t\t}
\t\t\t"#DOTA_Item_Build_Core_Items"
\t\t\t{
\t\t\t\t"item"\t\t"item_phase_boots"
\t\t\t\t"item"\t\t"item_radiance"
\t\t\t\t"item"\t\t"item_blink"
\t\t\t\t"item"\t\t"item_black_king_bar"
\t\t\t}
\t\t\t"#DOTA_Item_Build_Luxury"
\t\t\t{
\t\t\t\t"item"\t\t"item_assault"
\t\t\t}
\t\t}
\t}
\t"AbilityBuild"
\t{
\t\t"AbilityOrder"
\t\t{
\t\t\t"1"\t\t"alchemist_acid_spray"
\t\t\t"2"\t\t"alchemist_corrosive_weaponry"
\t\t\t"6"\t\t"alchemist_chemical_rage"
\t\t\t"10"\t\t"special_bonus_unique_alchemist"
\t\t}
\t}
}
'''


def test_parse_vbkv_and_active_guide_sync(tmp_path, monkeypatch):
    steam = tmp_path / "steam"
    acc_remote = steam / "userdata" / "1001" / "570" / "remote"
    (acc_remote / "cfg").mkdir(parents=True)
    (acc_remote / "guides").mkdir(parents=True)

    (acc_remote / "cfg" / "herobuilds.cfg").write_bytes(
        _make_vbkv({"alchemist": "cloud: guides/alchemist_999.build"})
    )
    (acc_remote / "guides" / "alchemist_999.build").write_text(SAMPLE_GUIDE, encoding="utf-8")

    monkeypatch.setattr(dota_paths, "steam_path", lambda: steam)
    monkeypatch.setattr(dota_paths, "dota_path", lambda: None)
    monkeypatch.setattr(dota_paths, "active_steam_user", lambda: 1001)
    monkeypatch.setattr(constants, "hero_by_id", lambda: {73: {"id": 73, "key": "alchemist", "name": "Alchemist"}})
    monkeypatch.setattr(
        constants,
        "_load",
        lambda name: {
            "tango": {"dname": "Tango", "cost": 90},
            "branches": {"dname": "Iron Branch", "cost": 50},
            "phase_boots": {"dname": "Phase Boots", "cost": 1500},
            "radiance": {"dname": "Radiance", "cost": 4700},
            "blink": {"dname": "Blink Dagger", "cost": 2250},
            "black_king_bar": {"dname": "Black King Bar", "cost": 4050},
            "assault": {"dname": "Assault Cuirass", "cost": 5125},
        } if name == "items" else {},
    )

    g = dota_guides.active_guide(73, 1001)
    assert g["found"] is True
    assert g["source"] == "cloud"
    assert g["title"] == "Мой гайд через Радик"
    assert g["boots"]["key"] == "phase_boots"
    assert [x["key"] for x in g["core"]] == ["radiance", "blink", "black_king_bar"]
    assert [x["key"] for x in g["situational"]] == ["assault"]
    assert [(s["level"], s["key"]) for s in g["skills"]] == [
        (1, "alchemist_acid_spray"),
        (2, "alchemist_corrosive_weaponry"),
        (6, "alchemist_chemical_rage"),
        (10, "talent"),
    ]


def test_dota_guide_and_discord_rpc_http_endpoints(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    monkeypatch.setattr(config, "DATA", tmp_path / "data")
    monkeypatch.setattr(dota_paths, "steam_path", lambda: None)
    monkeypatch.setattr(dota_paths, "dota_path", lambda: None)

    client = TestClient(api.app)
    r_guide = client.get("/dota-guide/73")
    assert r_guide.status_code == 200
    assert "found" in r_guide.json()

    r_rpc = client.get("/discord-rpc/status")
    assert r_rpc.status_code == 200
    assert r_rpc.json()["enabled"] is False

    r_off = client.put("/discord-rpc", json={"enabled": False})
    assert r_off.status_code == 200
    assert r_off.json()["enabled"] is False
