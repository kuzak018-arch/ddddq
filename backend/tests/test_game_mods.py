"""«Оформление игры»: VPK and Panorama writers, the menu pack, fonts, install and removal."""

import struct
from pathlib import Path

import pytest

from drafter.game_mods import fonts as F
from drafter.game_mods import install as I
from drafter.game_mods import menu as M
from drafter.game_mods import vpk as V

FIX = Path(__file__).parent / "fixtures" / "valve"
WEBM = b"\x1a\x45\xdf\xa3" + bytes(range(50))


# ---------- writers ----------------------------------------------------------------------------

@pytest.mark.parametrize("file,path,crc", [
    ("dashboard_page_credits.vxml_c", "panorama/layout/dashboard_page_credits.vxml_c", 1675273883),
    ("tooltip_spidergraph.vcss_c", "panorama/styles/tooltips/tooltip_spidergraph.vcss_c", 3187935984),
    ("pip-left.vsvg_c", "panorama/images/dpc/pip-left.vsvg_c", 0xE2E0A7CF),
])
def test_panorama_resources_are_byte_identical_to_valves(file, path, crc):
    valve = (FIX / file).read_bytes()
    assert V.panorama_resource(path, V.panorama_source(valve), source_crc=crc) == valve


def test_panorama_source_survives_and_wrong_kinds_are_refused():
    layout = "<root><Panel id=\"Ю\" /></root>"
    assert V.panorama_source(V.panorama_resource("panorama/layout/a.vxml_c", layout)) == layout
    with pytest.raises(ValueError):
        V.panorama_resource("panorama/images/a.vtex_c", "x")


def test_vpk_lists_checksums_and_hashes_its_files():
    import hashlib
    files = [("panorama/layout/a.vxml_c", b"\x01\x02\x03"), ("zxc/zxc.webm", b"\x07" * 1000), ("readme", b"\x09")]
    pack = V.build_vpk(files)
    version, read = V.read_vpk(pack)
    assert version == 2
    assert [(f.path, f.length, f.crc, f.data) for f in read] == [(p, len(d), V.crc32(d), d) for p, d in files]
    assert pack[-16:] == hashlib.md5(pack[:-16]).digest()
    assert pack[-32:-16] == hashlib.md5(b"").digest()
    with pytest.raises(ValueError):
        V.build_vpk([("../evil", b"x")])


# ---------- the menu pack ----------------------------------------------------------------------

def _files(pack):
    return {f.path: f.data for f in V.read_vpk(pack)[1]}


def test_menu_pack_points_valves_dashboard_at_our_video():
    files = _files(M.build_pack(WEBM, clean=True))
    assert sorted(files) == sorted([M.DASHBOARD, M.HOME, M.MENU_LAYOUT, M.MENU_STYLE, M.MENU_VIDEO])
    ours = V.panorama_source(files[M.DASHBOARD])
    valve = M.valve_layout("dashboard.xml")
    assert f'override-background="s2r://{M.MENU_LAYOUT}"' in ours
    import re
    strip = lambda t: re.sub(r'override-background="[^"]*"', "", t)  # noqa: E731
    assert strip(ours) == strip(valve)  # everything else of Valve's layout is kept
    assert f'src="s2r://{M.MENU_VIDEO}"' in V.panorama_source(files[M.MENU_LAYOUT])
    assert "TodayPages" not in V.panorama_source(files[M.HOME])
    assert files[M.MENU_VIDEO] == WEBM


def test_hero_and_grid_pages():
    files = _files(M.build_pack(WEBM, hero="own", hero_video=WEBM, grid="dim", grid_dim=0.4))
    hero = V.panorama_source(files[M.HERO_PAGE])
    assert f'src="s2r://{M.HERO_VIDEO}"' in hero and M.HERO_STYLE in hero
    assert "#00000066" in V.panorama_source(files[M.GRID_STYLE])  # 0.4 · 255 = 102
    assert "DrafterGridVeil" in V.panorama_source(files[M.GRID_PAGE])
    menu_hero = _files(M.build_pack(WEBM, hero="menu", grid="own", grid_video=WEBM))
    assert f'src="s2r://{M.MENU_VIDEO}"' in V.panorama_source(menu_hero[M.HERO_PAGE])
    assert 'hidebackground="true"' in V.panorama_source(menu_hero[M.GRID_PAGE])
    # only the pages, Valve's menu kept
    only = _files(M.build_pack(None, grid="dim"))
    assert sorted(only) == sorted([M.GRID_PAGE, M.GRID_STYLE])


def test_menu_pack_refuses_what_dota_would_not_load():
    with pytest.raises(M.PackError):
        M.build_pack(b"not webm")
    with pytest.raises(M.PackError):
        M.build_pack(None)
    with pytest.raises(M.PackError):
        M.build_pack(None, hero="menu")
    with pytest.raises(M.PackError):
        M._panorama("panorama/layout/x.vxml_c", '<root><Button onactivate="X()" /></root>')
    with pytest.raises(M.PackError):
        M._panorama("panorama/styles/x.vcss_c", "/* Ю */")


# ---------- fonts ------------------------------------------------------------------------------

def _name(table, nid):
    count, storage = struct.unpack_from(">HH", table, 2)
    for i in range(count):
        platform, _enc, _lang, rid, length, offset = struct.unpack_from(">HHHHHH", table, 6 + i * 12)
        if rid == nid and platform == 3:
            return table[storage + offset:storage + offset + length].decode("utf-16-be")
    return None


def test_font_pack_carries_valves_names_and_keeps_the_grid_font():
    faces = F.catalog_fonts("libre-franklin")
    assert not faces[0].missing()["cyrillic"]
    files = F.font_pack(faces, ["Radiance", "RadianceM", "Reaver"], keep=[F.GRID_FONT_FILE])
    assert len(files) == 28 and "radiance-semibold.otf" not in files
    face = F.read_font(files["reaver-bold.otf"])
    assert (face.names[1], face.names[2], face.names[6]) == ("Reaver", "Bold", "Reaver-Bold")
    assert face.weight == 700
    semibold = F.read_font(files["radiance-semibolditalic.otf"])
    assert _name(semibold.tables["name"], 16) == "Radiance" and semibold.italic
    # a checksum that sums to Valve's magic over the whole file
    assert F._checksum(files["reaver-bold.otf"]) == 0xB1B0AFBA
    assert len(F.font_pack(faces, ["Reaver"])) == 5


def test_fonts_the_game_cannot_read_are_refused():
    for data in (b"wOF2" + b"\0" * 20, b"ttcf" + b"\0" * 20, b"hello world!!"):
        with pytest.raises(F.FontError):
            F.read_font(data)


def test_catalog_has_cyrillic_ofl_fonts():
    fonts = F.catalog()
    assert len(fonts) >= 8 and all("OFL" in f["license"] or "Open Font" in f["license"] for f in fonts)
    for f in fonts:
        assert (F.catalog_dir() / f["id"] / "OFL.txt").exists()


# ---------- install and removal ----------------------------------------------------------------

@pytest.fixture
def dota(tmp_path, monkeypatch):
    root = tmp_path / "dota 2 beta"
    (root / "game" / "dota" / "cfg").mkdir(parents=True)
    fonts = root / "game" / "dota" / "panorama" / "fonts"
    fonts.mkdir(parents=True)
    for name in F.DOTA_FONT_FILES:
        (fonts / name).write_bytes(b"VALVE " + name.encode())
    (root / "game" / "dota" / "cfg" / "boot.vcfg").write_text('"boot"\n{\n\t"AudioLanguage"\t\t"russian"\n}\n')
    monkeypatch.setattr(I.dota_paths, "dota_path", lambda: root)
    monkeypatch.setattr(I.dota_paths, "steam_path", lambda: None)
    state = {"running": False}
    monkeypatch.setattr(I.hero_grid, "dota_running", lambda: state["running"])
    monkeypatch.setattr(I.config, "DATA", tmp_path / "data")
    monkeypatch.setenv("TEMP", str(tmp_path / "temp"))
    return root, state


def test_language_comes_from_boot_vcfg(dota):
    root, _ = dota
    assert I.voice_language(root, None) == ("russian", "настройки Доты (boot.vcfg)")
    (root / "game" / "dota" / "cfg" / "boot.vcfg").write_text('"boot" { }')
    assert I.voice_language(root, None)[0] == "english"


def test_background_goes_into_the_language_folder_and_comes_out(dota):
    root, state = dota
    pack = M.build_pack(WEBM)
    res = I.install_background(None, pack, {"label": "x"})
    target = root / "game" / "dota_russian" / "pak02_dir.vpk"
    assert Path(res["path"]) == target and target.read_bytes() == pack
    st = I.status(None)
    assert st["usable"] and st["background_intact"] and st["language"] == "russian"
    state["running"] = True
    with pytest.raises(I.ModError):
        I.remove_background()
    state["running"] = False
    assert I.remove_background() and not target.exists()


def test_someone_elses_pak02_is_kept_and_put_back(dota):
    root, _ = dota
    folder = root / "game" / "dota_russian"
    folder.mkdir(parents=True)
    (folder / "pak02_dir.vpk").write_bytes(b"GRIDSTUDIO")
    res = I.install_background(None, M.build_pack(WEBM), {})
    assert Path(res["path"]).name == "pak03_dir.vpk"  # a free number, theirs untouched
    assert (folder / "pak02_dir.vpk").read_bytes() == b"GRIDSTUDIO"
    assert I.status(None)["other_packs"] == ["pak02_dir.vpk"]
    I.remove_background()
    assert (folder / "pak02_dir.vpk").read_bytes() == b"GRIDSTUDIO" and not (folder / "pak03_dir.vpk").exists()


def test_english_voice_is_explained_not_changed(dota):
    root, _ = dota
    boot = root / "game" / "dota" / "cfg" / "boot.vcfg"
    boot.write_text('"boot"\n{\n\t"AudioLanguage"\t\t"english"\n}\n')
    with pytest.raises(I.ModError, match="озвучки"):
        I.install_background(None, M.build_pack(WEBM), {})
    assert "english" in boot.read_text()  # Dota's settings untouched


def test_fonts_replace_valves_files_with_a_backup_and_come_back(dota):
    root, state = dota
    fonts = root / "game" / "dota" / "panorama" / "fonts"
    (Path(I.os.environ["TEMP"]) / "fontconfig").mkdir(parents=True)
    files = F.font_pack(F.catalog_fonts("oswald"), ["Reaver"])
    I.install_fonts(files, {"font": "oswald"})
    assert (fonts / "reaver-bold.otf").read_bytes() == files["reaver-bold.otf"]
    assert not (Path(I.os.environ["TEMP"]) / "fontconfig").exists()  # fontconfig's cache cleared
    assert I.status(None)["fonts_intact"]
    # a second font for Radiance only: Reaver gets Valve's back
    files2 = F.font_pack(F.catalog_fonts("audex"), ["Radiance"])
    I.install_fonts(files2, {"font": "audex"})
    assert (fonts / "reaver-bold.otf").read_bytes() == b"VALVE reaver-bold.otf"
    assert I.remove_all() == {"background": False, "fonts": True, "packs": False, "cursor": False}
    for name in F.DOTA_FONT_FILES:
        assert (fonts / name).read_bytes() == b"VALVE " + name.encode()


def test_api_bundle_install_and_remove(dota, monkeypatch):
    from fastapi.testclient import TestClient
    from drafter.api import app as api
    client = TestClient(api.app)
    meta = b'{"accept": true, "has_menu": true, "clean": true, "hero": "menu", "grid": "dim", "grid_dim": 0.3}'
    body = struct.pack("<I", len(meta)) + meta + struct.pack("<I", len(WEBM)) + WEBM
    r = client.post("/game-mods/background", content=body)
    assert r.status_code == 200, r.text
    assert client.get("/game-mods/status").json()["background"]["hero"] == "menu"
    no = b'{"has_menu": true}'
    assert client.post("/game-mods/background", content=struct.pack("<I", len(no)) + no).status_code == 422
    fm = b'{"accept": true, "catalog": "audex", "families": ["Radiance"], "keep_grid": true}'
    r = client.post("/game-mods/fonts", content=struct.pack("<I", len(fm)) + fm)
    assert r.status_code == 200 and r.json()["files"] == 11
    assert client.post("/game-mods/remove", json={"what": "all"}).json()["removed"] == {"background": True, "fonts": True, "packs": False, "cursor": False}


# ---------- the user's own packs ---------------------------------------------------------------

def _split_vpk() -> bytes:
    """A pack whose file lives in pak01_000.vpk (archive 0): Dota would miss its data."""
    blob = bytearray(V.build_vpk([("panorama/zzfile.txt", b"hello")]))
    i = blob.index(b"zzfile\x00", 12) + 7  # right after the file name: crc, preload, archive index
    struct.pack_into("<H", blob, i + 6, 0)
    return bytes(blob)


def test_own_packs_go_after_the_background_and_come_out(dota):
    root, state = dota
    folder = root / "game" / "dota_russian"
    I.install_background(None, M.build_pack(WEBM), {})
    mine = V.build_vpk([("panorama/layout/dashboard.vxml_c", b"X"), ("materials/a.vtex_c", b"Y")])
    res = I.install_pack(None, mine, "C:/mods/cool menu.vpk")
    assert Path(res["path"]) == folder / "pak03_dir.vpk" and res["files"] == 2 and res["name"] == "cool menu.vpk"
    assert res["overlaps"] and res["overlaps"][0]["pack"] == "pak02_dir.vpk"  # both change the dashboard
    with pytest.raises(I.ModError, match="уже"):
        I.install_pack(None, mine, "again.vpk")
    second = I.install_pack(None, V.build_vpk([("sounds/x.vsnd_c", b"Z")]), "snd.vpk")
    assert Path(second["path"]).name == "pak04_dir.vpk" and not second["overlaps"]
    st = I.status(None)
    assert [p["intact"] for p in st["packs"]] == [True, True] and st["other_packs"] == []
    state["running"] = True
    with pytest.raises(I.ModError):
        I.remove_pack(res["id"])
    state["running"] = False
    assert I.remove_pack(res["id"]) and not (folder / "pak03_dir.vpk").exists()
    assert I.remove_all() == {"background": True, "fonts": False, "packs": True, "cursor": False}
    assert sorted(p.name for p in folder.iterdir()) == []


def test_bad_and_split_packs_are_refused(dota):
    with pytest.raises(I.ModError, match="не VPK"):
        I.install_pack(None, b"PK\x03\x04 this is a zip file", "x.zip")
    with pytest.raises(I.ModError, match="многотомный"):
        I.install_pack(None, _split_vpk(), "pak01_dir.vpk")
    blob = V.build_vpk([("a/b.txt", b"0123456789")])
    with pytest.raises(I.ModError, match="обрезан|повреждён"):
        I.install_pack(None, blob[: blob.index(b"0123") + 3], "cut.vpk")


def test_a_pack_someone_replaced_is_left_alone(dota):
    root, _ = dota
    res = I.install_pack(None, V.build_vpk([("a/b.txt", b"1")]), "a.vpk")
    Path(res["path"]).write_bytes(b"someone else's now")
    assert I.remove_packs() and Path(res["path"]).read_bytes() == b"someone else's now"


def test_api_pack_needs_the_warning_accepted(dota):
    from fastapi.testclient import TestClient
    from drafter.api import app as api
    client = TestClient(api.app)
    blob = V.build_vpk([("a/b.txt", b"1")])
    assert client.post("/game-mods/packs?name=a.vpk", content=blob).status_code == 422
    r = client.post("/game-mods/packs?name=a.vpk&accept=true", content=blob)
    assert r.status_code == 200, r.text
    pid = r.json()["id"]
    assert client.get("/game-mods/status").json()["packs"][0]["name"] == "a.vpk"
    assert client.post("/game-mods/remove", json={"what": "pack", "id": pid}).json()["removed"] is True


def test_reinstalled_background_never_overwrites_an_own_pack(dota):
    """The background's file was deleted by hand, a pack took its number: the background goes elsewhere."""
    root, _ = dota
    folder = root / "game" / "dota_russian"
    folder.mkdir(parents=True)
    (folder / "pak02_dir.vpk").write_bytes(b"GRIDSTUDIO")          # someone's: ours goes to pak03
    bg = I.install_background(None, M.build_pack(WEBM), {})
    assert Path(bg["path"]).name == "pak03_dir.vpk"
    Path(bg["path"]).unlink()                                      # deleted by hand
    pack = I.install_pack(None, V.build_vpk([("a/b.txt", b"1")]), "a.vpk")
    assert Path(pack["path"]).name == "pak03_dir.vpk"
    again = I.install_background(None, M.build_pack(WEBM), {})
    assert Path(again["path"]).name != "pak03_dir.vpk"
    assert I.status(None)["packs"][0]["intact"]


def test_empty_and_streamed_packs(dota, tmp_path):
    empty = tmp_path / "empty.vpk"
    empty.write_bytes(b"")
    with pytest.raises(I.ModError, match="короткий"):
        I.install_pack(None, empty, "empty.vpk")
    f = tmp_path / "up.vpk"
    f.write_bytes(V.build_vpk([("x/y.txt", b"12345")]))
    res = I.install_pack(None, f, "up.vpk")
    assert Path(res["path"]).read_bytes() == f.read_bytes() and res["files"] == 1


def test_a_font_updated_by_valve_comes_back_as_the_new_one(dota):
    root, _ = dota
    fonts = root / "game" / "dota" / "panorama" / "fonts"
    files = F.font_pack(F.catalog_fonts("oswald"), ["Reaver"])
    I.install_fonts(files, {"font": "oswald"})
    I.remove_fonts()
    (fonts / "reaver-bold.otf").write_bytes(b"VALVE NEW")   # a game update between two installs
    I.install_fonts(files, {"font": "oswald"})
    I.remove_fonts()
    assert (fonts / "reaver-bold.otf").read_bytes() == b"VALVE NEW"


def test_a_zip_with_vpks_inside_installs_each(dota, tmp_path):
    import zipfile
    root, _ = dota
    z = tmp_path / "mod.zip"
    with zipfile.ZipFile(z, "w") as f:
        f.writestr("Cool Mod/pak01_dir.vpk", V.build_vpk([("particles/a.vpcf_c", b"A")]))
        f.writestr("Cool Mod/readme.txt", "hi")
    res = I.install_zip(None, z, "Cool Mod.zip")
    assert res["files"] == 1 and res["name"] == "Cool Mod" and len(res["installed"]) == 1
    assert Path(res["path"]).parent == root / "game" / "dota_russian"
    split = tmp_path / "split.zip"
    with zipfile.ZipFile(split, "w") as f:
        f.writestr("pak01_dir.vpk", b"x")
        f.writestr("pak01_000.vpk", b"y")
    with pytest.raises(I.ModError, match="многотомный"):
        I.install_zip(None, split, "split.zip")
    empty = tmp_path / "empty.zip"
    with zipfile.ZipFile(empty, "w") as f:
        f.writestr("readme.txt", "no mod")
    with pytest.raises(I.ModError, match="нет файла"):
        I.install_zip(None, empty, "empty.zip")


def test_terrain_vpk_detection_and_auto_replacement(dota, tmp_path):
    """Map terrains go to maps/dota.vpk, custom terrains replace old terrains cleanly, and OS junk is skipped."""
    import zipfile
    root, _ = dota
    lang_dir = root / "game" / "dota_russian"

    # 1. Nested archive path `Pack/maps/dota.vpk` + macOS junk `._dota.vpk`
    z1 = tmp_path / "TI6.zip"
    map1 = V.build_vpk([("maps/dota/world.vwrld_c", b"WORLD1")])
    with zipfile.ZipFile(z1, "w") as f:
        f.writestr("TI6/maps/dota.vpk", map1)
        f.writestr("__MACOSX/TI6/maps/._dota.vpk", b"appledouble junk")
    res1 = I.install_zip(None, z1, "TI6 Immortal Gardens (Ландшафты)", category="terrains")
    assert Path(res1["path"]) == lang_dir / "maps" / "dota.vpk"
    assert res1["kind"] == "map" and res1["is_terrain"] is True

    # 2. Installing a custom material terrain (e.g. DarkPoly) automatically removes the previous maps/dota.vpk
    custom1 = V.build_vpk([("materials/blends/mod_radiant_000.vmat_c", b"DARKPOLY")])
    res2 = I.install_pack(None, custom1, "DarkPoly (Ландшафты)", category="terrains")
    assert Path(res2["path"]).name == "pak03_dir.vpk"
    assert res2["kind"] == "terrain" and res2["is_terrain"] is True
    assert not (lang_dir / "maps" / "dota.vpk").exists()
    assert res2["replaced"] == ["TI6 Immortal Gardens (Ландшафты)"]

    # 3. Installing a second custom terrain replaces DarkPoly so pak03 never shadows pak04
    custom2 = V.build_vpk([("materials/blends/mod_radiant_000.vmat_c", b"LOWPOLY")])
    res3 = I.install_pack(None, custom2, "LowPoly (Ландшафты)", category="terrains")
    assert Path(res3["path"]).name == "pak03_dir.vpk"
    assert res3["replaced"] == ["DarkPoly (Ландшафты)"]
    assert len(I.status(None)["packs"]) == 1


def test_d2pfx_expands_styles_variants():
    from drafter.data import d2pfx
    mods_json = {
        "modsData": {
            "terrains": [
                {
                    "name": "Simple Dark Terrain Minify",
                    "styles": [
                        {"label": "", "preview": "a.mp4", "file": "Simple.zip"},
                        {"label": "Green", "preview": "b.mp4", "file": "Simple-Green.zip"},
                    ],
                }
            ]
        }
    }
    manifest_json = {
        "files": [
            {"category": "terrains", "name": "Simple.zip", "size": 1000, "url": "https://example.test/Simple.zip"},
            {"category": "terrains", "name": "Simple-Green.zip", "size": 1200, "url": "https://example.test/Simple-Green.zip"},
        ]
    }
    cat = d2pfx._build_catalog(mods_json, manifest_json, {})
    names = [x["name"] for x in cat["items"]]
    assert names == ["Simple Dark Terrain Minify", "Simple Dark Terrain Minify · Green"]
    assert len(cat["items"][0]["mirrors"]) >= 2


def test_cursor_zip_install_backup_replace_safe_mode_and_restore(tmp_path, monkeypatch):
    import zipfile
    from drafter import config, dota_paths, hero_grid

    dota = tmp_path / "dota 2 beta"
    cdir = dota / "game" / "dota" / "resource" / "cursor"
    cdir.mkdir(parents=True)
    (dota / "game" / "dota" / "cfg").mkdir(parents=True)
    (dota / "game" / "dota" / "cfg" / "boot.vcfg").write_text('"boot" { "AudioLanguage" "russian" }\n', encoding="utf-8")
    (cdir / "cursor.res").write_bytes(b"VALVE-ORIG-RES")
    (cdir / "cursor_default.ani").write_bytes(b"VALVE-ORIG-ANI")

    monkeypatch.setattr(dota_paths, "dota_path", lambda: dota)
    monkeypatch.setattr(dota_paths, "steam_path", lambda: None)
    monkeypatch.setattr(hero_grid, "dota_running", lambda: False)
    monkeypatch.setattr(config, "DATA", tmp_path / "data")

    def make_cursor_zip(fname: str, tag: bytes, extra: str | None = None) -> Path:
        zp = tmp_path / fname
        with zipfile.ZipFile(zp, "w") as zf:
            zf.writestr("Pack/cursor/cursor.res", b"RES-" + tag)
            zf.writestr("Pack/cursor/cursor_default.ani", b"ANI-" + tag)
            zf.writestr("Pack/Install.bat", b"@echo off\r\necho dangerous")
            if extra:
                zf.writestr(f"Pack/cursor/{extra}", b"EXTRA-" + tag)
        return zp

    z1 = make_cursor_zip("TI8 Cursor.zip", b"TI8", extra="cursor_extra.bmp")
    r1 = I.install_zip(None, z1, "TI8 Cursor (Курсоры)", category="cursors")
    assert r1["kind"] == "cursor"
    assert (cdir / "cursor.res").read_bytes() == b"RES-TI8"
    assert (cdir / "cursor_extra.bmp").read_bytes() == b"EXTRA-TI8"
    assert not (cdir / "Install.bat").exists()

    # Replacing with a second cursor pack cleans up files unique to the first pack
    z2 = make_cursor_zip("TI9 Cursor.zip", b"TI9")
    r2 = I.install_zip(None, z2, "TI9 Cursor (Курсоры)", category="cursors")
    assert r2["replaced"] == ["TI8 Cursor (Курсоры)"]
    assert (cdir / "cursor.res").read_bytes() == b"RES-TI9"
    assert not (cdir / "cursor_extra.bmp").exists()

    # Safe Mode stashes cursor and restores Valve originals; disabling with restore brings it back
    sm = I.enable_safe_mode(None)
    assert sm["removed"]["cursor"] is True
    assert (cdir / "cursor.res").read_bytes() == b"VALVE-ORIG-RES"
    assert (cdir / "cursor_default.ani").read_bytes() == b"VALVE-ORIG-ANI"

    res = I.disable_safe_mode(None, restore=True)
    assert res["restored"]["cursor"] is True
    assert (cdir / "cursor.res").read_bytes() == b"RES-TI9"

    # Explicit removal restores Valve originals cleanly
    assert I.remove_cursor() is True
    assert (cdir / "cursor.res").read_bytes() == b"VALVE-ORIG-RES"
    assert I.status(None)["cursor"] is None


def test_priority_slot_zones_and_map_dota_launch_warning(tmp_path, monkeypatch):
    from drafter import config, dota_paths, hero_grid

    dota = tmp_path / "dota 2 beta"
    (dota / "game" / "dota" / "cfg").mkdir(parents=True)
    (dota / "game" / "dota" / "cfg" / "boot.vcfg").write_text('"boot" { "AudioLanguage" "russian" }\n', encoding="utf-8")
    (dota / "game" / "dota_russian").mkdir(parents=True)

    steam = tmp_path / "Steam"
    cfg = steam / "userdata" / "12345" / "config" / "localconfig.vdf"
    cfg.parent.mkdir(parents=True)
    cfg.write_text(
        '"UserLocalConfigStore"\n{\n "Software"\n {\n  "Valve"\n  {\n   "Steam"\n   {\n    "apps"\n    {\n'
        '     "570"\n     {\n      "LaunchOptions" "-novid -map dota -language russian"\n     }\n    }\n   }\n  }\n }\n}\n',
        encoding="utf-8",
    )

    monkeypatch.setattr(dota_paths, "dota_path", lambda: dota)
    monkeypatch.setattr(dota_paths, "steam_path", lambda: steam)
    monkeypatch.setattr(dota_paths, "active_steam_user", lambda: 12345)
    monkeypatch.setattr(hero_grid, "dota_running", lambda: False)
    monkeypatch.setattr(config, "DATA", tmp_path / "data")

    warn = I.launch_language_warning(12345)
    assert warn and "-map dota" in warn

    hero_vpk = V.build_vpk([("models/heroes/pudge/pudge.vmdl_c", b"hero")])
    terrain_vpk = V.build_vpk([("materials/blends/mod_radiant_000.vmat_c", b"ter")])
    rh = I.install_pack(12345, hero_vpk, "Pudge Skin", category="heroes")
    rt = I.install_pack(12345, terrain_vpk, "DarkPoly", category="terrains")
    assert Path(rh["path"]).name == "pak30_dir.vpk"
    assert Path(rt["path"]).name == "pak03_dir.vpk"
