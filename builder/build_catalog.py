#!/usr/bin/env python3
"""Build the OETube site: catalogue, thumbnails and stamped HTML.

Typical pipeline use (see .gitlab-ci.yml):

    python3 builder/fetch_videos.py --dest .oetube-videos
    python3 builder/build_catalog.py --videos-dir .oetube-videos --out public

Local demo with the bundled sample content:

    python3 builder/build_catalog.py --demo --out public
    python3 tools/serve.py public

Settings come from OETUBE_* environment variables; docs/SETUP.md lists them.
"""

from __future__ import annotations

import argparse
import datetime as _dt
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path
from typing import Any, Dict, List, Optional

sys.path.insert(0, str(Path(__file__).resolve().parent))

from oetube import __version__, categories, frontmatter, meta, site, source_confluence, source_repo, thumbs  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent
MAX_REPORTED_WARNINGS = 200
MAX_TRANSCRIPT_BYTES = 2 * 1024 * 1024
# Descriptions are shown on the watch page and searched on every page; a
# longer one is cut, so one file cannot make the catalogue huge.
MAX_DESCRIPTION_CHARS = 50000


class Report:
    def __init__(self) -> None:
        self.warnings: List[str] = []
        self.errors: List[str] = []

    def warn(self, where: str, message: str) -> None:
        self.warnings.append("%s: %s" % (where, message) if where else message)

    def error(self, message: str) -> None:
        self.errors.append(message)


def _truthy(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


def _override_fields(content_dir: Optional[Path], relative: str, report: Report) -> Dict[str, Any]:
    """Central override for one video: content/metadata/<relative>.md"""
    if content_dir is None:
        return {}
    path = content_dir / "metadata" / (relative + ".md")
    if not path.is_file():
        return {}
    raw, body, warnings = frontmatter.parse(path.read_text("utf-8", "replace"))
    fields, more = meta.interpret(raw, body)
    for message in warnings + more:
        report.warn("metadata/%s.md" % relative, message)
    return fields


def _resolve_categories(names: List[str], index: categories.CategoryIndex, where: str, report: Report) -> List[str]:
    resolved: List[str] = []
    for name in names:
        cat_id = index.resolve(name)
        if cat_id is None:
            report.warn(where, "category '%s' is not in the category list" % name)
        elif cat_id not in resolved:
            resolved.append(cat_id)
    return resolved or [categories.UNCATEGORISED["id"]]


def _video(video_id: str, source: str, fields: Dict[str, Any], index, where: str, report: Report) -> Dict[str, Any]:
    _limit_description(fields, where, report)
    return {
        "id": video_id,
        "source": source,
        "title": fields.get("title") or video_id,
        "categories": _resolve_categories(fields.get("categories") or [], index, where, report),
        "tags": fields.get("tags") or [],
        "models": fields.get("models") or [],
        "date": fields.get("date"),
        "description": fields.get("description") or "",
        "duration": fields.get("duration"),
        "size": None,
        "thumb": None,
        "transcript": None,
        "media": {},
    }


def _media_ext(source: Path, mime: str) -> str:
    """A video extension for a copied file: its own if it is a known video type, else one for its MIME type."""
    ext = source.suffix.lower()
    if ext in source_repo.VIDEO_TYPES:
        return ext
    for known, known_mime in source_repo.VIDEO_TYPES.items():
        if known_mime == mime:
            return known
    return ".bin"


def _looks_like_markup(source: Path) -> bool:
    """True if a file opens like HTML or XML, which a web server may serve as a page."""
    try:
        with source.open("rb") as handle:
            head = handle.read(512)
    except OSError:
        return True
    return head.lstrip().startswith(b"<")


def _bake(source: Path, out_dir: Path, video_id: str, mime: str) -> Optional[str]:
    """Copy a video into the site; None if the file is not one.

    A web server that does not know a file's extension guesses its type from
    the first bytes, so a "video" that opens like a web page is not copied.
    """
    if _looks_like_markup(source):
        return None
    media_dir = out_dir / "media"
    media_dir.mkdir(parents=True, exist_ok=True)
    name = thumbs.stable_name(video_id, _media_ext(source, mime))
    shutil.copyfile(str(source), str(media_dir / name))
    return "media/" + name


def _limit_description(fields: Dict[str, Any], where: str, report: Report) -> None:
    description = fields.get("description")
    if isinstance(description, str) and len(description) > MAX_DESCRIPTION_CHARS:
        report.warn(where, "the description is over %d characters; cut short" % MAX_DESCRIPTION_CHARS)
        fields["description"] = description[:MAX_DESCRIPTION_CHARS].rstrip() + "…"


def _publish_thumb(local: Optional[Path], out_dir: Path, video: Dict[str, Any], where: str, report: Report) -> None:
    """Copy a thumbnail into the site if it really is an image; warn if not."""
    if local is None:
        report.warn(where, "thumbnail could not be read (LFS without git-lfs?); skipped")
        return
    copied, problem = thumbs.copy_image(local, out_dir / "thumbs", video["id"])
    if copied:
        video["thumb"] = copied
    else:
        report.warn(where, "thumbnail %s; skipped" % problem)


def _transcript(listing, transcript_file, video_id: str, ref: str, in_site: bool, out_dir: Path, report: Report) -> Optional[Dict[str, Any]]:
    """Where the viewer's browser will read this video's transcript from."""
    where = transcript_file.path
    if transcript_file.size == 0:
        report.warn(where, "the transcript is empty; ignored")
        return None
    if transcript_file.size is not None and transcript_file.size > MAX_TRANSCRIPT_BYTES:
        report.warn(where, "the transcript is over 2 MB; left out")
        return None
    if not in_site:
        # Read from the videos project when the page is viewed, with the
        # viewer's own GitLab access, exactly like the video itself.
        return {"type": "gitlab", "path": transcript_file.path, "ref": ref}
    text = source_repo.read_text(listing, transcript_file)
    if text is None:
        report.warn(where, "the transcript could not be read (is it stored in LFS?); left out")
        return None
    data = text.encode("utf-8")
    if not text.strip():
        report.warn(where, "the transcript is empty; ignored")
        return None
    if len(data) > MAX_TRANSCRIPT_BYTES:
        report.warn(where, "the transcript is over 2 MB; left out")
        return None
    # Published as JSON, never as the uploaded file: a server that does not
    # know ".md" guesses the type from the first bytes, so a transcript that
    # opens like a web page would be served as one, on this site's origin.
    folder = out_dir / "transcripts"
    folder.mkdir(parents=True, exist_ok=True)
    name = thumbs.stable_name(video_id, ".json")
    (folder / name).write_text(json.dumps({"text": text}, ensure_ascii=False), "utf-8")
    return {"type": "file", "url": "transcripts/" + name}


def build_repo_videos(args, env, index, report: Report, out_dir: Path, work_dir: Path, transcripts: str = "gitlab") -> List[Dict[str, Any]]:
    root = Path(args.videos_dir).resolve()
    if not root.is_dir():
        report.error("videos directory %s does not exist" % root)
        return []
    subdir = (args.videos_subdir or env.get("OETUBE_VIDEOS_DIR") or "").strip("/")
    listing = source_repo.scan(root, subdir)
    ref = (env.get("OETUBE_VIDEOS_REF") or "").strip() or listing.ref or listing.commit or "HEAD"
    use_ffmpeg = (args.ffmpeg_thumbs or _truthy(env.get("OETUBE_FFMPEG_THUMBS"))) and thumbs.ffmpeg_available()
    if (args.ffmpeg_thumbs or _truthy(env.get("OETUBE_FFMPEG_THUMBS"))) and not use_ffmpeg:
        report.warn("", "ffmpeg thumbnails were requested but ffmpeg/ffprobe are not installed in this image")
    cache_dir = Path(args.cache_dir)
    videos: List[Dict[str, Any]] = []

    for record in source_repo.collect_videos(listing):
        path: str = record["path"]  # type: ignore[assignment]
        repo_file: source_repo.RepoFile = record["file"]  # type: ignore[assignment]
        defaults = meta.defaults_from_filename(path)
        if "date" not in defaults and record["date"]:
            defaults["date"] = record["date"]

        sidecar_fields: Dict[str, Any] = {}
        if record["sidecar"] is not None:
            sidecar_path = record["sidecar"].path  # type: ignore[union-attr]
            if record["sidecar_too_big"]:
                report.warn(sidecar_path, "the details file is over 1 MB; ignored")
            elif record["sidecar_text"] is None:
                report.warn(sidecar_path, "could not be read (is it stored in LFS?); ignored")
            else:
                raw, body, warnings = frontmatter.parse(record["sidecar_text"])  # type: ignore[arg-type]
                sidecar_fields, more = meta.interpret(raw, body)
                for message in warnings + more:
                    report.warn(sidecar_path, message)

        fields = meta.merge_layers(defaults, sidecar_fields, _override_fields(args.content_dir, "gitlab/" + path, report))
        if fields.get("hidden"):
            continue
        video_id = "gl:" + (fields.get("id") or path)
        video = _video(video_id, "gitlab", fields, index, path, report)
        video["size"] = repo_file.size
        if record["risky"]:
            report.warn(path, "this format often will not play in browsers; MP4 (H.264) or WebM is safer")

        # Thumbnail: the one named in metadata, else an image with the same name.
        # Only image files may be named: anything else would be downloaded for
        # nothing, and is refused by copy_image() anyway.
        thumb_file = record["thumb"]
        named = fields.get("thumbnail")
        if named:
            folder = os.path.dirname(path)
            target = named.lstrip("/") if named.startswith("/") else os.path.normpath(os.path.join(folder, named)).replace("\\", "/")
            if os.path.splitext(target)[1].lower() not in source_repo.IMAGE_EXTS:
                report.warn(path, "thumbnail '%s' is not a .jpg, .jpeg, .png, .webp or .gif file; ignored" % named)
            elif target in listing.files:
                thumb_file = listing.files[target]
            else:
                report.warn(path, "thumbnail '%s' was not found in the videos project" % named)
        if thumb_file is not None:
            local = source_repo.materialise(listing, thumb_file, work_dir / "thumb-src.img")
            _publish_thumb(local, out_dir, video, thumb_file.path, report)

        local_video: Optional[Path] = None
        if args.bake_media or (use_ffmpeg and (video["thumb"] is None or video["duration"] is None)):
            ext = os.path.splitext(path)[1]
            key = repo_file.blob or "%s:%s" % (path, repo_file.size)
            frame, facts = thumbs.cached_frame(cache_dir, key)
            cached = use_ffmpeg and frame.is_file() and facts.is_file() and not args.bake_media
            if cached:
                if video["duration"] is None:
                    video["duration"] = thumbs.read_cached_duration(facts)
            else:
                local_video = source_repo.materialise(listing, repo_file, work_dir / ("video" + ext))
                if local_video is None:
                    report.warn(path, "video bytes are not available to the build (LFS without git-lfs?)")
                elif use_ffmpeg:
                    duration = thumbs.probe_duration(local_video)
                    thumbs.write_cached_duration(facts, duration)
                    if video["duration"] is None:
                        video["duration"] = duration
                    if not frame.is_file():
                        thumbs.grab_frame(local_video, frame, duration)
            if use_ffmpeg and video["thumb"] is None and frame.is_file():
                _publish_thumb(frame, out_dir, video, path + " (frame)", report)

        if record["transcript"] is not None:
            in_site = args.bake_media or transcripts == "site"
            video["transcript"] = _transcript(listing, record["transcript"], video_id, ref, in_site, out_dir, report)

        if args.bake_media:
            if local_video is None:
                report.error("%s: cannot copy this video into the site" % path)
                continue
            url = _bake(local_video, out_dir, video_id, str(record["mime"]))
            if url is None:
                report.warn(path, "the video file looks like a web page, not a video; left out")
                continue
            video["media"] = {"type": "file", "url": url, "mime": record["mime"]}
        else:
            video["media"] = {"type": "gitlab", "path": path, "ref": ref, "mime": record["mime"]}
        videos.append(video)
    return videos


def build_confluence_videos(args, env, index, report: Report, out_dir: Path, work_dir: Path) -> List[Dict[str, Any]]:
    fixture = Path(args.confluence_fixture) if args.confluence_fixture else None
    page_ids = site.split_list(env.get("OETUBE_CONFLUENCE_PAGE_IDS") or "")
    if fixture is not None and not page_ids:
        page_ids = sorted(p.stem.split("-", 1)[1] for p in fixture.glob("content-*.json"))
    if not page_ids:
        return []
    base_url = (env.get("OETUBE_CONFLUENCE_URL") or "").strip()
    if fixture is None and not base_url:
        report.error("OETUBE_CONFLUENCE_PAGE_IDS is set but OETUBE_CONFLUENCE_URL is not")
        return []
    try:
        client = source_confluence.Client(
            base_url=base_url,
            token=env.get("OETUBE_CONFLUENCE_TOKEN") or "",
            cafile=env.get("OETUBE_CA_BUNDLE") or None,
            fixture_dir=fixture,
        )
        records = source_confluence.collect(client, page_ids)
    except source_confluence.ConfluenceError as error:
        # A Confluence outage should not take the GitLab videos down with it.
        if _truthy(env.get("OETUBE_CONFLUENCE_REQUIRED")):
            report.error("Confluence: %s" % error)
        else:
            report.warn("Confluence", "%s; Confluence videos are left out of this build" % error)
        return []

    videos: List[Dict[str, Any]] = []
    for record in records:
        page_id = record["page_id"]
        if "orphan_row" in record:
            report.warn(
                "Confluence page %s" % page_id,
                "the table lists '%s' but the page has no video attachment with that name" % record["orphan_row"],
            )
            continue
        filename = record["filename"]
        where = "Confluence page %s, %s" % (page_id, filename)
        defaults = meta.defaults_from_filename(filename)
        if "date" not in defaults and record["date"]:
            date = meta.normalise_date(record["date"])
            if date:
                defaults["date"] = date
        if record["labels"]:
            defaults["tags"] = meta.clean_tags(record["labels"])
        if record["comment"]:
            defaults["description"] = record["comment"]
        table_fields, warnings = meta.interpret(record["table"])
        for message in warnings:
            report.warn(where, message)
        override = _override_fields(args.content_dir, "confluence/%s/%s" % (page_id, filename), report)
        fields = meta.merge_layers(defaults, table_fields, override)
        if fields.get("hidden"):
            continue
        video_id = "cf:%s:%s" % (page_id, fields.get("id") or filename)
        video = _video(video_id, "confluence", fields, index, where, report)
        video["size"] = record["size"]

        if record["thumb_filename"]:
            # Downloaded outside the site first: it is only published if it
            # really is an image.
            local = work_dir / "confluence-thumb.img"
            fetched = client.fetch_file(
                source_confluence.canonical_download(page_id, record["thumb_filename"]),
                record["thumb_filename"],
                local,
            )
            if fetched:
                _publish_thumb(local, out_dir, video, "%s, %s" % (where, record["thumb_filename"]), report)

        baked = client.fixture_file(filename) if args.bake_media else None
        if baked is not None:
            url = _bake(baked, out_dir, video_id, record["mime"])
            if url is None:
                report.warn(where, "the video file looks like a web page, not a video; left out")
                continue
            video["media"] = {"type": "file", "url": url, "mime": record["mime"]}
        else:
            video["media"] = {
                "type": "confluence",
                "pageId": page_id,
                "filename": filename,
                "download": record["download"],
                "mime": record["mime"],
            }
        videos.append(video)
    return videos


def parse_args(argv: Optional[List[str]]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Build the OETube static site.")
    parser.add_argument("--site", default=str(REPO_ROOT / "site"), help="site source directory")
    parser.add_argument("--out", default="public", help="output directory (GitLab Pages publishes 'public')")
    parser.add_argument("--content", default=str(REPO_ROOT / "content"), help="directory with categories.md and metadata/")
    parser.add_argument("--videos-dir", help="checkout of the videos project (made by fetch_videos.py)")
    parser.add_argument("--videos-subdir", help="only look inside this folder of the videos project")
    parser.add_argument("--confluence-fixture", help="read saved Confluence responses from this directory instead of the network")
    parser.add_argument("--bake-media", action="store_true", help="copy video files into the site (demo and local use)")
    parser.add_argument("--ffmpeg-thumbs", action="store_true", help="grab thumbnails and durations with ffmpeg when available")
    parser.add_argument("--cache-dir", default=".oetube-cache", help="where generated thumbnails are cached between builds")
    parser.add_argument("--strict", action="store_true", help="treat warnings as failures")
    parser.add_argument("--demo", action="store_true", help="build with the bundled sample content in mock/")
    return parser.parse_args(argv)


def main(argv: Optional[List[str]] = None, environ: Optional[Dict[str, str]] = None) -> int:
    args = parse_args(argv)
    env = dict(os.environ if environ is None else environ)
    report = Report()

    if args.demo:
        args.videos_dir = args.videos_dir or str(REPO_ROOT / "mock" / "videos")
        args.confluence_fixture = args.confluence_fixture or str(REPO_ROOT / "mock" / "confluence")
        args.content = str(REPO_ROOT / "mock" / "content")
        args.bake_media = True
        env.setdefault("OETUBE_BANNER_TEXT", "DEMO — SAMPLE DATA ONLY")

    args.content_dir = Path(args.content) if args.content and Path(args.content).is_dir() else None
    out_dir = Path(args.out).resolve()
    site_dir = Path(args.site).resolve()
    if out_dir == site_dir or site_dir in out_dir.parents or out_dir in site_dir.parents or out_dir == REPO_ROOT:
        print("error: --out must not be the site directory, inside it, or the repository root", file=sys.stderr)
        return 1

    cats_file = categories.find_categories_file(args.content_dir, REPO_ROOT / "content")
    cat_list = categories.parse_categories(cats_file.read_text("utf-8")) if cats_file else []
    if not cat_list:
        report.warn("", "no category list found; every video will be Uncategorised")
    index = categories.CategoryIndex(cat_list)

    build_time = _dt.datetime.now(_dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")
    config_problems: List[str] = []
    config = site.client_config(env, build_time, config_problems)
    for problem in config_problems:
        report.error(problem)

    site.copy_site(site_dir, out_dir)

    videos: List[Dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="oetube-") as work:
        if args.videos_dir:
            videos += build_repo_videos(args, env, index, report, out_dir, Path(work), str(config["transcripts"]))
        videos += build_confluence_videos(args, env, index, report, out_dir, Path(work))

    unique: Dict[str, Dict[str, Any]] = {}
    for video in videos:
        if video["id"] in unique:
            report.warn(video["id"], "two videos have this ID; the second is left out")
            continue
        unique[video["id"]] = video
    videos = sorted(unique.values(), key=lambda v: v["title"].casefold())
    videos.sort(key=lambda v: v["date"] or "", reverse=True)

    if not videos:
        report.warn("", "the catalogue is empty; check OETUBE_VIDEOS_PROJECT and OETUBE_CONFLUENCE_PAGE_IDS")
    needs_gitlab = any(v["media"].get("type") == "gitlab" for v in videos)
    if needs_gitlab:
        for name, value in (
            ("OETUBE_VIDEOS_PROJECT", config["gitlab"]["project"]),
            ("OETUBE_GITLAB_URL (or CI_SERVER_URL)", config["gitlab"]["url"]),
            ("OETUBE_OAUTH_APP_ID", config["gitlab"]["oauthAppId"]),
        ):
            if not value:
                report.warn("", "%s is not set, so GitLab videos will be listed but cannot be played" % name)
    if any(v["media"].get("type") == "confluence" for v in videos) and not config["confluence"]["url"]:
        report.warn("", "OETUBE_CONFLUENCE_URL is not set, so Confluence videos cannot be played")

    used = {cat for video in videos for cat in video["categories"]}
    catalogue_categories = list(cat_list)
    if categories.UNCATEGORISED["id"] in used:
        catalogue_categories.append(dict(categories.UNCATEGORISED))

    for problem in site.stamp_html(out_dir, config, site.banner_texts(env)):
        report.error(problem)

    catalogue = {
        "version": 1,
        "generatedAt": build_time,
        "builder": __version__,
        "categories": catalogue_categories,
        "videos": videos,
        "build": {
            "warnings": report.warnings[:MAX_REPORTED_WARNINGS],
            "warningCount": len(report.warnings),
            "sources": {
                "gitlab": sum(1 for v in videos if v["source"] == "gitlab"),
                "confluence": sum(1 for v in videos if v["source"] == "confluence"),
            },
        },
    }
    (out_dir / "catalog.json").write_text(json.dumps(catalogue, ensure_ascii=False, indent=1), "utf-8")
    (out_dir / "config.json").write_text(json.dumps(config, ensure_ascii=False, indent=1), "utf-8")

    for violation in site.offline_violations(out_dir, site.allowed_origins(config)):
        report.error("offline check: %s" % violation)
    secrets = {name: env.get(name, "") for name in ("OETUBE_CONFLUENCE_TOKEN", "OETUBE_VIDEOS_TOKEN", "CI_JOB_TOKEN")}
    for leak in site.secret_leaks(out_dir, secrets):
        report.error("secret check: %s" % leak)

    print("OETube build: %d videos (%d GitLab, %d Confluence), %d categories" % (
        len(videos), catalogue["build"]["sources"]["gitlab"], catalogue["build"]["sources"]["confluence"], len(cat_list)))
    print("Output: %s" % out_dir)
    pages_url = (env.get("CI_PAGES_URL") or "").rstrip("/")
    if pages_url:
        print("OAuth redirect URI to register: %s/" % pages_url)
    for warning in report.warnings:
        print("warning: %s" % warning)
    for error in report.errors:
        print("error: %s" % error, file=sys.stderr)
    if report.errors:
        return 1
    if report.warnings and (args.strict or _truthy(env.get("OETUBE_STRICT"))):
        print("error: warnings are treated as failures (strict mode)", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
