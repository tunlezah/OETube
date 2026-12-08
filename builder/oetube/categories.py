"""The curated category list.

It is a Markdown bullet list so it can be edited in the GitLab web UI:

    - Agents — Autonomous and tool-using systems
    - Prompting — Prompt design and patterns

Anything that is not a bullet is ignored, so headings and notes are fine.
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Optional

from .meta import slugify

UNCATEGORISED = {
    "id": "uncategorised",
    "name": "Uncategorised",
    "description": "Videos that do not name a category from the list.",
}

_BULLET_RE = re.compile(r"^\s*[-*+]\s+(.+?)\s*$")
_SPLIT_RE = re.compile(r"\s+[—–-]\s+|:\s+")


def parse_categories(text: str) -> List[Dict[str, str]]:
    categories: List[Dict[str, str]] = []
    seen = set()
    for line in text.replace("\r\n", "\n").split("\n"):
        match = _BULLET_RE.match(line)
        if not match:
            continue
        item = match.group(1)
        parts = _SPLIT_RE.split(item, 1)
        name = re.sub(r"[*_`]", "", parts[0]).strip()
        description = parts[1].strip() if len(parts) > 1 else ""
        cat_id = slugify(name)
        if not cat_id or cat_id in seen or cat_id == UNCATEGORISED["id"]:
            continue
        seen.add(cat_id)
        categories.append({"id": cat_id, "name": name, "description": description})
    return categories


def find_categories_file(content_dir: Optional[Path], fallback_dir: Path) -> Optional[Path]:
    """categories.md wins; categories.example.md is the shipped default."""
    candidates = []
    if content_dir is not None:
        candidates += [content_dir / "categories.md", content_dir / "categories.example.md"]
    candidates += [fallback_dir / "categories.md", fallback_dir / "categories.example.md"]
    for candidate in candidates:
        if candidate.is_file():
            return candidate
    return None


class CategoryIndex:
    def __init__(self, categories: List[Dict[str, str]]):
        self.categories = categories
        self._lookup: Dict[str, str] = {}
        for cat in categories:
            self._lookup[cat["id"]] = cat["id"]
            self._lookup[cat["name"].casefold()] = cat["id"]

    def resolve(self, name: str) -> Optional[str]:
        name = name.strip()
        return self._lookup.get(name.casefold()) or self._lookup.get(slugify(name))
