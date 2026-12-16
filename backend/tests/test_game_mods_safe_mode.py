"""Tests for Game Mods Safe Mode («СЕЙВ-режим»): strips all mods, restores Valve originals, blocks installs."""

from __future__ import annotations

import pytest

from drafter import config, dota_paths, hero_grid
from drafter.game_mods import install, vpk


@pytest.fixture()
def mod_env(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    dota_dir = tmp_path / "dota 2 beta"
    lang_dir = dota_dir / "game" / "dota_russian"
    fonts_dir = dota_dir / "game" / "dota" / "panorama" / "fonts"
    cfg_dir = dota_dir / "game" / "dota" / "cfg"
    for d in (lang_dir, fonts_dir, cfg_dir):
        d.mkdir(parents=True)

    (cfg_dir / "boot.vcfg").write_text('"boot" { "AudioLanguage" "russian" }\n', encoding="utf-8")
    (lang_dir / "pak01_dir.vpk").write_bytes(b"VALVE_VOICES")
    (fonts_dir / "radiance-regular.otf").write_bytes(b"VALVE_ORIG_FONT")

    monkeypatch.setattr(config, "DATA", data_dir)
    monkeypatch.setattr(dota_paths, "dota_path", lambda: dota_dir)
    monkeypatch.setattr(dota_paths, "steam_path", lambda: None)
    monkeypatch.setattr(hero_grid, "dota_running", lambda: False)
    monkeypatch.setattr(install, "_clear_font_cache", lambda: None)
    return {"dota": dota_dir, "lang": lang_dir, "fonts": fonts_dir}


def _tiny_vpk(payload: bytes = b"hello") -> bytes:
    return vpk.build_vpk([("materials/test.vmat_c", payload)])


def test_safe_mode_strips_all_mods_blocks_installs_and_restores(mod_env):
    # Install background, custom font, and a custom VPK pack
    bg_bytes = _tiny_vpk(b"bg-data")
    pack_bytes = _tiny_vpk(b"pack-data")
    install.install_background(None, bg_bytes, {"label": "Test BG"})
    install.install_fonts({"radiance-regular.otf": b"CUSTOM_FONT"}, {"label": "Custom"})
    install.install_pack(None, pack_bytes, "cool_mod.vpk")

    assert (mod_env["lang"] / "pak02_dir.vpk").is_file()
    assert (mod_env["lang"] / "pak03_dir.vpk").is_file()
    assert (mod_env["fonts"] / "radiance-regular.otf").read_bytes() == b"CUSTOM_FONT"

    # Turn ON Safe Mode -> removes all mods, restores Valve's original font, sets dota_clean=True
    on = install.enable_safe_mode(None)
    assert on["safe_mode"] is True
    assert on["removed"] == {"background": True, "fonts": True, "packs": 1, "cursor": False}
    assert on["dota_clean"] is True
    assert not (mod_env["lang"] / "pak02_dir.vpk").exists()
    assert not (mod_env["lang"] / "pak03_dir.vpk").exists()
    assert (mod_env["lang"] / "pak01_dir.vpk").read_bytes() == b"VALVE_VOICES"
    assert (mod_env["fonts"] / "radiance-regular.otf").read_bytes() == b"VALVE_ORIG_FONT"

    st = install.status(None)
    assert st["safe_mode"] is True
    assert st["dota_clean"] is True
    assert st["stashed"] == {"background": True, "fonts": 1, "packs": 1, "cursor": False}

    # While Safe Mode is ON, every install attempt is blocked
    with pytest.raises(install.ModError, match="СЕЙВ-режим"):
        install.install_background(None, bg_bytes, {"label": "Blocked"})
    with pytest.raises(install.ModError, match="СЕЙВ-режим"):
        install.install_fonts({"radiance-regular.otf": b"CUSTOM2"}, {"label": "Blocked"})
    with pytest.raises(install.ModError, match="СЕЙВ-режим"):
        install.install_pack(None, pack_bytes, "blocked.vpk")

    # Turn OFF Safe Mode with restore=True -> all 3 mods come back cleanly
    off = install.disable_safe_mode(None, restore=True)
    assert off["safe_mode"] is False
    assert off["restored"] == {"background": True, "fonts": True, "packs": 1, "cursor": False}
    assert off["errors"] == []
    assert (mod_env["lang"] / "pak02_dir.vpk").is_file()
    assert (mod_env["lang"] / "pak03_dir.vpk").is_file()
    assert (mod_env["fonts"] / "radiance-regular.otf").read_bytes() == b"CUSTOM_FONT"


def test_safe_mode_detects_stray_third_party_vpk(mod_env):
    # Stray third-party VPK in another language folder
    en_dir = mod_env["dota"] / "game" / "dota_english"
    en_dir.mkdir(parents=True)
    (en_dir / "pak05_dir.vpk").write_bytes(b"THIRD_PARTY")

    res = install.enable_safe_mode(None)
    assert res["safe_mode"] is True
    assert res["dota_clean"] is False
    assert any(p["folder"] == "dota_english" and p["name"] == "pak05_dir.vpk" for p in res["other_packs"])


def test_safe_mode_http_endpoint(mod_env):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    client = TestClient(api.app)
    r1 = client.post("/game-mods/safe-mode", json={"enabled": True})
    assert r1.status_code == 200, r1.text
    assert r1.json()["safe_mode"] is True

    r_st = client.get("/game-mods/status")
    assert r_st.status_code == 200
    assert r_st.json()["safe_mode"] is True

    r2 = client.post("/game-mods/safe-mode", json={"enabled": False, "restore": False})
    assert r2.status_code == 200, r2.text
    assert r2.json()["safe_mode"] is False



def test_partial_restore_retries_only_the_missing_pack(mod_env):
    first = install.install_pack(None, _tiny_vpk(b"first"), "first")
    second = install.install_pack(None, _tiny_vpk(b"second"), "second")
    install.enable_safe_mode()
    saved = install.stash_dir() / "packs" / (second["id"] + ".vpk")
    content = saved.read_bytes()
    saved.unlink()
    partial = install.disable_safe_mode(restore=True)
    assert partial["restored"]["packs"] == 1 and partial["errors"]
    assert [p["id"] for p in install.manifest()["stashed"]["packs"]] == [second["id"]]
    saved.write_bytes(content)
    retry = install.disable_safe_mode(restore=True)
    assert retry["restored"]["packs"] == 1 and not retry["errors"]
    assert {p["id"] for p in install.manifest()["packs"]} == {first["id"], second["id"]}
