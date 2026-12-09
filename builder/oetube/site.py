"""Assemble the static site: copy it, stamp deployment settings in, and verify it.

Everything deployment-specific comes from environment variables (GitLab CI/CD
variables), so the repository itself never holds a hostname, project path or
banner text.
"""

from __future__ import annotations

import html
import re
import shutil
import urllib.parse
from pathlib import Path
from typing import Dict, List, Mapping

THEMES = ("system", "light", "dark", "geocities", "crayon", "sketch")
DELIVERY_MODES = ("query-token", "header-proxy", "download")
TOKEN_STORAGE = ("session", "local")
# Where the viewer's browser reads a transcript from: the videos project
# (with the viewer's own GitLab access) or a copy made inside this site.
TRANSCRIPT_MODES = ("gitlab", "site")
DEFAULT_BANNER = "Set OETUBE_BANNER_TEXT to configure this banner"

# Files whose text is checked for references to other hosts.
CODE_EXTS = (".html", ".css", ".js", ".mjs", ".svg", ".webmanifest", ".txt")
# Hosts that are only identifiers (XML namespaces), this machine, or names
# under top-level domains reserved so that they can never resolve.
HARMLESS_HOSTS = re.compile(r"^(www\.w3\.org|localhost|127\.0\.0\.1|.*\.(example|invalid|test))$")
_URL_RE = re.compile(r"https?://([A-Za-z0-9.-]+)(:\d+)?[^\s\"'<>)\\]*")
_PROTOCOL_RELATIVE_RE = re.compile(r"[\"'(=]\s*//([A-Za-z0-9-]+\.[A-Za-z0-9.-]+)")


def split_list(value: str) -> List[str]:
    return [item for item in re.split(r"[\s,]+", value or "") if item]


def origin_of(url: str) -> str:
    parts = urllib.parse.urlsplit(url.strip())
    if parts.scheme not in ("http", "https") or not parts.netloc:
        return ""
    return "%s://%s" % (parts.scheme, parts.netloc)


def _choice(env: Mapping[str, str], name: str, allowed, default: str, problems: List[str]) -> str:
    value = (env.get(name) or "").strip().lower() or default
    if value not in allowed:
        problems.append("%s must be one of %s (got '%s')" % (name, ", ".join(allowed), value))
        return default
    return value


def client_config(env: Mapping[str, str], build_time: str, problems: List[str]) -> Dict[str, object]:
    """The non-secret settings the browser needs. Written to config.json."""
    gitlab_url = (env.get("OETUBE_GITLAB_URL") or env.get("CI_SERVER_URL") or "").strip().rstrip("/")
    confluence_url = (env.get("OETUBE_CONFLUENCE_URL") or "").strip().rstrip("/")
    for name, value in (("OETUBE_GITLAB_URL", gitlab_url), ("OETUBE_CONFLUENCE_URL", confluence_url)):
        if value and not origin_of(value):
            problems.append("%s must be an http(s) URL" % name)
    extra_hosts = []
    for host in split_list(env.get("OETUBE_EXTRA_MEDIA_HOSTS") or ""):
        if origin_of(host) != host.rstrip("/"):
            problems.append("OETUBE_EXTRA_MEDIA_HOSTS entry '%s' must be an origin like https://host" % host)
        else:
            extra_hosts.append(host.rstrip("/"))
    return {
        "version": 1,
        "defaultTheme": _choice(env, "OETUBE_DEFAULT_THEME", THEMES, "system", problems),
        "gitlab": {
            "url": gitlab_url,
            "project": (env.get("OETUBE_VIDEOS_PROJECT") or "").strip().strip("/"),
            "oauthAppId": (env.get("OETUBE_OAUTH_APP_ID") or "").strip(),
            "scope": (env.get("OETUBE_OAUTH_SCOPE") or "read_repository").strip(),
            "delivery": _choice(env, "OETUBE_MEDIA_DELIVERY", DELIVERY_MODES, "query-token", problems),
            "tokenStorage": _choice(env, "OETUBE_TOKEN_STORAGE", TOKEN_STORAGE, "session", problems),
        },
        "confluence": {"url": confluence_url},
        "transcripts": _choice(env, "OETUBE_TRANSCRIPTS", TRANSCRIPT_MODES, "gitlab", problems),
        "extraMediaHosts": extra_hosts,
        "build": {
            "time": build_time,
            "pipeline": (env.get("CI_PIPELINE_ID") or "").strip(),
            "commit": (env.get("CI_COMMIT_SHORT_SHA") or "").strip(),
        },
    }


def banner_texts(env: Mapping[str, str], fallback: str = DEFAULT_BANNER) -> Dict[str, str]:
    shared = (env.get("OETUBE_BANNER_TEXT") or "").strip()
    top = (env.get("OETUBE_BANNER_TEXT_TOP") or "").strip() or shared or fallback
    bottom = (env.get("OETUBE_BANNER_TEXT_BOTTOM") or "").strip() or shared or fallback
    return {"top": top, "bottom": bottom}


def allowed_origins(config: Mapping[str, object]) -> List[str]:
    origins = [
        origin_of(config["gitlab"]["url"]),  # type: ignore[index]
        origin_of(config["confluence"]["url"]),  # type: ignore[index]
    ]
    origins += list(config.get("extraMediaHosts") or [])  # type: ignore[arg-type]
    return [origin for origin in origins if origin]


def content_security_policy(config: Mapping[str, object]) -> str:
    """Only this site, plus the configured GitLab and Confluence hosts."""
    gitlab = origin_of(config["gitlab"]["url"])  # type: ignore[index]
    media = ["'self'", "blob:"] + allowed_origins(config)
    connect = ["'self'"] + ([gitlab] if gitlab else [])
    return "; ".join(
        [
            "default-src 'none'",
            "script-src 'self'",
            "style-src 'self'",
            "img-src 'self' data: blob:",
            "font-src 'self'",
            "media-src " + " ".join(dict.fromkeys(media)),
            "connect-src " + " ".join(connect),
            "worker-src 'self'",
            "manifest-src 'self'",
            "base-uri 'none'",
            "form-action 'none'",
        ]
    )


def copy_site(source: Path, out_dir: Path) -> None:
    if out_dir.exists():
        shutil.rmtree(str(out_dir))
    shutil.copytree(str(source), str(out_dir))


_CSP_RE = re.compile(r'(<meta\s+http-equiv="Content-Security-Policy"\s+content=")[^"]*(")', re.I)
_THEME_RE = re.compile(r'(<html\b[^>]*\bdata-default-theme=")[^"]*(")', re.I)


def _replace_marker(text: str, name: str, value: str) -> str:
    pattern = re.compile(r"(<!--oetube:%s-->).*?(<!--/oetube:%s-->)" % (name, name), re.S)
    return pattern.sub(lambda m: m.group(1) + html.escape(value) + m.group(2), text)


def stamp_html(out_dir: Path, config: Mapping[str, object], banners: Mapping[str, str]) -> List[str]:
    """Write the CSP, default theme and banner text into every HTML page."""
    problems: List[str] = []
    # The policy contains single quotes ('self'); they are fine inside a
    # double-quoted attribute, so only the characters that could end it are escaped.
    csp = html.escape(content_security_policy(config), quote=False).replace('"', "&quot;")
    for page in sorted(out_dir.glob("*.html")):
        text = page.read_text("utf-8")
        text, count = _CSP_RE.subn(lambda m: m.group(1) + csp + m.group(2), text)
        if count != 1:
            problems.append("%s: expected exactly one Content-Security-Policy meta tag" % page.name)
        text = _THEME_RE.sub(lambda m: m.group(1) + str(config["defaultTheme"]) + m.group(2), text)
        for name in ("banner-top", "banner-bottom"):
            if "<!--oetube:%s-->" % name not in text:
                problems.append("%s: banner marker %s is missing" % (page.name, name))
        text = _replace_marker(text, "banner-top", banners["top"])
        text = _replace_marker(text, "banner-bottom", banners["bottom"])
        page.write_text(text, "utf-8")
    return problems


def offline_violations(out_dir: Path, allowed: List[str]) -> List[str]:
    """References from the site's own code to hosts that are not configured.

    catalog.json is not scanned: links inside video descriptions are content
    the viewer may click, not something the page loads.
    """
    allowed_hosts = {urllib.parse.urlsplit(origin).netloc.lower() for origin in allowed}
    violations: List[str] = []
    for path in sorted(out_dir.rglob("*")):
        if not path.is_file() or path.suffix.lower() not in CODE_EXTS:
            continue
        text = path.read_text("utf-8", "replace")
        for line_no, line in enumerate(text.split("\n"), 1):
            hosts = [m.group(1) + (m.group(2) or "") for m in _URL_RE.finditer(line)]
            hosts += [m.group(1) for m in _PROTOCOL_RELATIVE_RE.finditer(line)]
            for host in hosts:
                bare = host.lower().split(":")[0]
                if host.lower() in allowed_hosts or bare in allowed_hosts or HARMLESS_HOSTS.match(bare):
                    continue
                violations.append("%s:%d refers to %s" % (path.relative_to(out_dir).as_posix(), line_no, host))
    return violations


def secret_leaks(out_dir: Path, secrets: Mapping[str, str]) -> List[str]:
    """Defence in depth: no build-time secret may appear anywhere in the output."""
    needles = {name: value.encode("utf-8") for name, value in secrets.items() if value and len(value) >= 8}
    leaks: List[str] = []
    if not needles:
        return leaks
    for path in sorted(out_dir.rglob("*")):
        if not path.is_file() or path.stat().st_size > 20 * 1024 * 1024:
            continue
        data = path.read_bytes()
        for name, needle in needles.items():
            if needle in data:
                leaks.append("%s contains the value of %s" % (path.relative_to(out_dir).as_posix(), name))
    return leaks
