"""Thumbnails: copy an image that sits next to the video, or grab a frame with ffmpeg.

ffmpeg is optional. Without it, a video with no image gets a generated
placeholder card in the browser, so nothing here is required for a build.

Anything copied into the site here comes from people who can upload to the
videos project or edit a Confluence page, so only real images get through,
and always under a name and extension the build chooses: a file that is not
a JPEG, PNG, WebP or GIF could otherwise be served as a web page from the
site's own address.
"""

from __future__ import annotations

import hashlib
import json
import math
import os
import shutil
import subprocess
from pathlib import Path
from typing import Dict, List, Optional, Tuple

MAX_IMAGE_BYTES = 5 * 1024 * 1024

# ffmpeg and ffprobe read files that anyone who can upload a video chose.
# They may only open local files, and only in the container formats the site
# plays (MP4/QuickTime, Matroska/WebM, Ogg): no playlists, no concat lists,
# no network. Demuxer names as ffmpeg knows them.
FFMPEG_INPUT_OPTIONS = [
    "-protocol_whitelist", "file",
    "-format_whitelist", "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,ogg",
]
# The only environment variables ffmpeg is given. CI/CD variables, which hold
# the build's tokens, are left out.
FFMPEG_ENV_KEYS = ("PATH", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "LD_LIBRARY_PATH", "SYSTEMROOT")


def stable_name(video_id: str, ext: str) -> str:
    digest = hashlib.sha1(video_id.encode("utf-8")).hexdigest()[:16]
    return digest + ext.lower()


def image_type(data: bytes) -> Optional[str]:
    """The extension for an image, judged by its first bytes, or None if it is not one we publish."""
    if data.startswith(b"\xff\xd8\xff"):
        return ".jpg"
    if data.startswith(b"\x89PNG\r\n\x1a\n"):
        return ".png"
    if data[:6] in (b"GIF87a", b"GIF89a"):
        return ".gif"
    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP":
        return ".webp"
    return None


def copy_image(source: Path, out_dir: Path, video_id: str) -> Tuple[Optional[str], str]:
    """Copy a thumbnail into the site.

    Returns (site-relative path, "") or (None, why it was refused). The copy
    is named after the type found in the file, never after the file's own
    extension.
    """
    try:
        with open(str(source), "rb") as handle:
            data = handle.read(MAX_IMAGE_BYTES + 1)
    except OSError:
        return None, "could not be read"
    if len(data) > MAX_IMAGE_BYTES:
        return None, "is over 5 MB"
    ext = image_type(data)
    if ext is None:
        return None, "is not a JPEG, PNG, WebP or GIF image"
    out_dir.mkdir(parents=True, exist_ok=True)
    name = stable_name(video_id, ext)
    (out_dir / name).write_bytes(data)
    return "thumbs/" + name, ""


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def ffmpeg_env(environ: Optional[Dict[str, str]] = None) -> Dict[str, str]:
    """A minimal environment for ffmpeg: no CI/CD variables, so no tokens."""
    source = os.environ if environ is None else environ
    return {key: source[key] for key in FFMPEG_ENV_KEYS if source.get(key)}


def probe_command(video: Path) -> List[str]:
    return [
        "ffprobe", "-v", "error", *FFMPEG_INPUT_OPTIONS,
        "-show_entries", "format=duration",
        "-of", "default=noprint_wrappers=1:nokey=1", str(video),
    ]


def frame_command(video: Path, dest: Path, at: float) -> List[str]:
    return [
        "ffmpeg", "-nostdin", "-y", "-loglevel", "error",
        *FFMPEG_INPUT_OPTIONS, "-ss", "%.2f" % at, "-i", str(video),
        "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "5", str(dest),
    ]


def probe_duration(video: Path) -> Optional[int]:
    try:
        result = subprocess.run(
            probe_command(video),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=ffmpeg_env(),
            check=False,
            timeout=120,
        )
        value = float(result.stdout.decode().strip())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    # "inf" and "nan" parse as floats; neither is a duration.
    return int(round(value)) if math.isfinite(value) and value > 0 else None


def grab_frame(video: Path, dest: Path, duration: Optional[int]) -> bool:
    """Write one JPEG frame from roughly 10% into the video."""
    at = max(0.0, min(30.0, (duration or 10) * 0.1))
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        result = subprocess.run(
            frame_command(video, dest, at),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=ffmpeg_env(),
            check=False,
            timeout=300,
        )
    except (OSError, subprocess.TimeoutExpired):
        return False
    return result.returncode == 0 and dest.is_file() and dest.stat().st_size > 0


def cached_frame(cache_dir: Path, key: str) -> Tuple[Path, Path]:
    """Where a generated frame and its facts live in the cache, keyed by content."""
    safe = hashlib.sha1(key.encode("utf-8")).hexdigest()
    return cache_dir / (safe + ".jpg"), cache_dir / (safe + ".json")


def read_cached_duration(facts: Path) -> Optional[int]:
    try:
        value = json.loads(facts.read_text("utf-8")).get("duration")
    except (OSError, ValueError):
        return None
    return value if isinstance(value, int) else None


def write_cached_duration(facts: Path, duration: Optional[int]) -> None:
    facts.parent.mkdir(parents=True, exist_ok=True)
    facts.write_text(json.dumps({"duration": duration}), "utf-8")
