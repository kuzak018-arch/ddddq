"""Tests for persistent «Оформление → Скачанное» history (look_downloads.py)."""

from __future__ import annotations

from drafter import config, look_downloads


def test_record_dedup_enrich_and_delete(tmp_path, monkeypatch):
    monkeypatch.setattr(config, "DATA", tmp_path)

    e1 = look_downloads.record("d2pfx", "Arcana Mod", ref_id="m1", subtitle="Герои", author="dev", size=5_000_000, pack_ids=["p1"])
    assert e1["count"] == 1
    # Re-downloading same mod bumps count instead of duplicating
    e2 = look_downloads.record("d2pfx", "Arcana Mod", ref_id="m1", pack_ids=["p1"])
    assert e2["id"] == e1["id"] and e2["count"] == 2

    look_downloads.record("grid", "Immortal Grid", ref_id="g9", author="pro")

    # Enrich with live game-mods status (and backfill an untracked installed pack p2)
    st = {
        "packs": [{"id": "p1", "name": "Arcana Mod", "files": 12, "bytes": 5_000_000}, {"id": "p2", "name": "Manual Pack", "files": 3, "bytes": 120_000}],
        "background": {"path": "x.vpk", "info": {"label": "Custom Menu"}},
        "fonts": ["radiance.vfont", "reaver.vfont"],
    }
    rows = look_downloads.list_entries(st)
    by_name = {r["name"]: r for r in rows}
    assert by_name["Arcana Mod"]["installed"] is True
    assert by_name["Manual Pack"]["installed"] is True
    assert by_name["Custom Menu"]["installed"] is True
    assert by_name["Шрифт Dota 2"]["installed"] is True
    assert by_name["Immortal Grid"]["installed"] is False

    assert look_downloads.remove_entry(e1["id"]) is True
    assert all(r["id"] != e1["id"] for r in look_downloads.list_entries())
    assert look_downloads.clear_entries() >= 1
    assert look_downloads.list_entries() == []
