"""Inspect / edit / 3D / free skills: the new tools that look inside and change files. Nothing here needs the internet or an AI key."""
import io
import shutil
import subprocess
import zipfile
from types import SimpleNamespace

import httpx
import pytest
from PIL import Image

from agent import graph as G
from agent.tools import media as M, skills as S, threed as T

needs_ffmpeg = pytest.mark.skipif(not (shutil.which("ffmpeg") and shutil.which("ffprobe")), reason="ffmpeg not installed")


def jpg(w=400, h=300, color=(200, 30, 30)) -> bytes:
    b = io.BytesIO()
    Image.new("RGB", (w, h), color).save(b, "JPEG")
    return b.getvalue()


def mp4(tmp_path) -> bytes:
    p = tmp_path / "t.mp4"
    subprocess.run(["ffmpeg", "-y", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc=duration=4:size=320x240:rate=15", "-f", "lavfi", "-i", "sine=duration=4", "-shortest", str(p)], check=True)
    return p.read_bytes()


# ---------------------------------------------------------------- sniff / inspect
def test_sniff_goes_by_content_not_by_name():
    assert M.sniff("holiday.mp4", jpg())[0] == "image"
    assert M.sniff("a.txt", b"MZ\x90\x00" + b"\x01" * 50)[0] == "binary"
    assert M.sniff("a.bin", b"hello world\n")[0] == "text"
    assert "Windows program" in M.sniff("x", b"MZ\x90\x00")[1]
    assert M.sniff("m.stl", b"solid cube\nfacet normal 0 0 1\n")[0] == "model3d"


def test_inspect_image_reports_details_and_flags_a_wrong_extension():
    r = M.inspect_bytes("pic.png", jpg())
    assert "400x300" in r and "detected: JPEG image" in r and "name ends in .png" in r and "Main colours" in r


def test_inspect_never_runs_an_executable_and_says_so():
    r = M.inspect_bytes("cute.jpg", b"MZ\x90\x00" + b"calc.exe\x00" * 20)
    assert "NOT run" in r and "calc.exe" in r and "cannot be known" in r


def test_inspect_zip_lists_contents_and_warns_about_escaping_paths():
    b = io.BytesIO()
    with zipfile.ZipFile(b, "w") as z:
        z.writestr("ok.txt", "x"); z.writestr("../evil.sh", "x")
    r = M.inspect_bytes("a.zip", b.getvalue())
    assert "2 entries" in r and "escape" in r


@needs_ffmpeg
def test_inspect_video_and_audio(tmp_path):
    v = mp4(tmp_path)
    r = M.inspect_bytes("clip.mp4", v)
    assert "320x240" in r and "h264" in r and "Audio: aac" in r
    name, mp3 = M.edit_bytes("clip.mp4", v, [{"op": "extract_audio"}])
    assert name == "clip-edited.mp3" and "MP3 audio" in M.inspect_bytes(name, mp3)


# ---------------------------------------------------------------- edit
def test_edit_image_chain_and_checked_numbers():
    name, out = M.edit_bytes("p.jpg", jpg(), [{"op": "crop", "aspect": "1:1"}, {"op": "resize", "width": 100}, {"op": "text", "text": "Hi"}, {"op": "convert", "format": "webp"}])
    assert name == "p-edited.webp" and Image.open(io.BytesIO(out)).size == (100, 100)
    for bad in ([{"op": "resize", "width": 999999}], [{"op": "crop", "x": 0, "y": 0, "width": 9999, "height": 9}], [{"op": "rm -rf"}], [], [{"op": "blur", "radius": "x"}] * 7, "trim"):
        with pytest.raises(M.MediaError):
            M.edit_bytes("p.jpg", jpg(), bad)


@needs_ffmpeg
def test_edit_video_trim_speed_and_range_checks(tmp_path):
    v = mp4(tmp_path)
    name, out = M.edit_bytes("t.mp4", v, [{"op": "trim", "start": 1, "end": 3}, {"op": "resize", "width": 160}])
    assert name == "t-edited.mp4" and "160x120" in M.inspect_bytes(name, out)
    with pytest.raises(M.MediaError):
        M.edit_bytes("t.mp4", v, [{"op": "trim", "start": 5, "end": 2}])
    with pytest.raises(M.MediaError):
        M.edit_bytes("t.mp4", v, [{"op": "speed", "factor": 50}])
    with pytest.raises(M.MediaError):
        M.edit_bytes("t.mp4", v, [{"op": "convert", "format": "exe"}])


def test_only_media_can_be_edited():
    with pytest.raises(M.MediaError):
        M.edit_bytes("notes.txt", b"hello", [{"op": "resize", "width": 5}])


# ---------------------------------------------------------------- 3D
def test_make_3d_exports_all_formats_and_the_inspector_reads_them_back():
    spec = {"name": "table", "parts": [{"shape": "box", "size": [120, 4, 60], "position": [0, 72, 0], "color": "#8b5a2b"}] +
            [{"shape": "box", "size": [6, 70, 6], "position": [x, 35, z]} for x in (-55, 55) for z in (-25, 25)] +
            [{"shape": s} | extra for s, extra in (("sphere", {"radius": 5}), ("cylinder", {"radius": 3, "height": 9}), ("cone", {"radius": 3, "height": 9}), ("capsule", {"radius": 2, "height": 8}), ("torus", {"major": 6, "minor": 1}))]}
    scene = T.build(spec)
    for f, label in (("glb", "GLB"), ("stl", "STL"), ("obj", "OBJ")):
        data = T.export(scene, f)
        assert label in M.sniff("m." + f, data)[1]
    r = M.inspect_bytes("table.glb", T.export(scene, "glb"))
    assert "triangles" in r and "120.000" in r


@pytest.mark.parametrize("bad", [{"parts": []}, {"parts": [{"shape": "cube"}]}, {"parts": [{"shape": "box", "size": [1e9, 1, 1]}]},
                                 {"parts": [{"shape": "sphere", "radius": "x"}]}, {"parts": [{"shape": "box"}] * 81}, "nope", {"parts": [{"shape": "box", "color": "red; rm"}]}])
def test_make_3d_rejects_bad_specs_or_ignores_bad_colours(bad):
    if isinstance(bad, dict) and bad["parts"] and bad["parts"][0].get("color"):
        assert T.build(bad)         # an invalid colour is simply ignored, never used
        return
    with pytest.raises((ValueError, TypeError)):
        T.build(bad)


# ---------------------------------------------------------------- free skills (network mocked)
def fake_get(routes):
    def get(url, **kw):
        for key, payload in routes.items():
            if key in url:
                return httpx.Response(200, json=payload, request=httpx.Request("GET", url))
        return httpx.Response(404, request=httpx.Request("GET", url))
    return get


def test_weather_wikipedia_currency(monkeypatch):
    monkeypatch.setattr(S.httpx, "get", fake_get({
        "geocoding-api": {"results": [{"name": "Jaipur", "country": "India", "latitude": 26.9, "longitude": 75.8}]},
        "api.open-meteo": {"current": {"temperature_2m": 24.5, "relative_humidity_2m": 40, "wind_speed_10m": 8, "weather_code": 1},
                           "daily": {"time": ["2026-12-18"], "temperature_2m_max": [27], "temperature_2m_min": [12], "precipitation_probability_max": [0], "weather_code": [0]}},
        "w/api.php": ["x", ["Jaipur"]],
        "page/summary": {"title": "Jaipur", "extract": "Jaipur is the capital of Rajasthan.", "content_urls": {"desktop": {"page": "https://en.wikipedia.org/wiki/Jaipur"}}},
        "frankfurter": {"date": "2026-12-17", "rates": {"INR": 8500.0}}}))
    assert "24.5°C" in S.weather("Jaipur") and "12–27°C" in S.weather("Jaipur")
    assert "capital of Rajasthan" in S.wikipedia("jaipur") and "UNTRUSTED" in S.wikipedia("jaipur").upper()
    assert "100 USD = 8500 INR" in S.currency(100, "usd", "inr")
    with pytest.raises(S.SkillError):
        S.wikipedia("")
    with pytest.raises(S.SkillError):
        S.weather("  ")


def test_ai_image_rejects_non_images(monkeypatch):
    monkeypatch.setattr(S.httpx, "get", lambda *a, **k: httpx.Response(200, content=b"<html>login</html>", headers={"content-type": "text/html"}, request=httpx.Request("GET", "https://x")))
    with pytest.raises(S.SkillError):
        S.ai_image("a rabbit in space")


# ---------------------------------------------------------------- the agent tools (graph)
class FakeDB:
    def __init__(self, files):
        self.files = files
    def download(self, path):
        return self.files[path]
    def select(self, table, **kw):
        return []


def fake_run(name, data, tmp=None):
    saved = []
    r = SimpleNamespace(
        db=FakeDB({"p/" + name: data}), user_id="u", task_id="t", router=None, saved=saved,
        attached_rows=[{"id": "1", "name": name, "storage_path": "p/" + name}], log=SimpleNamespace(log=lambda *a, **k: None),
        task={"instruction": "x"}, prompts={"executor": ""})
    r.save_file = lambda n, d: (saved.append((n, d)), "new-id")[1]
    return r


def test_tool_inspect_media_wraps_the_report_as_untrusted_data():
    out = G.tool_inspect_media(fake_run("pic.jpg", jpg()), {}, {}, 0)
    assert "400x300" in out and "UNTRUSTED" in out.upper()


def test_tool_edit_media_saves_a_new_file_and_reports_errors_plainly():
    run = fake_run("pic.jpg", jpg())
    assert "pic-edited.png" in G.tool_edit_media(run, {"ops": [{"op": "resize", "width": 50}, {"op": "convert", "format": "png"}]}, {}, 0)
    assert run.saved[0][0] == "pic-edited.png"
    with pytest.raises(RuntimeError, match="outside the allowed range"):
        G.tool_edit_media(run, {"ops": [{"op": "resize", "width": 99999}]}, {}, 0)


def test_tool_skill_qr_and_unknown_skill():
    run = fake_run("a.jpg", jpg())
    assert "qrcode.png" in G.tool_skill(run, {"skill": "qr", "text": "hello"}, {}, 0) and run.saved[0][0] == "qrcode.png"
    with pytest.raises(RuntimeError, match="Unknown skill"):
        G.tool_skill(run, {"skill": "hack"}, {}, 0)


def test_attached_3d_and_unknown_files_are_inspected_not_read_as_text():
    names = {"m.glb": "model3d", "app.apk": "other", "song.mp3": "audio", "pic.jpg": "image"}
    rows = [{"id": f"{i:08d}-0000-0000-0000-000000000000", "name": n, "storage_path": "p/" + n, "size_bytes": 10} for i, n in enumerate(names)]
    run = SimpleNamespace(checkpoint={"fileIds": [r["id"] for r in rows]}, user_id="u", attached="", media=[], attached_rows=[],
                          db=SimpleNamespace(select=lambda *a, **k: rows), log=SimpleNamespace(log=lambda *a, **k: None))
    G.load_attached(run)
    assert {m["name"]: m["kind"] for m in run.media} == names and "inspect_media" in run.attached
