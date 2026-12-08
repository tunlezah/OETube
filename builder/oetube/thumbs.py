"""Thumbnails: copy an image that sits next to the video, or grab a frame with ffmpeg.

ffmpeg is optional. Without it, a video with no image gets a generated
placeholder card in the browser, so nothing here is required for a build.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import subprocess
from pathlib import Path
from typing import Optional, Tuple

MAX_IMAGE_BYTES = 5 * 1024 * 1024


def stable_name(video_id: str, ext: str) -> str:
    digest = hashlib.sha1(video_id.encode("utf-8")).hexdigest()[:16]
    return digest + ext.lower()


def copy_image(source: Path, out_dir: Path, video_id: str) -> Optional[str]:
    """Copy a thumbnail into the site. Returns the site-relative path."""
    if source.stat().st_size > MAX_IMAGE_BYTES:
        return None
    out_dir.mkdir(parents=True, exist_ok=True)
    name = stable_name(video_id, source.suffix)
    shutil.copyfile(str(source), str(out_dir / name))
    return "thumbs/" + name


def ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None and shutil.which("ffprobe") is not None


def probe_duration(video: Path) -> Optional[int]:
    try:
        result = subprocess.run(
            [
                "ffprobe", "-v", "error", "-show_entries", "format=duration",
                "-of", "default=noprint_wrappers=1:nokey=1", str(video),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            check=False,
            timeout=120,
        )
        value = float(result.stdout.decode().strip())
    except (OSError, ValueError, subprocess.TimeoutExpired):
        return None
    return int(round(value)) if value > 0 else None


def grab_frame(video: Path, dest: Path, duration: Optional[int]) -> bool:
    """Write one JPEG frame from roughly 10% into the video."""
    at = max(0.0, min(30.0, (duration or 10) * 0.1))
    dest.parent.mkdir(parents=True, exist_ok=True)
    try:
        result = subprocess.run(
            [
                "ffmpeg", "-nostdin", "-y", "-loglevel", "error",
                "-ss", "%.2f" % at, "-i", str(video),
                "-frames:v", "1", "-vf", "scale=640:-2", "-q:v", "5", str(dest),
            ],
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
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
