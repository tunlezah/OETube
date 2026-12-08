"""Read videos from Confluence Data Center pages at build time.

For each configured page this lists the video attachments and, if the page
has one, reads a table whose header row contains a "Video" column:

    | Video | Title | Categories | Tags | Model | Date | Description |

The Video cell holds the attachment (a link to it, an embedded file, or just
its file name). Attachments that are not in the table still appear, with a
title taken from the file name.

Only a read-only personal access token is needed. It is sent to the
configured Confluence origin only; a redirect to any other origin is refused
so the token cannot leak to a login page elsewhere.
"""

from __future__ import annotations

import json
import os
import re
import ssl
import urllib.error
import urllib.parse
import urllib.request
from html.parser import HTMLParser
from pathlib import Path
from typing import Any, Dict, List, Optional

from .source_repo import IMAGE_EXTS, VIDEO_TYPES

PAGE_SIZE = 100
MAX_THUMB_BYTES = 5 * 1024 * 1024

HEADER_ALIASES = {
    "video": "video", "file": "video", "attachment": "video", "recording": "video",
    "title": "title", "name": "title",
    "category": "categories", "categories": "categories", "topic": "categories", "topics": "categories",
    "tag": "tags", "tags": "tags", "keywords": "tags",
    "model": "models", "models": "models",
    "date": "date", "recorded": "date",
    "description": "description", "summary": "description", "notes": "description",
    "duration": "duration", "length": "duration",
}
LIST_COLUMNS = ("categories", "tags", "models")


class ConfluenceError(Exception):
    pass


class _SameOriginRedirects(urllib.request.HTTPRedirectHandler):
    def __init__(self, origin: str):
        self._origin = origin

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if _origin(newurl) != self._origin:
            raise ConfluenceError(
                "Confluence redirected to another site (%s). The token is probably "
                "missing, expired or lacks access to the page." % _origin(newurl)
            )
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _origin(url: str) -> str:
    parts = urllib.parse.urlsplit(url)
    return "%s://%s" % (parts.scheme, parts.netloc)


class Client:
    """Minimal Confluence REST client, or a reader of saved responses (fixture)."""

    def __init__(
        self,
        base_url: str = "",
        token: str = "",
        cafile: Optional[str] = None,
        fixture_dir: Optional[Path] = None,
        timeout: int = 60,
    ):
        self.base_url = base_url.rstrip("/")
        self.fixture_dir = fixture_dir
        self.timeout = timeout
        self._token = token
        self._opener = None
        if fixture_dir is None:
            if not re.match(r"^https?://", self.base_url):
                raise ConfluenceError("OETUBE_CONFLUENCE_URL must start with http:// or https://")
            context = ssl.create_default_context(cafile=cafile or None)
            self._opener = urllib.request.build_opener(
                urllib.request.HTTPSHandler(context=context),
                _SameOriginRedirects(_origin(self.base_url)),
            )

    def _open(self, path: str):
        request = urllib.request.Request(self.base_url + path)
        request.add_header("Accept", "application/json")
        if self._token:
            request.add_header("Authorization", "Bearer " + self._token)
        try:
            return self._opener.open(request, timeout=self.timeout)
        except urllib.error.HTTPError as error:
            hint = ""
            if error.code in (401, 403):
                hint = " (check OETUBE_CONFLUENCE_TOKEN and that it can view the page)"
            elif error.code == 404:
                hint = " (check the page ID, and that the token's user can see the page)"
            raise ConfluenceError("Confluence answered HTTP %d for %s%s" % (error.code, path.split("?")[0], hint))
        except urllib.error.URLError as error:
            raise ConfluenceError("Could not reach Confluence: %s" % error.reason)

    def get_json(self, path: str, fixture_name: str) -> Dict[str, Any]:
        if self.fixture_dir is not None:
            fixture = self.fixture_dir / fixture_name
            if not fixture.is_file():
                raise ConfluenceError("fixture %s not found" % fixture)
            return json.loads(fixture.read_text("utf-8"))
        with self._open(path) as response:
            try:
                return json.loads(response.read().decode("utf-8"))
            except ValueError:
                raise ConfluenceError(
                    "Confluence did not return JSON for %s; a login page is the usual cause" % path.split("?")[0]
                )

    def fetch_file(self, download_path: str, filename: str, dest: Path) -> bool:
        """Download a small file (a thumbnail). Returns False if it is missing or too big."""
        dest.parent.mkdir(parents=True, exist_ok=True)
        if self.fixture_dir is not None:
            source = self.fixture_dir / "files" / filename
            if not source.is_file() or source.stat().st_size > MAX_THUMB_BYTES:
                return False
            dest.write_bytes(source.read_bytes())
            return True
        try:
            with self._open(download_path) as response:
                data = response.read(MAX_THUMB_BYTES + 1)
        except ConfluenceError:
            return False
        if len(data) > MAX_THUMB_BYTES:
            return False
        dest.write_bytes(data)
        return True

    def fixture_file(self, filename: str) -> Optional[Path]:
        if self.fixture_dir is None:
            return None
        source = self.fixture_dir / "files" / filename
        return source if source.is_file() else None


class _TableParser(HTMLParser):
    """Pull tables out of Confluence storage-format XHTML."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables: List[List[List[Dict[str, Any]]]] = []
        self._depth = 0
        self._table: Optional[List[List[Dict[str, Any]]]] = None
        self._row: Optional[List[Dict[str, Any]]] = None
        self._cell: Optional[Dict[str, Any]] = None

    def handle_starttag(self, tag, attrs):
        attributes = dict(attrs)
        if tag == "table":
            self._depth += 1
            if self._depth == 1:
                self._table = []
            return
        if self._depth == 1:
            if tag == "tr":
                self._row = []
                return
            if tag in ("td", "th") and self._row is not None:
                self._cell = {"parts": [], "files": [], "dates": []}
                return
        if self._cell is None:
            return
        if tag == "ri:attachment" and attributes.get("ri:filename"):
            self._cell["files"].append(attributes["ri:filename"])
        elif tag == "time" and attributes.get("datetime"):
            self._cell["dates"].append(attributes["datetime"])
        elif tag in ("br", "p", "li", "div"):
            self._cell["parts"].append("\n")

    def handle_endtag(self, tag):
        if tag == "table":
            if self._depth == 1 and self._table is not None:
                self.tables.append(self._table)
                self._table = None
            self._depth = max(0, self._depth - 1)
            return
        if self._depth != 1:
            return
        if tag in ("td", "th") and self._cell is not None and self._row is not None:
            text = "".join(self._cell["parts"])
            lines = [re.sub(r"[ \t\u00a0]+", " ", line).strip() for line in text.split("\n")]
            self._cell["lines"] = [line for line in lines if line]
            self._row.append(self._cell)
            self._cell = None
        elif tag == "tr" and self._row is not None and self._table is not None:
            if self._row:
                self._table.append(self._row)
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell["parts"].append(data)


def parse_video_table(storage_html: str) -> List[Dict[str, Any]]:
    """Return one dict of raw metadata per table row that names a video."""
    parser = _TableParser()
    parser.feed(storage_html)
    parser.close()
    rows_out: List[Dict[str, Any]] = []
    for table in parser.tables:
        header_index = -1
        columns: List[Optional[str]] = []
        for index, row in enumerate(table):
            names = [HEADER_ALIASES.get(" ".join(cell["lines"]).lower().strip(" :")) for cell in row]
            if "video" in names:
                header_index = index
                columns = names
                break
        if header_index < 0:
            continue
        for row in table[header_index + 1:]:
            record: Dict[str, Any] = {}
            for column, cell in zip(columns, row):
                if not column:
                    continue
                lines = cell["lines"]
                if column == "video":
                    if cell["files"]:
                        record["video"] = cell["files"][0]
                    elif lines:
                        record["video"] = lines[0]
                elif column == "date":
                    if cell["dates"]:
                        record["date"] = cell["dates"][0]
                    elif lines:
                        record["date"] = lines[0]
                elif column in LIST_COLUMNS:
                    if len(lines) > 1:
                        record[column] = lines
                    elif lines:
                        record[column] = lines[0]
                elif column == "description":
                    if lines:
                        record[column] = "\n\n".join(lines)
                elif lines:
                    record[column] = " ".join(lines)
            if record.get("video"):
                rows_out.append(record)
    return rows_out


def _list_attachments(client: Client, page_id: str) -> List[Dict[str, Any]]:
    results: List[Dict[str, Any]] = []
    start = 0
    while True:
        path = "/rest/api/content/%s/child/attachment?expand=version,metadata.labels&limit=%d&start=%d" % (
            urllib.parse.quote(page_id, safe=""), PAGE_SIZE, start,
        )
        page = client.get_json(path, "attachments-%s.json" % page_id)
        batch = page.get("results") or []
        results.extend(batch)
        if client.fixture_dir is not None or len(batch) < PAGE_SIZE or start > 5000:
            break
        start += PAGE_SIZE
    return results


def canonical_download(page_id: str, filename: str) -> str:
    """Stable path to the latest version of an attachment, relative to the base URL."""
    return "/download/attachments/%s/%s?api=v2" % (
        urllib.parse.quote(page_id, safe=""),
        urllib.parse.quote(filename, safe=""),
    )


def collect(client: Client, page_ids: List[str]) -> List[Dict[str, Any]]:
    """One record per video attachment across the configured pages."""
    records: List[Dict[str, Any]] = []
    for page_id in page_ids:
        if not re.match(r"^\d+$", page_id):
            raise ConfluenceError("Confluence page ID '%s' is not a number" % page_id)
        page = client.get_json(
            "/rest/api/content/%s?expand=body.storage,version" % page_id,
            "content-%s.json" % page_id,
        )
        storage = ((page.get("body") or {}).get("storage") or {}).get("value") or ""
        table_rows = parse_video_table(storage)
        by_name = {row["video"]: row for row in table_rows}
        by_lower = {row["video"].lower(): row for row in table_rows}
        attachments = _list_attachments(client, page_id)

        images: Dict[str, str] = {}
        for item in attachments:
            title = item.get("title") or ""
            stem, ext = os.path.splitext(title)
            if ext.lower() in IMAGE_EXTS:
                images.setdefault(stem.lower(), title)

        matched = set()
        for item in attachments:
            filename = item.get("title") or ""
            stem, ext = os.path.splitext(filename)
            metadata = item.get("metadata") or {}
            extensions = item.get("extensions") or {}
            media_type = metadata.get("mediaType") or extensions.get("mediaType") or ""
            mime = VIDEO_TYPES.get(ext.lower()) or (media_type if media_type.startswith("video/") else "")
            if not mime:
                continue
            row = by_name.get(filename) or by_lower.get(filename.lower()) or {}
            if row:
                matched.add(row["video"])
            labels = [label.get("name", "") for label in ((metadata.get("labels") or {}).get("results") or [])]
            size = extensions.get("fileSize")
            records.append(
                {
                    "page_id": page_id,
                    "page_title": page.get("title") or "",
                    "filename": filename,
                    "attachment_id": item.get("id") or "",
                    "mime": mime,
                    "size": size if isinstance(size, int) else None,
                    "download": canonical_download(page_id, filename),
                    "date": ((item.get("version") or {}).get("when") or "")[:10],
                    "labels": [label for label in labels if label],
                    "comment": metadata.get("comment") or extensions.get("comment") or "",
                    "table": {key: value for key, value in row.items() if key != "video"},
                    "thumb_filename": images.get(stem.lower()),
                }
            )
        for row in table_rows:
            if row["video"] not in matched:
                records.append({"page_id": page_id, "orphan_row": row["video"]})
    return records
