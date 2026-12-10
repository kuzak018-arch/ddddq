"""Tests for auto seed updates, disk hygiene cleanup, WASAPI session selection, and Dota guide order."""

from __future__ import annotations

import json
import os
import time
from pathlib import Path

from fastapi.testclient import TestClient

from drafter import audio_volume, config, dota_guides, maintenance, media_control
from drafter.api import app as api


def test_ensure_seed_updates_newer_model_and_constants_without_downgrading(monkeypatch, tmp_path):
    seed = tmp_path / "seed"
    data = tmp_path / "data"
    (seed / "model").mkdir(parents=True)
    (seed / "constants").mkdir(parents=True)
    (data / "model").mkdir(parents=True)
    (data / "constants").mkdir(parents=True)

    # User has older model + older constants (127 heroes)
    (data / "model" / "models.joblib").write_bytes(b"old-model")
    (data / "model" / "meta.json").write_text(json.dumps({"trained": "2026-12-01 10:00", "patch": "7.41"}), encoding="utf-8")
    (data / "constants" / "heroes.json").write_text(json.dumps({"1": {"name": "AM"}}), encoding="utf-8")
    (data / "constants" / "items.json").write_text(json.dumps({}), encoding="utf-8")
    (data / "constants" / "patches.json").write_text(json.dumps([{"name": "7.41", "ts": 100}]), encoding="utf-8")

    # Installer ships newer pre-trained model + newer constants (2 heroes, patch 7.42a)
    (seed / "model" / "models.joblib").write_bytes(b"new-model-742a")
    (seed / "model" / "meta.json").write_text(json.dumps({"trained": "2026-12-10 22:00", "patch": "7.42a"}), encoding="utf-8")
    (seed / "constants" / "heroes.json").write_text(json.dumps({"1": {"name": "AM"}, "150": {"name": "Bex & Bogg"}}), encoding="utf-8")
    (seed / "constants" / "items.json").write_text(json.dumps({"bottle": {"cost": 675}}), encoding="utf-8")
    (seed / "constants" / "patches.json").write_text(json.dumps([{"name": "7.42a", "ts": 200}]), encoding="utf-8")

    monkeypatch.setattr(config, "SEED", seed)
    monkeypatch.setattr(config, "DATA", data)

    copied = config.ensure_seed()
    assert "model(updated)" in copied
    assert "constants(updated)" in copied
    assert (data / "model" / "models.joblib").read_bytes() == b"new-model-742a"
    assert "150" in json.loads((data / "constants" / "heroes.json").read_text(encoding="utf-8"))

    # If user trains an even newer model, ensure_seed MUST NOT downgrade it
    (data / "model" / "models.joblib").write_bytes(b"user-custom-newer")
    (data / "model" / "meta.json").write_text(json.dumps({"trained": "2026-12-20 12:00", "patch": "7.42a"}), encoding="utf-8")
    copied2 = config.ensure_seed()
    assert "model(updated)" not in copied2
    assert (data / "model" / "models.joblib").read_bytes() == b"user-custom-newer"


def test_maintenance_cleanup_reclaims_installers_and_caps_vision(tmp_path):
    now = time.time()
    updates = tmp_path / "updates"
    updates.mkdir()
    old_exe = updates / "Dota.Drafter_1.6.1_x64-setup.exe"
    old_exe.write_bytes(b"x" * 2048)
    os.utime(old_exe, (now - 3600, now - 3600))
    fresh_exe = updates / "Dota.Drafter_1.6.3_x64-setup.exe"
    fresh_exe.write_bytes(b"y" * 1024)

    old_matches = tmp_path / "matches_before_7.42a"
    old_matches.mkdir()
    (old_matches / "chunk.parquet").write_bytes(b"z" * 4096)

    learned = tmp_path / "vision" / "learned"
    learned.mkdir(parents=True)
    learned_file = learned / "keep.png"
    learned_file.write_bytes(b"important")

    gsi = tmp_path / "gsi"
    gsi.mkdir()
    old_gsi = gsi / "2025-01-01.jsonl"
    old_gsi.write_bytes(b"old" * 500)
    os.utime(old_gsi, (now - 60 * 86400, now - 60 * 86400))
    new_gsi = gsi / "2026-12-10.jsonl"
    new_gsi.write_bytes(b"new" * 500)

    res = maintenance.cleanup(tmp_path, now=now)
    assert not old_exe.exists()
    assert fresh_exe.exists()
    assert not old_matches.exists()
    assert learned_file.exists()
    assert not old_gsi.exists()
    assert new_gsi.exists()
    assert res["updates"] == 2048
    assert res["old_matches"] == 4096
    assert res["gsi"] == 1500


def test_audio_volume_selects_music_browser_and_excludes_dota2():
    sessions = [
        {"pid": 100, "stem": "dota2", "state": 1, "volume": 0.8, "muted": False, "vol_ptr": 1},
        {"pid": 200, "stem": "zen", "state": 1, "volume": 0.65, "muted": False, "vol_ptr": 2},
        {"pid": 201, "stem": "zen", "state": 0, "volume": 0.65, "muted": False, "vol_ptr": 3},
    ]
    picked = audio_volume._select_sessions(sessions, "8df5d1878565e047")
    assert [s["pid"] for s in picked] == [200, 201]

    # Even if only dota2 is playing, never pick dota2
    only_dota = [sessions[0]]
    assert audio_volume._select_sessions(only_dota, "") == []


def test_media_volume_http_endpoint(monkeypatch):
    monkeypatch.delenv("DRAFTER_TOKEN", raising=False)
    calls = []
    monkeypatch.setattr(
        media_control,
        "set_volume",
        lambda vol, muted: calls.append((vol, muted)) or {"ok": True, "volume": vol if vol is not None else 0.5, "muted": bool(muted), "volume_scope": "app", "volume_app": "zen"},
    )
    with TestClient(api.app) as c:
        r = c.post("/media/volume", json={"volume": 0.42, "muted": False})
        assert r.status_code == 200
        assert r.json()["volume"] == 0.42
        assert calls == [(0.42, False)]

        r_bad = c.post("/media/volume", json={"volume": 2.5})
        assert r_bad.status_code == 422


def test_dota_guide_preserves_bottle_before_arcane_boots(monkeypatch, tmp_path):
    guide_text = """
    "guidedata"
    {
        "Title" "Mid Build"
        "Hero" "bex"
        "ItemBuild"
        {
            "Items"
            {
                "СТАРТ МИД"
                {
                    "item" "item_tango"
                    "item" "item_branches"
                }
                "РАННЯЯ ИГРА (0-12 МИН)"
                {
                    "item" "item_bottle"
                    "item" "item_magic_wand"
                    "item" "item_null_talisman"
                    "item" "item_arcane_boots"
                }
                "ОСНОВНЫЕ ПРЕДМЕТЫ"
                {
                    "item" "item_veil_of_discord"
                    "item" "item_witch_blade"
                }
            }
        }
    }
    """
    gf = tmp_path / "bex_test.build"
    gf.write_text(guide_text, encoding="utf-8")

    monkeypatch.setattr(dota_guides.constants, "hero_by_id", lambda: {150: {"key": "bex", "name": "Bex & Bogg"}})
    monkeypatch.setattr(dota_guides, "_resolve_guide_file", lambda key, acc=None: (gf, "cloud", "cloud: guides/bex_test.build"))
    monkeypatch.setattr(
        dota_guides.constants,
        "_load",
        lambda name: {
            "tango": {"dname": "Tango", "cost": 90},
            "branches": {"dname": "Iron Branch", "cost": 50},
            "bottle": {"dname": "Bottle", "cost": 675},
            "magic_wand": {"dname": "Magic Wand", "cost": 450},
            "null_talisman": {"dname": "Null Talisman", "cost": 505},
            "arcane_boots": {"dname": "Arcane Boots", "cost": 1400},
            "veil_of_discord": {"dname": "Veil of Discord", "cost": 1725},
            "witch_blade": {"dname": "Witch Blade", "cost": 2775},
        },
    )

    res = dota_guides.active_guide(150)
    assert res["found"] is True
    assert [x["key"] for x in res["order"]] == [
        "bottle",
        "magic_wand",
        "null_talisman",
        "arcane_boots",
        "veil_of_discord",
        "witch_blade",
    ]
