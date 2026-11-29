"""Tests for per-account Dota 2 config manager & auto-switcher (dota_configs.py)."""

from __future__ import annotations

from pathlib import Path

import pytest

from drafter import config, dota_configs, dota_paths, hero_grid


@pytest.fixture()
def env(tmp_path, monkeypatch):
    data_dir = tmp_path / "data"
    steam_dir = tmp_path / "steam"
    dota_dir = tmp_path / "dota 2 beta"

    # Two accounts: 1001 (main) and 2002 (alt)
    acc1_remote = steam_dir / "userdata" / "1001" / "570" / "remote" / "cfg"
    acc1_local = steam_dir / "userdata" / "1001" / "570" / "local" / "cfg"
    acc2_remote = steam_dir / "userdata" / "2002" / "570" / "remote" / "cfg"
    acc2_local = steam_dir / "userdata" / "2002" / "570" / "local" / "cfg"
    dota_cfg = dota_dir / "game" / "dota" / "cfg"
    for d in (acc1_remote, acc1_local, acc2_remote, acc2_local, dota_cfg):
        d.mkdir(parents=True)

    (acc1_remote / "dotakeys_personal.lst").write_text('"KeyBindings" { "main" "Q" }', encoding="utf-8")
    (acc1_local / "user_convars_0_slot0.vcfg").write_text('"convars" { "dota_camera_speed" "5000" }', encoding="utf-8")
    (acc1_local / "video.txt").write_text('"video.cfg" { "fps" "240" }', encoding="utf-8")
    (dota_cfg / "autoexec.cfg").write_text("dota_minimap_hero_size 800\n", encoding="utf-8")

    (acc2_remote / "dotakeys_personal.lst").write_text('"KeyBindings" { "alt" "Z" }', encoding="utf-8")
    (acc2_local / "user_convars_0_slot0.vcfg").write_text('"convars" { "dota_camera_speed" "3000" }', encoding="utf-8")

    monkeypatch.setattr(config, "DATA", data_dir)
    monkeypatch.setattr(dota_paths, "steam_path", lambda: steam_dir)
    monkeypatch.setattr(dota_paths, "dota_path", lambda: dota_dir)
    active = {"id": 1001}
    monkeypatch.setattr(dota_paths, "active_steam_user", lambda: active["id"])
    monkeypatch.setattr(
        dota_paths,
        "steam_accounts",
        lambda: [
            {"account_id": 1001, "name": "MainAcc", "recent": True, "ts": 200, "dota": True},
            {"account_id": 2002, "name": "AltAcc", "recent": False, "ts": 100, "dota": True},
        ],
    )
    running = {"on": False}
    monkeypatch.setattr(hero_grid, "dota_running", lambda: running["on"])
    return {
        "steam": steam_dir,
        "dota": dota_dir,
        "acc1_remote": acc1_remote,
        "acc1_local": acc1_local,
        "acc2_remote": acc2_remote,
        "acc2_local": acc2_local,
        "dota_cfg": dota_cfg,
        "active": active,
        "running": running,
    }


def test_capture_apply_and_restore_backup(env):
    prof = dota_configs.capture_from_account(1001, "Основной конфиг", note="быстрый каст")
    assert prof["name"] == "Основной конфиг"
    assert set(prof["categories"]) >= {"keys", "game", "video", "autoexec"}

    # Apply main profile onto alt account 2002
    res = dota_configs.apply_profile(prof["id"], 2002)
    assert res["backup_id"] is not None
    assert "dotakeys_personal.lst" in res["written"]
    assert "main" in (env["acc2_remote"] / "dotakeys_personal.lst").read_text(encoding="utf-8")
    assert "5000" in (env["acc2_local"] / "user_convars_0_slot0.vcfg").read_text(encoding="utf-8")

    # Restore backup puts alt's old files right back
    rest = dota_configs.restore_backup(2002, res["backup_id"])
    assert "dotakeys_personal.lst" in rest["restored"]
    assert "alt" in (env["acc2_remote"] / "dotakeys_personal.lst").read_text(encoding="utf-8")
    assert "3000" in (env["acc2_local"] / "user_convars_0_slot0.vcfg").read_text(encoding="utf-8")


def test_blocks_when_dota_running(env):
    prof = dota_configs.capture_from_account(1001, "Main")
    env["running"]["on"] = True
    with pytest.raises(dota_configs.ConfigError, match="Закрой Dota 2"):
        dota_configs.apply_profile(prof["id"], 2002)


def test_auto_switcher_applies_per_account_on_switch(env):
    p_main = dota_configs.capture_from_account(1001, "Main")
    dota_configs.update_profile(p_main["id"], autoexec_text="echo MAIN_CFG\n")
    p_alt = dota_configs.capture_from_account(2002, "Alt")
    dota_configs.update_profile(p_alt["id"], autoexec_text="echo ALT_CFG\n")

    dota_configs.set_binding(1001, p_main["id"])
    dota_configs.set_binding(2002, p_alt["id"])
    dota_configs.set_auto_settings(auto_switch=True)

    events = []
    sw = dota_configs.ConfigAutoSwitcher(publish=lambda kind, **kw: events.append((kind, kw)))

    # Active user = 1001 -> applies p_main autoexec
    env["active"]["id"] = 1001
    r1 = sw.sync_now()
    assert r1 is not None and r1["profile_id"] == p_main["id"]
    assert "MAIN_CFG" in (env["dota_cfg"] / "autoexec.cfg").read_text(encoding="utf-8")
    # Second sync when nothing differs is a no-op
    assert sw.sync_now() is None

    # Switch Steam to account 2002 while Dota is running -> deferred (pending)
    env["active"]["id"] = 2002
    env["running"]["on"] = True
    assert sw.sync_now() is None
    assert sw.pending and sw.pending["account_id"] == 2002

    # Dota closes -> applies p_alt automatically
    env["running"]["on"] = False
    r2 = sw.sync_now()
    assert r2 is not None and r2["profile_id"] == p_alt["id"]
    assert "ALT_CFG" in (env["dota_cfg"] / "autoexec.cfg").read_text(encoding="utf-8")
    assert sw.pending is None
    assert len(events) == 2


def test_import_loose_files_and_delete(env):
    prof = dota_configs.create_from_upload(
        "Смурп-конфиг",
        "из файла",
        [("my_binds.cfg", b"bind q dota_ability_execute 0\n"), ("video.txt", b'"video.cfg" {}'), ("random.exe", b"MZ")],
    )
    assert prof["has_autoexec"] is True
    assert "random.exe" in prof["skipped"]
    assert set(prof["categories"]) == {"autoexec", "video"}

    dota_configs.set_binding(2002, prof["id"])
    dota_configs.delete_profile(prof["id"])
    st = dota_configs.status()
    assert all(p["id"] != prof["id"] for p in st["profiles"])
    assert all(a["bound_profile"] != prof["id"] for a in st["accounts"])


def test_launch_options_read_write_and_steam_guard(env, monkeypatch):
    vdf = env["steam"] / "userdata" / "1001" / "config" / "localconfig.vdf"
    vdf.parent.mkdir(parents=True, exist_ok=True)
    vdf.write_text(
        '"UserLocalConfigStore"\n{\n\t"Software"\n\t{\n\t\t"Valve"\n\t\t{\n\t\t\t"Steam"\n\t\t\t{\n\t\t\t\t"apps"\n\t\t\t\t{\n\t\t\t\t\t"570"\n\t\t\t\t\t{\n\t\t\t\t\t\t"LastPlayed"\t\t"1700000000"\n\t\t\t\t\t\t"LaunchOptions"\t\t"-novid"\n\t\t\t\t\t}\n\t\t\t\t}\n\t\t\t}\n\t\t}\n\t}\n}\n',
        encoding="utf-8",
    )
    steam_on = {"on": False}
    monkeypatch.setattr(dota_configs, "steam_running", lambda: steam_on["on"])

    assert dota_configs.read_launch_options(1001) == "-novid"

    # Blocks while Steam is running
    steam_on["on"] = True
    with pytest.raises(dota_configs.ConfigError, match="Steam"):
        dota_configs.write_launch_options(1001, "-novid -high")

    # Writes & creates backup once Steam is closed
    steam_on["on"] = False
    res = dota_configs.write_launch_options(1001, "-novid -high -map dota")
    assert res["ok"] is True
    assert dota_configs.read_launch_options(1001) == "-novid -high -map dota"
    assert '"LastPlayed"' in vdf.read_text(encoding="utf-8")
    assert Path(res["backup"]).is_file()


def test_daily_auto_snapshots_prune_and_restore_without_touching_manual_profiles(env):
    from datetime import date

    # Create a manual saved profile first — auto-pruning must NEVER touch it
    manual = dota_configs.capture_from_account(1001, "Мой вечный конфиг")

    # Save 3 daily snapshots: one old (20 days ago), one 5 days ago, one today
    d_old = "2026-11-01"
    d_mid = "2026-11-24"
    d_now = "2026-11-29"
    s1 = dota_configs.capture_daily_snapshot(1001, day=d_old)
    assert s1 and s1["day"] == d_old
    # Second capture same day without force is a no-op
    assert dota_configs.capture_daily_snapshot(1001, day=d_old, force=False) is None

    # Change live file between days
    (env["acc1_remote"] / "dotakeys_personal.lst").write_text('"KeyBindings" { "main" "W" }', encoding="utf-8")
    dota_configs.capture_daily_snapshot(1001, day=d_mid)
    (env["acc1_remote"] / "dotakeys_personal.lst").write_text('"KeyBindings" { "main" "E" }', encoding="utf-8")
    dota_configs.capture_daily_snapshot(1001, day=d_now)

    # Prune with keep_days=14 relative to 2026-11-29 -> 2026-11-01 is deleted, 11-24 and 11-29 stay
    removed = dota_configs.prune_daily_snapshots(keep_days=14, today=date(2026, 11, 29))
    assert removed == 1
    days = [s["day"] for s in dota_configs.list_daily_snapshots(1001)]
    assert days == [d_now, d_mid]

    # Manual profile is completely untouched
    assert any(p["id"] == manual["id"] for p in dota_configs.list_profiles())

    # Restore to d_mid -> live file rolls back to "W" and creates a safety backup
    res = dota_configs.restore_daily_snapshot(1001, d_mid)
    assert res["day"] == d_mid and res["backup_id"] is not None
    assert '"W"' in (env["acc1_remote"] / "dotakeys_personal.lst").read_text(encoding="utf-8")


def test_daily_auto_snapshots_http_endpoints(env):
    from fastapi.testclient import TestClient
    from drafter.api import app as api

    client = TestClient(api.app)
    r_set = client.put("/dota-configs/daily-settings", json={"enabled": True, "keep_days": 7})
    assert r_set.status_code == 200, r_set.text
    assert r_set.json()["auto_backup_days"] == 7

    r_cap = client.post("/dota-configs/daily-capture", json={"account_id": 1001})
    assert r_cap.status_code == 200, r_cap.text
    created = r_cap.json()["created"]
    assert len(created) == 1
    day = created[0]["day"]

    r_res = client.post("/dota-configs/daily-restore", json={"account_id": 1001, "day": day})
    assert r_res.status_code == 200, r_res.text

    r_del = client.delete(f"/dota-configs/daily/1001/{day}")
    assert r_del.status_code == 200, r_del.text
