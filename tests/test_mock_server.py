"""The stand-in GitLab used for local demos must behave like the real thing
where it matters: PKCE is enforced, tokens are required, ranges are honoured
and paths cannot climb out of the videos folder."""

import json
import sys
import threading
import unittest
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import mock_gitlab  # noqa: E402

REDIRECT = "http://127.0.0.1:1/site/"
VIDEO = "agents/2026-11-24_triage-agent-tool-use.webm"


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class MockGitLab(unittest.TestCase):
    def setUp(self):
        options = mock_gitlab.parse_args(["--port", "0", "--videos", str(ROOT / "mock" / "videos"), "--auto-approve", "--redirect", REDIRECT])
        self.server = mock_gitlab.make_server(options)
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.base = "http://127.0.0.1:%d" % self.server.server_address[1]
        self.opener = urllib.request.build_opener(NoRedirect)

    def tearDown(self):
        self.server.shutdown()
        self.server.server_close()

    def request(self, path, data=None, headers=None):
        body = urllib.parse.urlencode(data).encode() if data is not None else None
        request = urllib.request.Request(self.base + path, data=body, headers=headers or {})
        try:
            with self.opener.open(request, timeout=10) as response:
                return response.status, dict(response.headers), response.read()
        except urllib.error.HTTPError as error:
            return error.code, dict(error.headers), error.read()

    def authorize(self, verifier="v" * 50, redirect=REDIRECT):
        query = urllib.parse.urlencode({
            "client_id": "mock-app-id", "redirect_uri": redirect, "response_type": "code", "state": "s1",
            "scope": "read_repository", "code_challenge": mock_gitlab.challenge_for(verifier), "code_challenge_method": "S256",
        })
        return self.request("/oauth/authorize?" + query)

    def token(self, verifier="v" * 50):
        status, headers, _ = self.authorize(verifier)
        self.assertEqual(status, 302)
        returned = urllib.parse.parse_qs(urllib.parse.urlsplit(headers["Location"]).query)
        self.assertEqual(returned["state"], ["s1"])
        return returned["code"][0]

    def exchange(self, code, verifier):
        status, _, body = self.request("/oauth/token", {
            "grant_type": "authorization_code", "client_id": "mock-app-id", "code": code,
            "redirect_uri": REDIRECT, "code_verifier": verifier,
        })
        return status, json.loads(body)

    def raw(self, path, headers=None, query=""):
        return self.request("/api/v4/projects/%s/repository/files/%s/raw?ref=HEAD&lfs=true%s" % (
            urllib.parse.quote("demo/videos", safe=""), urllib.parse.quote(path, safe=""), query), headers=headers)

    def test_sign_in_needs_the_right_redirect_and_verifier(self):
        status, _, _ = self.authorize(redirect="http://127.0.0.1:1/elsewhere/")
        self.assertEqual(status, 400)
        status, payload = self.exchange(self.token(), "wrong" * 10)
        self.assertEqual((status, payload["error"]), (400, "invalid_grant"))
        code = self.token()
        status, payload = self.exchange(code, "v" * 50)
        self.assertEqual(status, 200)
        self.assertTrue(payload["access_token"] and payload["refresh_token"])
        status, _ = self.exchange(code, "v" * 50)
        self.assertEqual(status, 400, "a code works once")

    def test_files_need_a_token_and_honour_ranges(self):
        self.assertEqual(self.raw(VIDEO)[0], 401)
        _, payload = self.exchange(self.token(), "v" * 50)
        bearer = {"Authorization": "Bearer " + payload["access_token"]}
        status, headers, body = self.raw(VIDEO, bearer)
        size = (ROOT / "mock" / "videos" / VIDEO).stat().st_size
        self.assertEqual((status, len(body)), (200, size))
        self.assertEqual(headers["Access-Control-Allow-Origin"], "*")
        status, headers, body = self.raw(VIDEO, dict(bearer, Range="bytes=100-199"))
        self.assertEqual((status, len(body), headers["Content-Range"]), (206, 100, "bytes 100-199/%d" % size))
        status, _, body = self.raw(VIDEO, query="&access_token=" + payload["access_token"])
        self.assertEqual((status, len(body)), (200, size))
        self.assertEqual(self.raw(VIDEO, dict(bearer, Range="bytes=%d-" % size))[0], 416)

    def test_paths_cannot_leave_the_videos_folder(self):
        _, payload = self.exchange(self.token(), "v" * 50)
        bearer = {"Authorization": "Bearer " + payload["access_token"]}
        for path in ("../confluence/content-98765.json", "agents/../../../README.md", "/etc/hostname", "agents//x"):
            self.assertEqual(self.raw(path, bearer)[0], 404, path)

    def test_refresh_rotates_tokens(self):
        _, first = self.exchange(self.token(), "v" * 50)
        form = {"grant_type": "refresh_token", "client_id": "mock-app-id", "refresh_token": first["refresh_token"]}
        status, _, body = self.request("/oauth/token", form)
        self.assertEqual(status, 200)
        self.assertNotEqual(json.loads(body)["access_token"], first["access_token"])
        self.assertEqual(self.request("/oauth/token", form)[0], 400, "a refresh token works once")


if __name__ == "__main__":
    unittest.main()
