"""Two loads of one hero (or one lane pair) at once fetch each match once, and a duplicate already
in a cache file is read once."""

import threading
import time

from drafter.data import stratz_matches as sm
from drafter.lane import pairs


class FakeStratz:
    def __init__(self, **kw):
        pass

    def close(self):
        pass


def test_parallel_loads_of_one_hero_fetch_each_match_once(tmp_path, monkeypatch):
    monkeypatch.setattr(sm, "CACHE", tmp_path)
    monkeypatch.setattr(sm, "_claimed", {})
    monkeypatch.setattr(sm.stratz, "Stratz", FakeStratz)
    monkeypatch.setattr(sm, "candidates", lambda hero, exclude: [m for m in range(100, 0, -1) if m not in exclude])
    fetched = []

    def fetch(sz, mid, hero):
        fetched.append(mid)
        time.sleep(0.002)
        return {"m": mid, "pos": 1 + mid % 2, "items": [], "skills": []}

    monkeypatch.setattr(sm, "fetch_match", fetch)
    ts = [threading.Thread(target=sm.collect, args=(5, p, 40)) for p in (1, 2)]
    [t.start() for t in ts]
    [t.join() for t in ts]
    assert len(fetched) == len(set(fetched))
    lines = (tmp_path / "5.jsonl").read_text().splitlines()
    assert len(lines) == len(set(lines))


def test_duplicates_in_a_file_are_read_once(tmp_path, monkeypatch):
    monkeypatch.setattr(sm, "CACHE", tmp_path)
    monkeypatch.setattr(pairs, "CACHE", tmp_path)
    (tmp_path / "5.jsonl").write_text('{"m": 1, "pos": 1}\n{"m": 1, "pos": 1}\n{"m": 2, "unparsed": true}\n')
    assert [r["m"] for r in sm.load(5)] == [1, 2]
    (tmp_path / "1_2.jsonl").write_text('{"m": 7, "unparsed": true}\n{"m": 7, "unparsed": true}\n')
    assert len(pairs.load(2, 1)) == 1


def test_collect_high_mmr_uses_batched_leaderboard(tmp_path, monkeypatch):
    monkeypatch.setattr(sm, "CACHE", tmp_path / "mp")
    monkeypatch.setattr(sm, "TOP_LEADERBOARD", tmp_path / "lb")
    monkeypatch.setattr(sm, "_claimed", {})
    monkeypatch.setattr(sm.stratz, "Stratz", FakeStratz)
    monkeypatch.setattr(sm, "_recent_cutoff", lambda: 0)
    monkeypatch.setattr(sm, "top_leaderboard", lambda hero, sz=None: [
        {"acc": 100 + i, "pos": 2, "games": 50 - i, "wins": 30} for i in range(6)
    ])
    batches = []

    def fake_batch(sz, accounts, hero, take=10):
        batches.append(list(accounts))
        return [
            {"m": acc * 100 + j, "t": 1000, "rank": 80, "acc": acc, "w": True, "pos": 2,
             "items": [[100, "power_treads"]], "skills": []}
            for acc in accounts for j in range(10)
        ]

    monkeypatch.setattr(sm, "fetch_player_matches_batch", fake_batch)
    progress_calls = []
    have = sm.collect_high_mmr(13, 2, target=50, progress=lambda h, t, r: progress_calls.append((h, t, r)))
    assert have >= 50
    assert len(batches) == 2 and all(len(b) == 3 for b in batches)
    assert len(progress_calls) >= 2
