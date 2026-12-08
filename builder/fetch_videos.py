#!/usr/bin/env python3
"""Fetch the videos project for the catalogue build, without the videos.

The clone is "blobless" and sparse: git downloads the history and file
names, then only the small files the build reads (sidecar .md files and
thumbnail images). Video files are listed but never downloaded, so this
stays fast however large the library gets.

Environment:
  OETUBE_VIDEOS_PROJECT   path of the videos project, e.g. group/videos (required)
  OETUBE_GITLAB_URL       GitLab base URL (defaults to CI_SERVER_URL)
  OETUBE_VIDEOS_REF       branch or tag to read (defaults to the default branch)
  OETUBE_VIDEOS_TOKEN     optional read token; without it the CI job token is used
  OETUBE_VIDEOS_TOKEN_USER  user name that goes with that token (default oauth2)
  OETUBE_VIDEOS_REPO_URL  full clone URL, overriding all of the above (testing)
  OETUBE_CA_BUNDLE        certificate bundle for an internal authority (defaults
                          to the runner's CI_SERVER_TLS_CA_FILE)
"""

from __future__ import annotations

import argparse
import os
import shutil
import subprocess
import sys
import urllib.parse
from pathlib import Path
from typing import Dict, List, Optional, Tuple

SPARSE_EXTENSIONS = ("md", "jpg", "jpeg", "png", "webp", "gif")


def clone_url(env: Dict[str, str]) -> Tuple[str, str, List[str]]:
    """Return (url, url safe to print, secrets to scrub from output)."""
    explicit = (env.get("OETUBE_VIDEOS_REPO_URL") or "").strip()
    if explicit:
        return explicit, explicit, []
    project = (env.get("OETUBE_VIDEOS_PROJECT") or "").strip().strip("/")
    base = (env.get("OETUBE_GITLAB_URL") or env.get("CI_SERVER_URL") or "").strip().rstrip("/")
    if not project:
        raise SystemExit("error: OETUBE_VIDEOS_PROJECT is not set (the path of the videos project, e.g. group/videos)")
    if not base:
        raise SystemExit("error: OETUBE_GITLAB_URL is not set and CI_SERVER_URL is not available")
    parts = urllib.parse.urlsplit(base)
    if parts.scheme not in ("http", "https") or not parts.netloc:
        raise SystemExit("error: the GitLab URL must be an http(s) URL")
    token = (env.get("OETUBE_VIDEOS_TOKEN") or "").strip()
    user = (env.get("OETUBE_VIDEOS_TOKEN_USER") or "oauth2").strip()
    if not token:
        token = (env.get("CI_JOB_TOKEN") or "").strip()
        user = "gitlab-ci-token"
    path = "%s/%s.git" % (parts.path.rstrip("/"), project)
    shown = "%s://%s%s" % (parts.scheme, parts.netloc, path)
    if not token:
        return shown, shown, []
    credentials = "%s:%s@" % (urllib.parse.quote(user, safe=""), urllib.parse.quote(token, safe=""))
    return "%s://%s%s%s" % (parts.scheme, credentials, parts.netloc, path), shown, [token, urllib.parse.quote(token, safe="")]


def _run(args: List[str], secrets: List[str], env: Dict[str, str]) -> None:
    result = subprocess.run(args, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=env, check=False)
    output = result.stdout.decode("utf-8", "replace")
    for secret in secrets:
        if secret:
            output = output.replace(secret, "***")
    if output.strip():
        print(output.strip())
    if result.returncode != 0:
        raise SystemExit("error: git %s failed (exit %d)" % (args[1] if len(args) > 1 else "", result.returncode))


def fetch(dest: Path, environ: Optional[Dict[str, str]] = None) -> None:
    env = dict(os.environ if environ is None else environ)
    url, shown, secrets = clone_url(env)
    ref = (env.get("OETUBE_VIDEOS_REF") or "").strip()

    dest = dest.resolve()
    cwd = Path.cwd().resolve()
    if dest == cwd or cwd not in dest.parents:
        raise SystemExit("error: --dest must be a directory inside the current directory")
    if dest.exists():
        shutil.rmtree(str(dest))

    git_env = dict(env)
    git_env["GIT_LFS_SKIP_SMUDGE"] = "1"
    git_env["GIT_TERMINAL_PROMPT"] = "0"
    # GitLab with a certificate from an internal authority: use the bundle the
    # runner provides (or the one configured for OETube) unless git already has one.
    ca_bundle = (env.get("OETUBE_CA_BUNDLE") or env.get("CI_SERVER_TLS_CA_FILE") or "").strip()
    if ca_bundle and not env.get("GIT_SSL_CAINFO") and os.path.isfile(ca_bundle):
        git_env["GIT_SSL_CAINFO"] = ca_bundle

    print("Fetching %s%s (file names and metadata only)" % (shown, " at " + ref if ref else ""))
    clone = ["git", "clone", "--quiet", "--filter=blob:none", "--no-checkout"]
    if ref:
        clone += ["--branch", ref]
    _run(clone + [url, str(dest)], secrets, git_env)

    _run(["git", "-C", str(dest), "config", "core.sparseCheckout", "true"], secrets, git_env)
    patterns = []
    for ext in SPARSE_EXTENSIONS:
        patterns += ["*." + ext, "*." + ext.upper()]
    info = dest / ".git" / "info"
    info.mkdir(parents=True, exist_ok=True)
    (info / "sparse-checkout").write_text("\n".join(patterns) + "\n", "utf-8")
    _run(["git", "-C", str(dest), "read-tree", "-mu", "HEAD"], secrets, git_env)
    print("Fetched into %s" % dest)


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Fetch the OETube videos project without downloading the videos.")
    parser.add_argument("--dest", default=".oetube-videos", help="where to put the checkout")
    args = parser.parse_args(argv)
    fetch(Path(args.dest))
    return 0


if __name__ == "__main__":
    sys.exit(main())
