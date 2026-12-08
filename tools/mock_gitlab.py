#!/usr/bin/env python3
"""A stand-in for GitLab and Confluence, for trying OETube on one machine.

It imitates just the parts OETube talks to:

  GitLab      /oauth/authorize, /oauth/token (authorization code + PKCE and
              refresh), /oauth/revoke, and the raw-file API
              /api/v4/projects/<id>/repository/files/<path>/raw
  Confluence  /confluence/rest/api/content/<id>[/child/attachment],
              /confluence/download/attachments/<id>/<file>

Nothing here is a security boundary. It listens on 127.0.0.1 only and is
meant for local demos and the tests in tests/e2e.

    python3 tools/mock_gitlab.py --port 8090 --videos mock/videos --confluence mock/confluence

Then build the site against it (see docs/DEVELOPING.md).
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html
import json
import mimetypes
import os
import re
import secrets
import sys
import threading
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Dict, Optional, Tuple

CHUNK = 256 * 1024
RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")
RAW_RE = re.compile(r"^/api/v4/projects/([^/]+)/repository/files/([^/]+)/raw$")

mimetypes.add_type("video/webm", ".webm")
mimetypes.add_type("video/mp4", ".mp4")


class State:
    """Everything the mock remembers, shared by all requests."""

    def __init__(self, options: argparse.Namespace):
        self.options = options
        self.lock = threading.Lock()
        self.requests: Dict[str, Dict[str, str]] = {}  # pending consent screens
        self.codes: Dict[str, Dict[str, str]] = {}
        self.access: Dict[str, float] = {}  # token -> expiry (epoch seconds)
        self.refresh: Dict[str, bool] = {}
        self.log = []  # (method, path, status, note) for tests

    def issue(self) -> Dict[str, object]:
        token = "mock-at-" + secrets.token_urlsafe(24)
        refresh = "mock-rt-" + secrets.token_urlsafe(24)
        now = int(time.time())
        with self.lock:
            self.access[token] = now + self.options.token_ttl
            self.refresh[refresh] = True
        return {
            "access_token": token,
            "token_type": "Bearer",
            "expires_in": self.options.token_ttl,
            "refresh_token": refresh,
            "scope": "read_repository",
            "created_at": now,
        }

    def token_ok(self, token: str) -> bool:
        with self.lock:
            return bool(token) and self.access.get(token, 0) > time.time()


def challenge_for(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode("ascii", "replace")).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode("ascii")


def safe_join(root: Path, relative: str) -> Optional[Path]:
    """Resolve relative inside root, refusing anything that climbs out of it."""
    if not relative or relative.startswith("/") or "\\" in relative or "\x00" in relative:
        return None
    if any(part in ("", ".", "..") for part in relative.split("/")):
        return None
    target = (root / relative).resolve()
    try:
        target.relative_to(root.resolve())
    except ValueError:
        return None
    return target if target.is_file() else None


class Handler(BaseHTTPRequestHandler):
    server_version = "OETubeMock/1.0"
    protocol_version = "HTTP/1.1"
    state: State  # set by make_server

    # ---- helpers ---------------------------------------------------------

    def log_message(self, fmt, *args):  # noqa: D401 - quiet unless asked
        if self.state.options.verbose:
            sys.stderr.write("mock: %s\n" % (fmt % args))

    def _note(self, status: int, note: str = "") -> None:
        with self.state.lock:
            self.state.log.append((self.command, self.path.split("?")[0], status, note))
            del self.state.log[:-500]

    def _cors(self) -> None:
        if self.state.options.no_cors:
            return
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Expose-Headers", "Link, X-Total, X-Total-Pages, X-Per-Page, X-Page")
        self.send_header("Vary", "Origin")

    def _send(self, status: int, body: bytes, content_type: str, extra: Optional[Dict[str, str]] = None, cors: bool = False) -> None:
        self.send_response(status)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        if cors:
            self._cors()
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
        self._note(status)

    def _json(self, status: int, payload: object, cors: bool = True) -> None:
        self._send(status, json.dumps(payload).encode("utf-8"), "application/json", cors=cors)

    def _page(self, status: int, title: str, body_html: str) -> None:
        page = (
            "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><title>%s</title></head>"
            "<body><h1>%s</h1>%s<hr><p><small>OETube mock server. Not a real GitLab or Confluence.</small></p></body></html>"
        ) % (html.escape(title), html.escape(title), body_html)
        self._send(status, page.encode("utf-8"), "text/html; charset=utf-8")

    def _redirect(self, location: str, extra: Optional[Dict[str, str]] = None) -> None:
        self.send_response(302)
        self.send_header("Location", location)
        self.send_header("Content-Length", "0")
        for name, value in (extra or {}).items():
            self.send_header(name, value)
        self.end_headers()
        self._note(302)

    def _file(self, path: Path, cors: bool) -> None:
        size = path.stat().st_size
        start, end, status = 0, size - 1, 200
        header = self.headers.get("Range")
        if header and not self.state.options.no_range:
            match = RANGE_RE.match(header.strip())
            if match and (match.group(1) or match.group(2)):
                if match.group(1):
                    start = int(match.group(1))
                    end = min(int(match.group(2)), size - 1) if match.group(2) else size - 1
                else:
                    start = max(0, size - int(match.group(2)))
                if start >= size or start > end:
                    self.send_response(416)
                    self.send_header("Content-Range", "bytes */%d" % size)
                    self.send_header("Content-Length", "0")
                    if cors:
                        self._cors()
                    self.end_headers()
                    self._note(416)
                    return
                status = 206
        length = end - start + 1
        self.send_response(status)
        self.send_header("Content-Type", mimetypes.guess_type(path.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(length))
        if not self.state.options.no_range:
            self.send_header("Accept-Ranges", "bytes")
        if status == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Cache-Control", "private, no-store")
        if cors:
            self._cors()
        self.end_headers()
        self._note(status, "range" if status == 206 else "")
        if self.command == "HEAD":
            return
        with path.open("rb") as handle:
            handle.seek(start)
            remaining = length
            while remaining > 0:
                chunk = handle.read(min(CHUNK, remaining))
                if not chunk:
                    break
                try:
                    self.wfile.write(chunk)
                except (BrokenPipeError, ConnectionResetError):
                    return  # the player stopped reading; normal when seeking
                remaining -= len(chunk)

    def _form(self) -> Dict[str, str]:
        length = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(min(length, 64 * 1024)).decode("utf-8", "replace") if length else ""
        return {key: values[0] for key, values in urllib.parse.parse_qs(raw, keep_blank_values=True).items()}

    def _bearer(self, query: Dict[str, str]) -> Tuple[str, str]:
        """The token on this request and how it arrived."""
        header = self.headers.get("Authorization") or ""
        if header.lower().startswith("bearer "):
            return header[7:].strip(), "header"
        if self.headers.get("PRIVATE-TOKEN"):
            return self.headers["PRIVATE-TOKEN"].strip(), "header"
        for name in ("access_token", "private_token"):
            if query.get(name):
                return query[name], "query"
        return "", ""

    # ---- routing ---------------------------------------------------------

    def do_OPTIONS(self):  # noqa: N802
        if self.state.options.no_cors:
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()
            self._note(404, "preflight refused")
            return
        self.send_response(204)
        self._cors()
        self.send_header("Access-Control-Allow-Methods", "GET, HEAD, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", self.headers.get("Access-Control-Request-Headers") or "*")
        self.send_header("Access-Control-Max-Age", "600")
        self.send_header("Content-Length", "0")
        self.end_headers()
        self._note(204, "preflight")

    def do_HEAD(self):  # noqa: N802
        self.do_GET()

    def do_GET(self):  # noqa: N802
        parts = urllib.parse.urlsplit(self.path)
        query = {key: values[0] for key, values in urllib.parse.parse_qs(parts.query, keep_blank_values=True).items()}
        path = parts.path
        if path == "/":
            return self._page(200, "OETube mock GitLab", "<p>Mock OAuth and file API are running.</p>")
        if path == "/oauth/authorize":
            return self._authorize(query)
        if path == "/oauth/authorize/decide":
            return self._decide(query)
        if RAW_RE.match(path):
            return self._raw(path, query)
        if path.startswith("/confluence/"):
            return self._confluence(path[len("/confluence"):], query)
        self._json(404, {"message": "404 Not Found"})

    def do_POST(self):  # noqa: N802
        path = urllib.parse.urlsplit(self.path).path
        if path == "/oauth/token":
            return self._token(self._form())
        if path == "/oauth/revoke":
            form = self._form()
            with self.state.lock:
                self.state.access.pop(form.get("token", ""), None)
            return self._json(200, {})
        self._json(404, {"message": "404 Not Found"})

    # ---- OAuth -----------------------------------------------------------

    def _redirect_allowed(self, uri: str) -> bool:
        allowed = self.state.options.redirect
        if allowed:
            return uri in allowed
        host = urllib.parse.urlsplit(uri).hostname or ""
        return host in ("127.0.0.1", "localhost")

    def _authorize(self, query: Dict[str, str]) -> None:
        options = self.state.options
        redirect_uri = query.get("redirect_uri", "")
        if query.get("client_id") != options.app_id:
            return self._page(400, "Client authentication failed", "<p>Unknown application ID. Check OETUBE_OAUTH_APP_ID.</p>")
        if not self._redirect_allowed(redirect_uri):
            return self._page(
                400,
                "The redirect URI included is not valid",
                "<p>This application is registered with a different redirect URI than <code>%s</code>.</p>" % html.escape(redirect_uri),
            )
        if query.get("response_type") != "code" or query.get("code_challenge_method") != "S256" or not query.get("code_challenge"):
            return self._page(400, "Invalid request", "<p>OETube must ask for response_type=code with an S256 PKCE challenge.</p>")
        request_id = secrets.token_urlsafe(12)
        with self.state.lock:
            self.state.requests[request_id] = {
                "redirect_uri": redirect_uri,
                "state": query.get("state", ""),
                "challenge": query["code_challenge"],
                "scope": query.get("scope", ""),
            }
        if options.auto_approve:
            return self._decide({"request": request_id, "approve": "1"})
        self._page(
            200,
            "Authorize OETube to use your account?",
            "<p>OETube is requesting: <strong>%s</strong></p>"
            "<p><a id=\"authorize\" href=\"/oauth/authorize/decide?request=%s&amp;approve=1\">Authorize</a> &nbsp; "
            "<a id=\"deny\" href=\"/oauth/authorize/decide?request=%s&amp;approve=0\">Deny</a></p>"
            % (html.escape(query.get("scope", "") or "(no scope)"), request_id, request_id),
        )

    def _decide(self, query: Dict[str, str]) -> None:
        with self.state.lock:
            pending = self.state.requests.pop(query.get("request", ""), None)
        if pending is None:
            return self._page(400, "Request expired", "<p>Start the sign-in again from OETube.</p>")
        params = {"state": pending["state"]}
        if query.get("approve") == "1":
            code = secrets.token_urlsafe(24)
            with self.state.lock:
                self.state.codes[code] = pending
            params["code"] = code
        else:
            params["error"] = "access_denied"
            params["error_description"] = "The resource owner or authorization server denied the request."
        joiner = "&" if "?" in pending["redirect_uri"] else "?"
        self._redirect(pending["redirect_uri"] + joiner + urllib.parse.urlencode(params))

    def _token(self, form: Dict[str, str]) -> None:
        options = self.state.options
        if form.get("client_id") != options.app_id:
            return self._json(401, {"error": "invalid_client", "error_description": "Client authentication failed."})
        grant = form.get("grant_type")
        if grant == "authorization_code":
            with self.state.lock:
                pending = self.state.codes.pop(form.get("code", ""), None)
            if pending is None or pending["redirect_uri"] != form.get("redirect_uri"):
                return self._json(400, {"error": "invalid_grant", "error_description": "The authorization code is invalid, expired, or was issued for another redirect URI."})
            if challenge_for(form.get("code_verifier", "")) != pending["challenge"]:
                return self._json(400, {"error": "invalid_grant", "error_description": "The PKCE code verifier does not match."})
            return self._json(200, self.state.issue())
        if grant == "refresh_token":
            with self.state.lock:
                known = self.state.refresh.pop(form.get("refresh_token", ""), None)
            if not known:
                return self._json(400, {"error": "invalid_grant", "error_description": "The refresh token is invalid or was already used."})
            return self._json(200, self.state.issue())
        self._json(400, {"error": "unsupported_grant_type", "error_description": "Unsupported grant type."})

    # ---- repository files ------------------------------------------------

    def _raw(self, path: str, query: Dict[str, str]) -> None:
        options = self.state.options
        match = RAW_RE.match(path)
        project = urllib.parse.unquote(match.group(1))
        file_path = urllib.parse.unquote(match.group(2))
        token, how = self._bearer(query)
        if not self.state.token_ok(token):
            return self._json(401, {"message": "401 Unauthorized"})
        if how == "query" and options.no_query_token:
            return self._json(401, {"message": "401 Unauthorized"})
        if project not in (options.project, "1"):
            return self._json(404, {"message": "404 Project Not Found"})
        target = safe_join(Path(options.videos), file_path) if options.videos else None
        if target is None:
            return self._json(404, {"message": "404 File Not Found"})
        self._file(target, cors=True)

    # ---- Confluence ------------------------------------------------------

    def _confluence(self, path: str, query: Dict[str, str]) -> None:
        options = self.state.options
        root = Path(options.confluence) if options.confluence else None
        if root is None:
            return self._json(404, {"message": "Confluence mock is not enabled"}, cors=False)

        if path == "/login.action":
            destination = query.get("os_destination", "/confluence/")
            if not destination.startswith("/confluence/"):
                destination = "/confluence/"
            if query.get("go") == "1":
                return self._redirect(destination, {"Set-Cookie": "MOCKSESSION=1; Path=/confluence; HttpOnly"})
            return self._page(
                200,
                "Log in to Confluence (mock)",
                "<p><a id=\"login\" href=\"/confluence/login.action?go=1&amp;os_destination=%s\">Log in</a></p>" % html.escape(urllib.parse.quote(destination, safe="")),
            )

        if path.startswith("/rest/api/content/"):
            if options.confluence_token and self.headers.get("Authorization") != "Bearer " + options.confluence_token:
                return self._json(401, {"message": "Unauthorized"}, cors=False)
            rest = path[len("/rest/api/content/"):].strip("/")
            page_id, _, tail = rest.partition("/")
            if not page_id.isdigit():
                return self._json(404, {"message": "No content found"}, cors=False)
            name = {"": "content-%s.json", "child/attachment": "attachments-%s.json"}.get(tail)
            fixture = (root / (name % page_id)) if name else None
            if fixture is None or not fixture.is_file():
                return self._json(404, {"message": "No content found with id: %s" % page_id}, cors=False)
            return self._send(200, fixture.read_bytes(), "application/json")

        if path.startswith("/download/attachments/"):
            if options.confluence_login and "MOCKSESSION=1" not in (self.headers.get("Cookie") or ""):
                return self._redirect("/confluence/login.action?os_destination=" + urllib.parse.quote("/confluence" + path, safe=""))
            segments = path[len("/download/attachments/"):].split("/")
            if len(segments) != 2:
                return self._page(404, "Page Not Found", "")
            target = safe_join(root / "files", urllib.parse.unquote(segments[1]))
            if target is None:
                return self._page(404, "Page Not Found", "")
            return self._file(target, cors=False)

        if path == "/pages/viewpage.action":
            return self._page(200, "Mock Confluence page %s" % query.get("pageId", ""), "<p>The video attachments live on this page.</p>")
        self._page(404, "Page Not Found", "")


def make_server(options: argparse.Namespace) -> ThreadingHTTPServer:
    state = State(options)
    handler = type("BoundHandler", (Handler,), {"state": state})
    server = ThreadingHTTPServer(("127.0.0.1", options.port), handler)
    server.daemon_threads = True
    server.state = state  # type: ignore[attr-defined]
    return server


def parse_args(argv=None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Mock GitLab and Confluence for local OETube demos and tests.")
    parser.add_argument("--port", type=int, default=8090)
    parser.add_argument("--videos", help="directory served as the videos project (for example mock/videos)")
    parser.add_argument("--confluence", help="directory with saved Confluence responses and files/ (for example mock/confluence)")
    parser.add_argument("--project", default="demo/videos", help="path of the pretend videos project")
    parser.add_argument("--app-id", default="mock-app-id", help="the OAuth application ID the mock accepts")
    parser.add_argument("--redirect", action="append", default=[], help="registered redirect URI (repeatable; default: any local address)")
    parser.add_argument("--token-ttl", type=int, default=7200, help="seconds an access token lasts")
    parser.add_argument("--auto-approve", action="store_true", help="skip the consent page")
    parser.add_argument("--no-range", action="store_true", help="ignore Range requests, like a server that cannot seek")
    parser.add_argument("--no-cors", action="store_true", help="send no CORS headers")
    parser.add_argument("--no-query-token", action="store_true", help="refuse tokens passed in the URL")
    parser.add_argument("--confluence-token", default="", help="require this token on Confluence REST calls")
    parser.add_argument("--confluence-login", action="store_true", help="require a (mock) Confluence session to download attachments")
    parser.add_argument("--verbose", action="store_true")
    return parser.parse_args(argv)


def main(argv=None) -> int:
    options = parse_args(argv)
    for name in ("videos", "confluence"):
        value = getattr(options, name)
        if value and not os.path.isdir(value):
            print("error: --%s %s is not a directory" % (name, value), file=sys.stderr)
            return 1
    server = make_server(options)
    print("Mock GitLab on http://127.0.0.1:%d  (project %s, application ID %s)" % (options.port, options.project, options.app_id))
    if options.confluence:
        print("Mock Confluence on http://127.0.0.1:%d/confluence" % options.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
