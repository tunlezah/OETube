"""Turn raw front-matter values into clean video fields, and merge layers."""

from __future__ import annotations

import datetime as _dt
import os
import re
import unicodedata
from typing import Any, Dict, Iterable, List, Optional, Tuple

from . import frontmatter

LIST_FIELDS = ("categories", "tags", "models")
SCALAR_FIELDS = ("title", "date", "duration", "thumbnail", "description", "hidden", "id")

ALIASES = {
    "category": "categories",
    "topic": "categories",
    "topics": "categories",
    "tag": "tags",
    "keywords": "tags",
    "model": "models",
    "name": "title",
    "summary": "description",
    "thumb": "thumbnail",
    "poster": "thumbnail",
    "length": "duration",
    "published": "date",
    "recorded": "date",
    "created": "date",
}

_TRUE = ("true", "yes", "y", "on", "1")


def slugify(text: str) -> str:
    text = unicodedata.normalize("NFKD", text)
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    text = text.lower().replace("&", " and ")
    text = re.sub(r"[^a-z0-9]+", "-", text)
    return text.strip("-")


def normalise_date(value: str) -> Optional[str]:
    """Accept YYYY, YYYY-MM, YYYY-MM-DD or an ISO timestamp.

    The precision given is the precision kept: dates are meant to be rough.
    """
    text = value.strip().replace("/", "-")
    match = re.match(r"^(\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?(?:[T ].*)?$", text)
    if not match:
        return None
    year = int(match.group(1))
    month = int(match.group(2)) if match.group(2) else None
    day = int(match.group(3)) if match.group(3) else None
    try:
        _dt.date(year, month or 1, day or 1)
    except ValueError:
        return None
    if year < 1970 or year > 2200:
        return None
    if month is None:
        return "%04d" % year
    if day is None:
        return "%04d-%02d" % (year, month)
    return "%04d-%02d-%02d" % (year, month, day)


# Longer than any real duration; also keeps int() and float() away from
# numbers too big for them (which raise and would stop the build).
MAX_DURATION_CHARS = 32


def parse_duration(value: str) -> Optional[int]:
    """Accept seconds, M:SS, H:MM:SS, or forms like 1h2m3s."""
    # Runs of spaces are collapsed first, so the patterns below cannot
    # backtrack over a long one.
    text = re.sub(r"\s+", " ", value.strip().lower())
    if not text or len(text) > MAX_DURATION_CHARS:
        return None
    if re.match(r"^\d+(\.\d+)?s?$", text):
        return int(float(text.rstrip("s")))
    if re.match(r"^\d+(:\d{1,2}){1,2}$", text):
        total = 0
        for part in text.split(":"):
            total = total * 60 + int(part)
        return total
    match = re.match(r"^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+)s)?$", text)
    if match and any(match.groups()):
        hours, minutes, seconds = (int(g) if g else 0 for g in match.groups())
        return hours * 3600 + minutes * 60 + seconds
    return None


def _dedupe(items: Iterable[str]) -> List[str]:
    seen = set()
    out = []
    for item in items:
        key = item.casefold()
        if key and key not in seen:
            seen.add(key)
            out.append(item)
    return out


def clean_tags(items: Iterable[str]) -> List[str]:
    cleaned = []
    for item in items:
        tag = re.sub(r"\s+", " ", item.strip().lstrip("#").strip()).lower()
        if tag:
            cleaned.append(tag)
    return _dedupe(cleaned)


def clean_names(items: Iterable[str]) -> List[str]:
    return _dedupe(re.sub(r"\s+", " ", item.strip()) for item in items)


def interpret(raw: Dict[str, Any], body: str = "") -> Tuple[Dict[str, Any], List[str]]:
    """Normalise raw front matter into the fields the catalogue understands.

    Only keys that were actually given appear in the result, so that
    merge_layers() can tell "not specified" from "specified".
    """
    fields: Dict[str, Any] = {}
    warnings: List[str] = []
    for raw_key, raw_value in raw.items():
        key = ALIASES.get(raw_key, raw_key)
        if key in LIST_FIELDS:
            items = frontmatter.split_list(raw_value)
            if key == "tags":
                items = clean_tags(items)
            else:
                items = clean_names(items)
            if items:
                fields[key] = items
            continue
        if key not in SCALAR_FIELDS:
            warnings.append("unknown key '%s' ignored" % raw_key)
            continue
        if isinstance(raw_value, list):
            text = ", ".join(raw_value)
        else:
            text = frontmatter.unquote(raw_value)
        if not text:
            continue
        if key == "date":
            date = normalise_date(text)
            if date is None:
                warnings.append("date '%s' is not YYYY, YYYY-MM or YYYY-MM-DD; ignored" % text)
            else:
                fields["date"] = date
        elif key == "duration":
            seconds = parse_duration(text)
            if seconds is None:
                warnings.append("duration '%s' not understood; ignored" % text)
            else:
                fields["duration"] = seconds
        elif key == "hidden":
            fields["hidden"] = text.lower() in _TRUE
        else:
            fields[key] = text
    if body.strip():
        fields["description"] = body.strip()
    return fields, warnings


_DATE_PREFIX_RE = re.compile(r"^(\d{4})[-_.]?(\d{2})[-_.]?(\d{2})[-_ .]+(.+)$")


def defaults_from_filename(filename: str) -> Dict[str, Any]:
    """Title (and a date, if the name starts with one) guessed from a file name."""
    stem = os.path.splitext(os.path.basename(filename))[0]
    fields: Dict[str, Any] = {}
    match = _DATE_PREFIX_RE.match(stem)
    if match:
        date = normalise_date("%s-%s-%s" % match.group(1, 2, 3))
        if date:
            fields["date"] = date
            stem = match.group(4)
    title = re.sub(r"[_\-.]+", " ", stem)
    title = re.sub(r"\s+", " ", title).strip()
    if title and title == title.lower():
        title = title[0].upper() + title[1:]
    fields["title"] = title or os.path.basename(filename)
    return fields


def merge_layers(*layers: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    """Later layers win, field by field. Lists replace; they do not union."""
    merged: Dict[str, Any] = {}
    for layer in layers:
        if not layer:
            continue
        for key, value in layer.items():
            if value is None or value == "" or value == []:
                continue
            merged[key] = value
    return merged
