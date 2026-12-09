"""The small front-matter dialect used by OETube sidecar and profile files.

This is deliberately not YAML. The grammar is tiny so that it can be parsed
identically here and in the browser (site/js/frontmatter.js) without any
third-party library. Both parsers are tested against tests/fixtures/frontmatter.

    ---
    title: Building a triage agent
    tags: agents, tool-use
    models:
      - Atlas-7
      - Orion Mini
    # full-line comments are allowed
    ---
    Free Markdown body.

Rules:
  * The block starts at the first non-blank line if that line is ``---`` and
    ends at the next ``---`` (or ``...``) line.
  * ``key: value`` splits on the first colon. Keys are case-insensitive;
    spaces and underscores become hyphens.
  * ``key:`` with no value, followed by ``- item`` lines, is a list.
  * Values stay raw strings here. Quotes and comma lists are interpreted
    later, per field, by split_list() and unquote().
"""

from __future__ import annotations

import re
from typing import Dict, List, Optional, Tuple, Union

Value = Union[str, List[str]]

_KEY_RE = re.compile(r"[A-Za-z][A-Za-z0-9 _-]*")
_ITEM_RE = re.compile(r"^\s*-\s+(.*)$")


def split_key(line: str) -> Optional[Tuple[str, str]]:
    """``key: value`` -> (key, value), or None if the line is not one.

    The key is everything before the first colon, less trailing whitespace.
    Done without a backtracking pattern, so a long line costs linear time.
    """
    colon = line.find(":")
    if colon < 0:
        return None
    key = line[:colon].rstrip()
    if not _KEY_RE.fullmatch(key):
        return None
    return key, line[colon + 1:]


def normalise_key(key: str) -> str:
    return re.sub(r"[\s_]+", "-", key.strip().lower())


def unquote(value: str) -> str:
    """Trim, and drop one pair of matching surrounding quotes."""
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
        return value[1:-1]
    return value


def split_list(value: Value) -> List[str]:
    """Turn a raw value into a list of clean strings.

    Accepts a dash list (already a list), ``[a, b]`` or ``a, b``. Commas
    inside quotes do not split.
    """
    if isinstance(value, list):
        return [item for item in (unquote(v) for v in value) if item]
    text = value.strip()
    if len(text) >= 2 and text[0] == "[" and text[-1] == "]":
        text = text[1:-1]
    items: List[str] = []
    current: List[str] = []
    blank = True  # current holds nothing but whitespace (tracked, not re-joined per character)
    quote = ""
    for ch in text:
        if quote:
            current.append(ch)
            if ch == quote:
                quote = ""
        elif ch in "\"'" and blank:
            quote = ch
            current.append(ch)
            blank = False
        elif ch == ",":
            items.append("".join(current))
            current = []
            blank = True
        else:
            current.append(ch)
            if not ch.isspace():
                blank = False
    items.append("".join(current))
    return [item for item in (unquote(v) for v in items) if item]


def parse(text: str) -> Tuple[Dict[str, Value], str, List[str]]:
    """Parse a document. Returns (meta, body, warnings)."""
    warnings: List[str] = []
    if text.startswith("﻿"):
        text = text[1:]
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = text.split("\n")

    start = 0
    while start < len(lines) and lines[start].strip() == "":
        start += 1
    if start >= len(lines) or lines[start].strip() != "---":
        return {}, text.strip(), warnings

    end = -1
    for index in range(start + 1, len(lines)):
        if lines[index].strip() in ("---", "..."):
            end = index
            break
    if end < 0:
        warnings.append("front matter is not closed with a '---' line; ignored")
        return {}, text.strip(), warnings

    meta: Dict[str, Value] = {}
    list_key = ""
    for offset, raw in enumerate(lines[start + 1:end]):
        line_no = start + 2 + offset
        line = raw.rstrip()
        stripped = line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        item = _ITEM_RE.match(line)
        if item and list_key:
            current = meta.get(list_key)
            if not isinstance(current, list):
                current = []
                meta[list_key] = current
            current.append(unquote(item.group(1)))
            continue
        match = split_key(line)
        if match and not line[0].isspace():
            key = normalise_key(match[0])
            value = match[1].strip()
            if key in meta:
                warnings.append("line %d: '%s' is set more than once; the last one wins" % (line_no, key))
            meta[key] = value
            list_key = key if value == "" else ""
            continue
        list_key = ""
        warnings.append("line %d: not understood, ignored: %s" % (line_no, stripped[:60]))

    body = "\n".join(lines[end + 1:]).strip()
    return meta, body, warnings
