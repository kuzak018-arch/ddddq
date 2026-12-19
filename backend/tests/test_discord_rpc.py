"""Tests for Discord Rich Presence activity formatting and HTTP context updates."""

from __future__ import annotations

from fastapi.testclient import TestClient

from drafter import discord_rpc
from drafter.api import app as api
from drafter.data import constants


def _fake_heroes():
    return {
        1: {"id": 1, "name": "Anti-Mage"},
        17: {"id": 17, "name": "Storm Spirit"},
        44: {"id": 44, "name": "Phantom Assassin"},
    }


def test_discord_rpc_uses_verified_app_id_and_formats_all_activities(monkeypatch, tmp_path):
    monkeypatch.setattr(discord_rpc.config, "DATA", tmp_path)
    monkeypatch.setattr(constants, "hero_by_id", _fake_heroes)

    assert discord_rpc.DEFAULT_APP_ID == "356875988589740042"

    live_state = {"val": None}
    draft_state = {"val": {"allies": [], "enemies": [], "bans": [], "pos": 2, "my_hero": None}}
    rpc = discord_rpc.DiscordRPC(lambda: live_state["val"], lambda: draft_state["val"])

    # Default enabled when no state file exists yet
    assert rpc.status()["enabled"] is True

    # Viewing a specific hero
    rpc.set_ui_context("hero", 17)
    act = rpc._build_activity()
    assert act["details"] == "Смотрит героя: Storm Spirit"
    assert "Dota Drafter" in act["state"]

    # Viewing builds / meta / grids
    rpc.set_ui_context("builds", 1)
    assert rpc._build_activity()["details"] == "Смотрит билд: Anti-Mage"
    rpc.set_ui_context("meta", None)
    assert rpc._build_activity()["details"] == "Изучает мету патча"
    rpc.set_ui_context("grids", None)
    assert "сетки" in rpc._build_activity()["details"].lower()

    # Drafting on board with picks & bans
    draft_state["val"] = {"allies": [17, 1], "enemies": [44], "bans": [14], "pos": 2, "my_hero": 17}
    rpc.set_ui_context("draft", None)
    act_draft = rpc._build_activity()
    assert act_draft["details"] == "Драфтит · Storm Spirit (2v1)"
    assert "pos 2" in act_draft["state"] and "1 бан." in act_draft["state"]

    # Live match via GSI overrides UI page
    live_state["val"] = {
        "phase": "game",
        "hero_id": 1,
        "live": {"hero_id": 1, "clock": 1245, "net_worth": 14850, "last_hits": 182},
    }
    act_game = rpc._build_activity()
    assert act_game["details"] == "В матче за Anti-Mage"
    assert "20:45" in act_game["state"] and "NW 14 850" in act_game["state"]


def test_discord_rpc_activity_http_endpoint(monkeypatch, tmp_path):
    monkeypatch.delenv("DRAFTER_TOKEN", raising=False)
    monkeypatch.setattr(discord_rpc.config, "DATA", tmp_path)
    monkeypatch.setattr(constants, "hero_by_id", _fake_heroes)

    with TestClient(api.app) as c:
        r = c.post("/discord-rpc/activity", json={"page": "hero", "hero_id": 17})
        assert r.status_code == 200
        body = r.json()
        assert "enabled" in body
        if body["enabled"] and body.get("activity"):
            assert "Storm Spirit" in (body["activity"].get("details") or "")
