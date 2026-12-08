"""The whole build: catalogue, stamped pages, and the offline and secret checks."""

import contextlib
import io
import json
import re
import shutil
import sys
import tempfile
import threading
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "builder"))
sys.path.insert(0, str(ROOT / "tools"))

import build_catalog  # noqa: E402
import mock_gitlab  # noqa: E402
from oetube import site  # noqa: E402


def run_build(argv, env=None):
    """Run the builder in-process. Returns (exit code, stdout, stderr)."""
    out, err = io.StringIO(), io.StringIO()
    with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
        code = build_catalog.main(argv, dict(env or {}))
    return code, out.getvalue(), err.getvalue()


def csp_of(page: Path) -> str:
    match = re.search(r'http-equiv="Content-Security-Policy" content="([^"]*)"', page.read_text("utf-8"))
    return match.group(1) if match else ""


class BuildCase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix="oetube-test-")
        self.tmp = Path(self._tmp.name)
        self.out = self.tmp / "public"

    def tearDown(self):
        self._tmp.cleanup()

    def args(self, *extra):
        return ["--out", str(self.out), "--cache-dir", str(self.tmp / "cache")] + list(extra)


class DemoBuild(BuildCase):
    def test_demo_site_is_complete_and_self_contained(self):
        code, out, err = run_build(self.args("--demo"))
        self.assertEqual(code, 0, err)
        self.assertIn("15 videos (12 GitLab, 3 Confluence)", out)

        catalogue = json.loads((self.out / "catalog.json").read_text("utf-8"))
        self.assertEqual(catalogue["version"], 1)
        self.assertEqual(len(catalogue["videos"]), 15)
        ids = [video["id"] for video in catalogue["videos"]]
        self.assertEqual(len(ids), len(set(ids)))
        known = {cat["id"] for cat in catalogue["categories"]}
        dates = [video["date"] or "" for video in catalogue["videos"]]
        self.assertEqual(dates, sorted(dates, reverse=True), "newest first")
        for video in catalogue["videos"]:
            self.assertTrue(video["title"])
            self.assertTrue(set(video["categories"]) <= known, video["id"])
            self.assertEqual(video["media"]["type"], "file")
            self.assertTrue((self.out / video["media"]["url"]).is_file())
            if video["thumb"]:
                self.assertTrue((self.out / video["thumb"]).is_file())

        for page in ("index.html", "probe.html"):
            text = (self.out / page).read_text("utf-8")
            self.assertEqual(text.count("DEMO — SAMPLE DATA ONLY"), 2, page)
            policy = csp_of(self.out / page)
            self.assertIn("default-src 'none'", policy)
            self.assertIn("script-src 'self'", policy)
            self.assertNotIn("unsafe", policy)
            self.assertNotIn("http", policy, "a demo build may load from nowhere but itself")

    def test_layers_apply_in_order(self):
        code, _, err = run_build(self.args("--demo"))
        self.assertEqual(code, 0, err)
        videos = {v["id"]: v for v in json.loads((self.out / "catalog.json").read_text("utf-8"))["videos"]}
        # File name only: title and date come from the name.
        bare = videos["gl:2026-11-14_lightning-demos-november.webm"]
        self.assertEqual(bare["date"], "2026-11-14")
        self.assertEqual(bare["categories"], ["uncategorised"])
        # Sidecar next to the video.
        sidecar = videos["gl:agents/2026-11-24_triage-agent-tool-use.webm"]
        self.assertEqual(sidecar["title"], "Building a triage agent with tool use")
        self.assertEqual(sidecar["models"], ["Atlas-7"])
        # A central override in the OETube project wins over the sidecar for
        # the fields it sets, and leaves the rest alone.
        overridden = videos["gl:multimodal/reading-architecture-diagrams.webm"]
        self.assertEqual(overridden["categories"], ["multimodal", "demos-and-showcases"])
        self.assertEqual(overridden["tags"], ["vision", "diagrams", "documents", "architecture"])
        self.assertEqual(overridden["title"], "Reading diagrams: multimodal models on architecture docs")
        self.assertEqual(overridden["models"], ["Vega Vision"])

    def test_output_directory_is_checked(self):
        code, _, err = run_build(["--demo", "--out", str(ROOT / "site")])
        self.assertEqual(code, 1)
        self.assertIn("--out must not be", err)


class Settings(BuildCase):
    ENV = {
        "OETUBE_GITLAB_URL": "https://gitlab.corp.example/",
        "OETUBE_VIDEOS_PROJECT": "/ai/videos/",
        "OETUBE_OAUTH_APP_ID": "0123456789abcdef",
        "OETUBE_CONFLUENCE_URL": "https://wiki.corp.example/confluence",
        "OETUBE_EXTRA_MEDIA_HOSTS": "https://objects.corp.example",
        "OETUBE_BANNER_TEXT_TOP": "TOP <b>&</b> \"quoted\"",
        "OETUBE_BANNER_TEXT_BOTTOM": "BOTTOM",
        "OETUBE_DEFAULT_THEME": "geocities",
        "OETUBE_MEDIA_DELIVERY": "header-proxy",
        "CI_JOB_TOKEN": "job-token-0123456789",
        "OETUBE_CONFLUENCE_TOKEN": "confluence-token-0123456789",
    }

    def build(self, **changes):
        env = dict(self.ENV)
        env.update(changes)
        argv = self.args("--videos-dir", str(ROOT / "mock" / "videos"), "--confluence-fixture", str(ROOT / "mock" / "confluence"),
                         "--content", str(ROOT / "mock" / "content"))
        return run_build(argv, env)

    def test_settings_reach_the_site_and_secrets_do_not(self):
        code, _, err = self.build()
        self.assertEqual(code, 0, err)
        config = json.loads((self.out / "config.json").read_text("utf-8"))
        self.assertEqual(config["gitlab"]["url"], "https://gitlab.corp.example")
        self.assertEqual(config["gitlab"]["project"], "ai/videos")
        self.assertEqual(config["gitlab"]["delivery"], "header-proxy")
        self.assertEqual(config["confluence"]["url"], "https://wiki.corp.example/confluence")

        page = (self.out / "index.html").read_text("utf-8")
        self.assertIn('data-default-theme="geocities"', page)
        self.assertIn("TOP &lt;b&gt;&amp;&lt;/b&gt;", page)
        self.assertNotIn("<b>&</b>", page)
        self.assertIn("BOTTOM", page)

        policy = csp_of(self.out / "index.html")
        self.assertIn("media-src 'self' blob: https://gitlab.corp.example https://wiki.corp.example https://objects.corp.example", policy)
        self.assertIn("connect-src 'self' https://gitlab.corp.example;", policy)

        everything = b"".join(path.read_bytes() for path in self.out.rglob("*") if path.is_file())
        self.assertNotIn(b"job-token-0123456789", everything)
        self.assertNotIn(b"confluence-token-0123456789", everything)

        catalogue = json.loads((self.out / "catalog.json").read_text("utf-8"))
        kinds = {video["media"]["type"] for video in catalogue["videos"]}
        self.assertEqual(kinds, {"gitlab", "confluence"})
        self.assertFalse((self.out / "media").exists(), "videos are not copied into a real site")

    def test_bad_values_fail_the_build(self):
        code, _, err = self.build(OETUBE_MEDIA_DELIVERY="carrier-pigeon")
        self.assertEqual(code, 1)
        self.assertIn("OETUBE_MEDIA_DELIVERY must be one of", err)
        code, _, err = self.build(OETUBE_EXTRA_MEDIA_HOSTS="objects.corp.example/path")
        self.assertEqual(code, 1)
        self.assertIn("OETUBE_EXTRA_MEDIA_HOSTS", err)

    def test_missing_sign_in_settings_warn_and_strict_mode_fails(self):
        code, out, _ = self.build(OETUBE_OAUTH_APP_ID="")
        self.assertEqual(code, 0)
        self.assertIn("OETUBE_OAUTH_APP_ID is not set", out)
        code, _, err = self.build(OETUBE_OAUTH_APP_ID="", OETUBE_STRICT="1")
        self.assertEqual(code, 2)
        self.assertIn("strict", err)


class Checks(BuildCase):
    def site_copy(self):
        copy = self.tmp / "site"
        shutil.copytree(str(ROOT / "site"), str(copy))
        return copy

    def test_reference_to_an_outside_host_fails_the_build(self):
        copy = self.site_copy()
        with (copy / "js" / "app.js").open("a", encoding="utf-8") as handle:
            handle.write("\nimport 'https://cdn.jsdelivr.net/npm/left-pad/index.js';\n")
        (copy / "css" / "extra.css").write_text("@import url(//fonts.googleapis.com/css?family=Inter);\n", "utf-8")
        code, _, err = run_build(self.args("--demo", "--site", str(copy)))
        self.assertEqual(code, 1)
        self.assertIn("offline check: js/app.js", err)
        self.assertIn("cdn.jsdelivr.net", err)
        self.assertIn("fonts.googleapis.com", err)

    def test_shipped_site_has_no_outside_references(self):
        self.assertEqual(site.offline_violations(ROOT / "site", []), [])

    def test_configured_hosts_are_allowed(self):
        folder = self.tmp / "s"
        folder.mkdir()
        (folder / "a.js").write_text("fetch('https://git.intranet.lan:8443/api/v4');\n// see http://www.w3.org/2000/svg\n", "utf-8")
        self.assertEqual(site.offline_violations(folder, ["https://git.intranet.lan:8443"]), [])
        self.assertEqual(site.offline_violations(folder, []), ["a.js:1 refers to git.intranet.lan:8443"])
        (folder / "b.css").write_text("@import 'https://example.com/x.css';\n", "utf-8")
        self.assertEqual(len(site.offline_violations(folder, ["https://git.intranet.lan:8443"])), 1)

    def test_secret_in_output_is_reported(self):
        folder = self.tmp / "s"
        folder.mkdir()
        (folder / "config.json").write_text('{"oops": "confluence-token-0123456789"}', "utf-8")
        leaks = site.secret_leaks(folder, {"OETUBE_CONFLUENCE_TOKEN": "confluence-token-0123456789", "CI_JOB_TOKEN": ""})
        self.assertEqual(leaks, ["config.json contains the value of OETUBE_CONFLUENCE_TOKEN"])

    def test_page_without_banner_fails_the_build(self):
        copy = self.site_copy()
        (copy / "extra.html").write_text("<!DOCTYPE html><html><head></head><body>no banner here</body></html>", "utf-8")
        code, _, err = run_build(self.args("--demo", "--site", str(copy)))
        self.assertEqual(code, 1)
        self.assertIn("extra.html", err)


class ConfluenceOverHttp(BuildCase):
    """The builder's real Confluence client, against the mock server."""

    TOKEN = "confluence-token-0123456789"

    def setUp(self):
        super().setUp()
        options = mock_gitlab.parse_args([
            "--port", "0", "--confluence", str(ROOT / "mock" / "confluence"), "--confluence-token", self.TOKEN,
        ])
        self.server = mock_gitlab.make_server(options)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d/confluence" % self.server.server_address[1]

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()
        super().tearDown()

    def build(self, **changes):
        env = {"OETUBE_CONFLUENCE_URL": self.base, "OETUBE_CONFLUENCE_PAGE_IDS": "98765", "OETUBE_CONFLUENCE_TOKEN": self.TOKEN}
        env.update(changes)
        return run_build(self.args("--content", str(ROOT / "mock" / "content")), env)

    def test_page_attachments_become_videos(self):
        code, out, err = self.build()
        self.assertEqual(code, 0, err)
        self.assertIn("3 videos (0 GitLab, 3 Confluence)", out)
        videos = json.loads((self.out / "catalog.json").read_text("utf-8"))["videos"]
        for video in videos:
            self.assertEqual(video["media"]["type"], "confluence")
            self.assertTrue(video["media"]["download"].startswith("/download/attachments/98765/"))
        self.assertEqual(sum(1 for video in videos if video["thumb"]), 2)
        self.assertIn("media-src 'self' blob: http://127.0.0.1:%d" % self.server.server_address[1], csp_of(self.out / "index.html"))

    def test_refused_token_leaves_confluence_out_unless_required(self):
        code, out, _ = self.build(OETUBE_CONFLUENCE_TOKEN="wrong-token-0123456789")
        self.assertEqual(code, 0)
        self.assertIn("HTTP 401", out)
        self.assertIn("left out of this build", out)
        code, _, err = self.build(OETUBE_CONFLUENCE_TOKEN="wrong-token-0123456789", OETUBE_CONFLUENCE_REQUIRED="1")
        self.assertEqual(code, 1)
        self.assertIn("HTTP 401", err)


if __name__ == "__main__":
    unittest.main()
