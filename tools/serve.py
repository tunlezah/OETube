#!/usr/bin/env python3
"""Serve a built OETube site on this machine, for a look before deploying.

    python3 builder/build_catalog.py --demo --out public
    python3 tools/serve.py public

Python's own http.server cannot answer byte-range requests, and browsers
need those to seek within a video, so this small server adds them. It only
listens on 127.0.0.1.
"""

from __future__ import annotations

import argparse
import os
import re
import sys
from functools import partial
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

_RANGE_RE = re.compile(r"^bytes=(\d*)-(\d*)$")


class RangeHandler(SimpleHTTPRequestHandler):
    extensions_map = dict(SimpleHTTPRequestHandler.extensions_map)
    extensions_map.update({
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".json": "application/json",
        ".svg": "image/svg+xml",
        ".webm": "video/webm",
        ".mp4": "video/mp4",
        ".m4v": "video/mp4",
        ".ogv": "video/ogg",
        ".md": "text/markdown",
    })

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("Accept-Ranges", "bytes")
        super().end_headers()

    def send_head(self):
        self._range = None
        header = self.headers.get("Range")
        path = self.translate_path(self.path)
        if not header or not os.path.isfile(path):
            return super().send_head()
        match = _RANGE_RE.match(header.strip())
        size = os.path.getsize(path)
        if not match or (not match.group(1) and not match.group(2)):
            return super().send_head()
        if match.group(1):
            start = int(match.group(1))
            end = int(match.group(2)) if match.group(2) else size - 1
        else:
            start = max(0, size - int(match.group(2)))
            end = size - 1
        end = min(end, size - 1)
        if start >= size or start > end:
            self.send_response(HTTPStatus.REQUESTED_RANGE_NOT_SATISFIABLE)
            self.send_header("Content-Range", "bytes */%d" % size)
            self.end_headers()
            return None
        handle = open(path, "rb")
        handle.seek(start)
        self._range = (start, end)
        self.send_response(HTTPStatus.PARTIAL_CONTENT)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Content-Length", str(end - start + 1))
        self.end_headers()
        return handle

    def copyfile(self, source, outputfile):
        if getattr(self, "_range", None) is None:
            return super().copyfile(source, outputfile)
        remaining = self._range[1] - self._range[0] + 1
        while remaining > 0:
            chunk = source.read(min(64 * 1024, remaining))
            if not chunk:
                break
            outputfile.write(chunk)
            remaining -= len(chunk)

    def log_message(self, format, *args):  # noqa: A002 - signature set by the base class
        if os.environ.get("OETUBE_SERVE_QUIET"):
            return
        super().log_message(format, *args)


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Serve a built OETube site locally.")
    parser.add_argument("directory", nargs="?", default="public")
    parser.add_argument("--port", type=int, default=8080)
    args = parser.parse_args(argv)
    if not os.path.isfile(os.path.join(args.directory, "index.html")):
        print("error: %s has no index.html; build the site first" % args.directory, file=sys.stderr)
        return 1
    handler = partial(RangeHandler, directory=args.directory)
    server = ThreadingHTTPServer(("127.0.0.1", args.port), handler)
    print("OETube is at http://127.0.0.1:%d/  (Ctrl+C to stop)" % args.port)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
