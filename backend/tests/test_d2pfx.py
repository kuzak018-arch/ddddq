"""Tests for Dota2PornFxWeb VPK catalog parsing, search/sort, SHA-256 verification and API errors."""

import hashlib
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from drafter.api import app as api
from drafter.data import d2pfx


SAMPLE_MODS = {
    "modsData": {
        "heroes": [
            {
                "name": "IO Purple",
                "preview": "Purple IO.webp",
                "file": "IO Purple.zip",
                "tags": {"effects": True, "icons": True},
                "links": [{"type": "author", "url": "hrdq"}],
                "meta": {"date": 1756539017},
            },
            {
                "name": "Missing Manifest Mod",
                "preview": "x.webp",
                "file": "missing.zip",
                "links": [],
                "meta": {"date": 1756539000},
            },
        ],
        "creeps": {
            "groups": [
                {
                    "id": "radiant-creeps",
                    "name": "Radiant Creeps",
                    "mods": [
                        {
                            "name": "Nemestice Radiant Creeps",
                            "preview": "Nemestice Radiant.webp",
                            "file": "Nemestice Radiant Creeps.zip",
                            "links": [{"type": "author", "url": "Darkness"}],
                            "meta": {"date": 1794152898},
                        }
                    ],
                }
            ]
        },
        "tools": [{"name": "Some Tool", "file": "tool.zip"}],
    }
}

SAMPLE_MANIFEST = {
    "files": [
        {
            "category": "heroes",
            "name": "IO Purple.zip",
            "size": 1234567,
            "sha256": "a" * 64,
            "url": "https://github.com/h6rd/Dota2PornFx/releases/download/heroes/IO.Purple.zip",
        },
        {
            "category": "creeps",
            "name": "Nemestice Radiant Creeps.zip",
            "size": 2345678,
            "sha256": "b" * 64,
            "url": "https://github.com/h6rd/Dota2PornFx/releases/download/creeps/Nemestice.zip",
        },
    ]
}

SAMPLE_DOWNLOADS = {"heroes/IO Purple": 512, "creeps/Nemestice Radiant Creeps": 900}


def test_build_catalog_and_search(monkeypatch, tmp_path):
    cat = d2pfx._build_catalog(SAMPLE_MODS, SAMPLE_MANIFEST, SAMPLE_DOWNLOADS)
    assert cat["total"] == 2
    assert {c["id"] for c in cat["categories"]} == {"heroes", "creeps"}
    monkeypatch.setattr(d2pfx, "DIR", tmp_path)
    monkeypatch.setattr(d2pfx, "load_catalog", lambda force=False: cat)
    monkeypatch.setattr(d2pfx, "_prefetch_preview", lambda mid: None)

    by_dl = d2pfx.search(sort="downloads")
    assert [x["name"] for x in by_dl["items"]] == ["Nemestice Radiant Creeps", "IO Purple"]
    assert "url" not in by_dl["items"][0]  # download URL never exposed directly to client

    filtered = d2pfx.search(category="heroes", q="purple")
    assert len(filtered["items"]) == 1
    assert filtered["items"][0]["tags"] == ["effects", "icons"]
    assert filtered["items"][0]["author"] == "hrdq"

    # Section filtering separates heroes from map/creeps
    only_map = d2pfx.search(section="map")
    assert [x["name"] for x in only_map["items"]] == ["Nemestice Radiant Creeps"]
    only_heroes = d2pfx.search(section="heroes")
    assert [x["name"] for x in only_heroes["items"]] == ["IO Purple"]
    assert {s["id"] for s in cat["sections"]} == {"heroes", "map"}


def test_download_mod_verifies_sha256(monkeypatch, tmp_path):
    payload = b"PK\x03\x04fakezipbytes"
    good_sha = hashlib.sha256(payload).hexdigest()
    cat = d2pfx._build_catalog(
        SAMPLE_MODS,
        {"files": [{**SAMPLE_MANIFEST["files"][0], "sha256": good_sha}]},
        SAMPLE_DOWNLOADS,
    )
    mid = cat["items"][0]["id"]
    monkeypatch.setattr(d2pfx, "load_catalog", lambda force=False: cat)

    class FakeResp:
        status_code = 200
        def __enter__(self): return self
        def __exit__(self, *a): pass
        def iter_bytes(self, n): yield payload

    class FakeClient:
        def stream(self, method, url, timeout=None): return FakeResp()

    monkeypatch.setattr(d2pfx, "_http", lambda: FakeClient())
    out, mod = d2pfx.download_mod(mid, tmp_path)
    assert out.exists() and out.read_bytes() == payload and mod["name"] == "IO Purple"

    # Bad SHA-256 is rejected and temp file cleaned up
    bad_cat = d2pfx._build_catalog(
        SAMPLE_MODS,
        {"files": [{**SAMPLE_MANIFEST["files"][0], "sha256": "0" * 64}]},
        SAMPLE_DOWNLOADS,
    )
    monkeypatch.setattr(d2pfx, "load_catalog", lambda force=False: bad_cat)
    with pytest.raises(d2pfx.CatalogError, match="контрольная сумма"):
        d2pfx.download_mod(mid, tmp_path)


def test_preview_video_and_youtube_links(monkeypatch, tmp_path):
    mods = {
        "modsData": {
            "heroes": [
                {
                    "name": "SF Void",
                    "preview": "SF Void.webp",
                    "file": "SF Void.zip",
                    "links": [
                        {"type": "author", "url": "hrdq"},
                        {"type": "preview", "url": "assets/previews/heroes/SF Void.mp4"},
                        {"type": "preview", "url": "https://youtu.be/dQw4w9WgXcQ"},
                    ],
                    "meta": {"date": 1756539017},
                },
            ]
        }
    }
    manifest = {
        "files": [
            {
                "category": "heroes",
                "name": "SF Void.zip",
                "size": 1000,
                "sha256": "c" * 64,
                "url": "https://github.com/h6rd/Dota2PornFx/releases/download/heroes/SF.Void.zip",
            }
        ]
    }
    cat = d2pfx._build_catalog(mods, manifest, {})
    assert cat["v"] == d2pfx.CATALOG_V
    it = cat["items"][0]
    assert it["has_preview"] is True
    assert it["has_video"] is True
    assert it["preview_video"] == "heroes/SF Void.mp4"
    assert it["preview_url"] == "https://youtu.be/dQw4w9WgXcQ"
    pub = d2pfx._public_item(it)
    assert "preview_video" not in pub and pub["has_video"] is True and pub["preview_url"] == "https://youtu.be/dQw4w9WgXcQ"

    monkeypatch.setattr(d2pfx, "DIR", tmp_path)
    monkeypatch.setattr(d2pfx, "load_catalog", lambda force=False: cat)

    class FakeResp:
        status_code = 200
        content = b"\x00\x00\x00\x18ftypmp42"

    class FakeClient:
        def get(self, url, timeout=None): return FakeResp()

    monkeypatch.setattr(d2pfx, "_http", lambda: FakeClient())
    p, mime = d2pfx.preview_video_file(it["id"])
    assert p.exists() and mime == "video/mp4" and p.read_bytes() == FakeResp.content


def test_install_endpoint_requires_accept(monkeypatch):
    monkeypatch.delenv("DRAFTER_TOKEN", raising=False)
    with TestClient(api.app) as c:
        r = c.post("/d2pfx/install/0123456789abcdef")
        assert r.status_code == 400
