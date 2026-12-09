"""Find videos, sidecars, transcripts and thumbnails in the videos project.

Two modes, chosen automatically:

  * git checkout: the listing comes from ``git ls-tree`` so that videos
    which were never downloaded (blobless, sparse clone made by
    fetch_videos.py) are still found, and dates come from ``git log``.
  * plain directory: a filesystem walk, dates from file modification time.
    Used for local development and the bundled demo.
"""

from __future__ import annotations

import datetime as _dt
import os
import re
import subprocess
from pathlib import Path
from typing import Dict, List, Optional, Tuple

VIDEO_TYPES = {
    ".mp4": "video/mp4",
    ".m4v": "video/mp4",
    ".webm": "video/webm",
    ".ogv": "video/ogg",
    ".mov": "video/quicktime",
    ".mkv": "video/x-matroska",
}
# Formats browsers commonly refuse to play; listed, with a warning.
RISKY_VIDEO_TYPES = (".mov", ".mkv")
IMAGE_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif")
# A transcript is a Markdown file next to the video: talk.mp4 -> talk.transcript.md
TRANSCRIPT_SUFFIX = ".transcript.md"

# Details (.md) files bigger than this are ignored: they are uploaded by
# anyone who can push to the videos project and parsed by every build.
MAX_DETAILS_BYTES = 1024 * 1024

# The first line of a Git LFS pointer file (prefix only).
LFS_POINTER_PREFIX = b"version https://git-lfs."


class RepoFile:
    __slots__ = ("path", "disk", "blob", "size")

    def __init__(self, path: str, disk: Optional[Path], blob: Optional[str], size: Optional[int]):
        self.path = path
        self.disk = disk
        self.blob = blob
        self.size = size


class Listing:
    def __init__(self, root: Path, kind: str):
        self.root = root
        self.kind = kind  # "git" or "dir"
        self.files: Dict[str, RepoFile] = {}
        self.dates: Dict[str, str] = {}
        self.ref: Optional[str] = None
        self.commit: Optional[str] = None


def _git(root: Path, *args: str) -> bytes:
    result = subprocess.run(
        ["git", "-C", str(root)] + list(args),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("git %s failed: %s" % (args[0], result.stderr.decode("utf-8", "replace").strip()))
    return result.stdout


def is_git_checkout(root: Path) -> bool:
    return (root / ".git").exists()


def read_lfs_pointer(path: Path) -> Optional[Dict[str, str]]:
    """Return the pointer fields if the file is a Git LFS pointer, else None."""
    try:
        if path.stat().st_size > 1024:
            return None
        data = path.read_bytes()
    except OSError:
        return None
    if not data.startswith(LFS_POINTER_PREFIX):
        return None
    fields: Dict[str, str] = {}
    for line in data.decode("utf-8", "replace").splitlines():
        key, _, value = line.partition(" ")
        fields[key] = value
    return fields


def _in_subdir(path: str, subdir: str) -> bool:
    return not subdir or path == subdir or path.startswith(subdir + "/")


def scan_directory(root: Path, subdir: str = "") -> Listing:
    listing = Listing(root, "dir")
    base = root / subdir if subdir else root
    for dirpath, dirnames, filenames in os.walk(str(base)):
        dirnames[:] = sorted(d for d in dirnames if not d.startswith("."))
        for name in sorted(filenames):
            if name.startswith("."):
                continue
            disk = Path(dirpath) / name
            rel = disk.relative_to(root).as_posix()
            stat = disk.stat()
            listing.files[rel] = RepoFile(rel, disk, None, stat.st_size)
            stamp = _dt.datetime.fromtimestamp(stat.st_mtime, _dt.timezone.utc)
            listing.dates[rel] = stamp.date().isoformat()
    return listing


def scan_git(root: Path, subdir: str = "") -> Listing:
    listing = Listing(root, "git")
    listing.commit = _git(root, "rev-parse", "HEAD").decode().strip()
    try:
        listing.ref = _git(root, "symbolic-ref", "--short", "-q", "HEAD").decode().strip() or None
    except RuntimeError:
        listing.ref = None

    for entry in _git(root, "ls-tree", "-r", "-z", "HEAD").split(b"\0"):
        if not entry:
            continue
        info, _, raw_path = entry.partition(b"\t")
        mode, kind, sha = info.decode().split(" ")[:3]
        if kind != "blob" or mode == "120000":
            continue
        path = raw_path.decode("utf-8", "replace")
        if not _in_subdir(path, subdir):
            continue
        if any(part.startswith(".") for part in path.split("/")):
            continue
        disk = root / path
        on_disk = disk if disk.is_file() else None
        size = None
        if on_disk is not None:
            pointer = read_lfs_pointer(on_disk)
            # ASCII digits only: str.isdigit() also accepts characters such as
            # "²" that int() refuses, and a pointer file is uploaded text.
            if pointer and re.fullmatch(r"[0-9]{1,18}", pointer.get("size", "")):
                size = int(pointer["size"])
            elif not pointer:
                size = on_disk.stat().st_size
        listing.files[path] = RepoFile(path, on_disk, sha, size)

    # First-added date per path. Newest commit first, so the first "A" seen
    # for a path is its most recent addition.
    log = _git(root, "log", "--format=%x01%aI", "--name-status", "--diff-filter=A", "--no-renames", "-z", "HEAD")
    current_date = ""
    tokens = log.split(b"\0")
    index = 0
    while index < len(tokens):
        token = tokens[index].lstrip(b"\n")
        marker = token.rfind(b"\x01")
        if marker >= 0:
            current_date = token[marker + 1:].decode().strip()[:10]
            token = b""
        if token == b"A" and index + 1 < len(tokens):
            path = tokens[index + 1].decode("utf-8", "replace")
            if path not in listing.dates and current_date:
                listing.dates[path] = current_date
            index += 2
            continue
        index += 1
    return listing


def scan(root: Path, subdir: str = "") -> Listing:
    subdir = subdir.strip("/")
    if is_git_checkout(root):
        return scan_git(root, subdir)
    return scan_directory(root, subdir)


def read_text(listing: Listing, repo_file: RepoFile) -> Optional[str]:
    """Read a small text file from the checkout, or from git if it is not checked out."""
    data: Optional[bytes] = None
    if repo_file.disk is not None:
        data = repo_file.disk.read_bytes()
    elif listing.kind == "git" and repo_file.blob:
        try:
            data = _git(listing.root, "cat-file", "blob", repo_file.blob)
        except RuntimeError:
            data = None
    if data is None or data.startswith(LFS_POINTER_PREFIX):
        return None
    return data.decode("utf-8", "replace")


def read_details(listing: Listing, repo_file: RepoFile) -> Tuple[Optional[str], bool]:
    """Read a details file. Returns (text or None, whether it was too big to read)."""
    if repo_file.size is not None and repo_file.size > MAX_DETAILS_BYTES:
        return None, True
    text = read_text(listing, repo_file)
    if text is not None and len(text) > MAX_DETAILS_BYTES:
        return None, True
    return text, False


def _sibling(listing: Listing, lower_index: Dict[str, str], candidates: List[str]) -> Optional[RepoFile]:
    for candidate in candidates:
        if candidate in listing.files:
            return listing.files[candidate]
    for candidate in candidates:
        actual = lower_index.get(candidate.lower())
        if actual:
            return listing.files[actual]
    return None


def collect_videos(listing: Listing) -> List[Dict[str, object]]:
    """One record per video file, with its sidecar text, transcript and thumbnail file if any."""
    lower_index = {path.lower(): path for path in listing.files}
    records: List[Dict[str, object]] = []
    for path in sorted(listing.files):
        stem, ext = os.path.splitext(path)
        mime = VIDEO_TYPES.get(ext.lower())
        if not mime:
            continue
        repo_file = listing.files[path]
        sidecar = _sibling(listing, lower_index, [stem + ".md", path + ".md"])
        transcript = _sibling(listing, lower_index, [stem + TRANSCRIPT_SUFFIX, path + TRANSCRIPT_SUFFIX])
        thumb = _sibling(
            listing,
            lower_index,
            [stem + e for e in IMAGE_EXTS] + [path + e for e in IMAGE_EXTS],
        )
        sidecar_text, sidecar_too_big = read_details(listing, sidecar) if sidecar else (None, False)
        records.append(
            {
                "path": path,
                "file": repo_file,
                "mime": mime,
                "risky": ext.lower() in RISKY_VIDEO_TYPES,
                "sidecar": sidecar,
                "sidecar_text": sidecar_text,
                "sidecar_too_big": sidecar_too_big,
                "thumb": thumb,
                "transcript": transcript,
                "date": listing.dates.get(path),
            }
        )
    return records


def materialise(listing: Listing, repo_file: RepoFile, dest: Path) -> Optional[Path]:
    """Get the real bytes of a file for ffmpeg. Returns a path, or None if unavailable.

    In a blobless clone this downloads the one blob. LFS pointers are
    resolved with ``git lfs smudge`` when git-lfs is installed.
    """
    if repo_file.disk is not None and not read_lfs_pointer(repo_file.disk):
        return repo_file.disk
    if listing.kind != "git" or not repo_file.blob:
        return None
    try:
        data = _git(listing.root, "cat-file", "blob", repo_file.blob)
    except RuntimeError:
        return None
    if data.startswith(LFS_POINTER_PREFIX):
        try:
            result = subprocess.run(
                ["git", "-C", str(listing.root), "lfs", "smudge"],
                input=data,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                check=False,
            )
        except OSError:
            return None
        if result.returncode != 0 or result.stdout.startswith(LFS_POINTER_PREFIX):
            return None
        data = result.stdout
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    return dest
