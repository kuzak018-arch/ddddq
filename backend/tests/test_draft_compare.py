"""Candidate scoring uses exactly the recommendation model, even outside the shortlist."""
import numpy as np
from fastapi.testclient import TestClient

from drafter.api import app as api
from drafter.model.predictor import Predictor


def test_comparison_full_terms_and_validation(monkeypatch):
    pr = object.__new__(Predictor)
    pr.n_ids = 14
    pr.heroes = {i: {"name": str(i)} for i in range(1, 14)}
    pr.tags = {i: set() for i in pr.heroes}
    pr.tags[11] = {"control"}
    pr.positions_source = "test"
    pr.pos_mat = np.zeros((14, 5))
    pr.pos_mat[11, 0] = 1
    pr.pick_rate = np.full((1, 14), .1)
    pr.lw = pr.hero_group_w = np.zeros((1, 14))
    pr.hero_w = np.zeros(14)
    pr.S = np.full((14, 14), .02)
    pr.C = np.full((14, 14), -.01)
    pr.intercept = pr.cal_b = 0
    pr.cal_a = 1
    monkeypatch.setattr(api, "_pred", lambda: pr)
    monkeypatch.setattr(api, "_ctx", lambda d: (50, 0))
    monkeypatch.setattr(api.constants, "hero_by_id", lambda: pr.heroes)
    monkeypatch.setattr(api.me, "hero_pool", lambda: {"heroes": {12: {"games": 4, "wins": 3}}})
    monkeypatch.setattr(api.explain, "term_text", lambda t: t.kind)
    client = TestClient(api.app)
    draft = dict(allies=[1, 2, 3, 4], enemies=[5, 6, 7, 8, 9], bans=[10], pos=1, use_comfort=False)
    normal = client.post("/draft/suggest", json=draft).json()["main"][0]
    assert len(normal["terms"]) == 6
    result = client.post("/draft/suggest", json={**draft, "candidates": [11, 12]}).json()
    assert result["main"][0]["p_win"] == normal["p_win"]
    assert result["main"][0]["composition"]
    assert len(result["main"][0]["terms"]) == 10
    assert result["offrole"][0]["hero"] == 12
    assert result["offrole"][0]["personal"] == {"wins": 3, "games": 4}
    for invalid in ([1, 11], [5, 12], [10, 11], [11, 11], [11], [11, 99]):
        assert client.post("/draft/suggest", json={**draft, "candidates": invalid}).status_code == 422
