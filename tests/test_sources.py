"""Reading the videos project (directory and git) and Confluence."""

import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "builder"))

import fetch_videos  # noqa: E402
from oetube import source_confluence, source_repo  # noqa: E402


def git(cwd, *args, date=None):
    env = dict(os.environ)
    env.update({"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
                "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"})
    if date:
        env["GIT_AUTHOR_DATE"] = date
        env["GIT_COMMITTER_DATE"] = date
    subprocess.run(["git", "-C", str(cwd)] + list(args), check=True, env=env,
                   stdout=subprocess.PIPE, stderr=subprocess.PIPE)


class DirectorySource(unittest.TestCase):
    def test_bundled_sample_project(self):
        listing = source_repo.scan(ROOT / "mock" / "videos")
        self.assertEqual(listing.kind, "dir")
        records = {r["path"]: r for r in source_repo.collect_videos(listing)}
        self.assertEqual(len(records), 12)
        with_sidecar = records["agents/2026-11-24_triage-agent-tool-use.webm"]
        self.assertIn("Building a triage agent", with_sidecar["sidecar_text"])
        self.assertTrue(with_sidecar["thumb"].path.endswith(".jpg"))
        self.assertEqual(with_sidecar["sidecar"].path, "agents/2026-11-24_triage-agent-tool-use.md")
        self.assertEqual(with_sidecar["transcript"].path, "agents/2026-11-24_triage-agent-tool-use.transcript.md")
        bare = records["2026-11-14_lightning-demos-november.webm"]
        self.assertIsNone(bare["sidecar"])
        self.assertIsNone(bare["thumb"])
        self.assertIsNone(bare["transcript"])
        self.assertNotIn("README.md", records)
        self.assertEqual(sum(1 for r in records.values() if r["transcript"]), 3)

    def test_subdir_and_name_matching(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "a").mkdir()
            (root / "b").mkdir()
            (root / ".hidden").mkdir()
            (root / "a" / "Demo.MP4").write_bytes(b"x" * 10)
            (root / "a" / "demo.md").write_text("---\ntitle: T\n---\n", "utf-8")
            (root / "a" / "Demo.MP4.png").write_bytes(b"png")
            (root / "a" / "demo.transcript.md").write_text("00:00 Hello\n", "utf-8")
            (root / "b" / "other.webm").write_bytes(b"y")
            (root / "b" / "other.webm.transcript.md").write_text("Words\n", "utf-8")
            (root / ".hidden" / "secret.mp4").write_bytes(b"z")
            records = source_repo.collect_videos(source_repo.scan(root))
            self.assertEqual([r["path"] for r in records], ["a/Demo.MP4", "b/other.webm"])
            self.assertEqual(records[0]["sidecar"].path, "a/demo.md")
            self.assertEqual(records[0]["thumb"].path, "a/Demo.MP4.png")
            # A transcript is matched by name, whatever the letter case, and
            # is never mistaken for the details file.
            self.assertEqual(records[0]["transcript"].path, "a/demo.transcript.md")
            self.assertEqual(records[1]["transcript"].path, "b/other.webm.transcript.md")
            self.assertIsNone(records[1]["sidecar"])
            only_b = source_repo.collect_videos(source_repo.scan(root, "b/"))
            self.assertEqual([r["path"] for r in only_b], ["b/other.webm"])

    def test_lfs_pointer_is_recognised(self):
        with tempfile.TemporaryDirectory() as tmp:
            pointer = Path(tmp) / "demo.mp4"
            pointer.write_bytes(source_repo.LFS_POINTER_PREFIX + b"host/spec/v1\noid sha256:abc\nsize 123456\n")
            fields = source_repo.read_lfs_pointer(pointer)
            self.assertEqual(fields["size"], "123456")
            real = Path(tmp) / "real.mp4"
            real.write_bytes(b"\x00" * 2048)
            self.assertIsNone(source_repo.read_lfs_pointer(real))


class GitSource(unittest.TestCase):
    """fetch_videos.py makes a blobless, sparse clone; the scan must still see every video."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.base = Path(self.tmp.name)
        self.src = self.base / "src"
        self.src.mkdir()
        git(self.src, "init", "-q", "-b", "main")
        git(self.src, "config", "uploadpack.allowFilter", "true")
        git(self.src, "config", "uploadpack.allowAnySHA1InWant", "true")
        (self.src / "talks").mkdir()
        (self.src / "talks" / "demo.mp4").write_bytes(os.urandom(300 * 1024))
        (self.src / "talks" / "demo.md").write_text("---\ntitle: Demo talk\n---\nBody\n", "utf-8")
        (self.src / "talks" / "demo.jpg").write_bytes(b"\xff\xd8jpeg")
        (self.src / "talks" / "demo.transcript.md").write_text("00:00 Welcome\n", "utf-8")
        git(self.src, "add", "-A")
        git(self.src, "commit", "-q", "-m", "first", date="2026-03-04T10:00:00+00:00")
        (self.src / "late.webm").write_bytes(os.urandom(200 * 1024))
        git(self.src, "add", "-A")
        git(self.src, "commit", "-q", "-m", "second", date="2026-05-06T10:00:00+00:00")

    def test_blobless_sparse_clone_lists_videos_without_downloading_them(self):
        previous = Path.cwd()
        os.chdir(str(self.base))
        self.addCleanup(os.chdir, str(previous))
        dest = self.base / "work" / "videos"
        dest.parent.mkdir()
        fetch_videos.fetch(dest, {"OETUBE_VIDEOS_REPO_URL": "file://" + str(self.src), "PATH": os.environ["PATH"]})

        self.assertTrue((dest / "talks" / "demo.md").is_file())
        self.assertTrue((dest / "talks" / "demo.jpg").is_file())
        self.assertTrue((dest / "talks" / "demo.transcript.md").is_file())
        self.assertFalse((dest / "talks" / "demo.mp4").exists())
        self.assertFalse((dest / "late.webm").exists())

        listing = source_repo.scan(dest)
        self.assertEqual(listing.kind, "git")
        self.assertEqual(listing.ref, "main")
        records = {r["path"]: r for r in source_repo.collect_videos(listing)}
        self.assertEqual(sorted(records), ["late.webm", "talks/demo.mp4"])
        self.assertEqual(records["talks/demo.mp4"]["date"], "2026-03-04")
        self.assertEqual(records["late.webm"]["date"], "2026-05-06")
        self.assertIn("Demo talk", records["talks/demo.mp4"]["sidecar_text"])
        self.assertEqual(records["talks/demo.mp4"]["thumb"].path, "talks/demo.jpg")
        self.assertEqual(records["talks/demo.mp4"]["transcript"].path, "talks/demo.transcript.md")
        self.assertIsNone(records["late.webm"]["transcript"])

        missing = subprocess.run(
            ["git", "-C", str(dest), "rev-list", "--objects", "--missing=print", "HEAD"],
            stdout=subprocess.PIPE, check=True,
        ).stdout.decode()
        video_blob = records["talks/demo.mp4"]["file"].blob
        self.assertIn("?" + video_blob, missing, "the video blob should not have been downloaded")

    def test_clone_url_uses_job_token_and_hides_it(self):
        url, shown, secrets = fetch_videos.clone_url({
            "CI_SERVER_URL": "https://gitlab.example/gl", "OETUBE_VIDEOS_PROJECT": "/group/videos/",
            "CI_JOB_TOKEN": "job-token-123",
        })
        self.assertEqual(url, "https://gitlab-ci-token:job-token-123@gitlab.example/gl/group/videos.git")
        self.assertEqual(shown, "https://gitlab.example/gl/group/videos.git")
        self.assertIn("job-token-123", secrets)
        url, _, _ = fetch_videos.clone_url({
            "OETUBE_GITLAB_URL": "https://gitlab.example", "OETUBE_VIDEOS_PROJECT": "g/v",
            "OETUBE_VIDEOS_TOKEN": "p@ss/word", "CI_JOB_TOKEN": "unused",
        })
        self.assertEqual(url, "https://oauth2:p%40ss%2Fword@gitlab.example/g/v.git")
        with self.assertRaises(SystemExit):
            fetch_videos.clone_url({"CI_SERVER_URL": "https://gitlab.example"})


class Confluence(unittest.TestCase):
    FIXTURE = ROOT / "mock" / "confluence"

    def test_table_parsing(self):
        html = (
            "<p>Intro</p><table><tbody><tr><td>Name</td><td>Owner</td></tr><tr><td>x</td><td>y</td></tr></tbody></table>"
            "<table><tbody>"
            "<tr><th>Video</th><th>Title</th><th>Tags</th><th>Date</th><th>Unrelated</th></tr>"
            '<tr><td><ac:structured-macro ac:name="view-file"><ac:parameter ac:name="name">'
            '<ri:attachment ri:filename="a b.mp4" /></ac:parameter></ac:structured-macro></td>'
            "<td>Title &amp; more</td><td><p>one</p><p>two</p></td><td>2026-01-02</td><td>zzz</td></tr>"
            "<tr><td></td><td>No video named</td><td></td><td></td><td></td></tr>"
            "</tbody></table>"
        )
        rows = source_confluence.parse_video_table(html)
        self.assertEqual(rows, [{"video": "a b.mp4", "title": "Title & more", "tags": ["one", "two"], "date": "2026-01-02"}])

    def test_collect_from_saved_responses(self):
        client = source_confluence.Client(fixture_dir=self.FIXTURE)
        records = source_confluence.collect(client, ["98765"])
        by_name = {r["filename"]: r for r in records if "filename" in r}
        self.assertEqual(sorted(by_name), [
            "ai-guild-quarterly-update.webm", "model-gateway-onboarding.webm", "whiteboard-session-embeddings.webm",
        ])
        update = by_name["ai-guild-quarterly-update.webm"]
        self.assertEqual(update["table"]["title"], "AI guild quarterly update")
        self.assertEqual(update["table"]["tags"], ["guild", "update"])
        self.assertEqual(update["table"]["date"], "2026-11-27")
        self.assertEqual(update["thumb_filename"], "ai-guild-quarterly-update.jpg")
        self.assertEqual(update["download"], "/download/attachments/98765/ai-guild-quarterly-update.webm?api=v2")
        loose = by_name["whiteboard-session-embeddings.webm"]
        self.assertEqual(loose["table"], {})
        self.assertEqual(loose["labels"], ["embeddings", "whiteboard"])
        self.assertEqual(loose["date"], "2026-05-19")

    def test_bad_page_id_and_missing_fixture(self):
        client = source_confluence.Client(fixture_dir=self.FIXTURE)
        with self.assertRaises(source_confluence.ConfluenceError):
            source_confluence.collect(client, ["../../etc"])
        with self.assertRaises(source_confluence.ConfluenceError):
            source_confluence.collect(client, ["11111"])

    def test_token_is_not_followed_to_another_site(self):
        handler = source_confluence._SameOriginRedirects("https://confluence.example")
        with self.assertRaises(source_confluence.ConfluenceError):
            handler.redirect_request(None, None, 302, "Found", {}, "https://sso.example/login")

    def test_download_path_is_encoded(self):
        self.assertEqual(
            source_confluence.canonical_download("12", "a b&c.mp4"),
            "/download/attachments/12/a%20b%26c.mp4?api=v2",
        )


if __name__ == "__main__":
    unittest.main()
