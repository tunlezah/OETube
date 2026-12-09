# Working on OETube

There is no build step for the site and nothing to install. The site is
plain HTML, CSS and JavaScript modules; the builder is Python standard
library plus git.

## Layout

```
site/                  the site as served
  index.html           the app shell (banners are static HTML here)
  probe.html           the diagnostics page
  sw.js                service worker for OETUBE_MEDIA_DELIVERY=header-proxy
  css/base.css         layout, Light and Dark themes
  css/geocities.css    the Geocities theme
  css/crayon.css       the Crayon theme
  css/sketch.css       the Hand-drawn theme
  assets/hand/         artwork for those two: paper, lines, doodles
  js/app.js            start-up and routing
  js/data.js           loads config.json and catalog.json
  js/store.js          everything kept in the browser
  js/auth.js, pkce.js  GitLab sign-in (authorization code + PKCE)
  js/media.js          turns a catalogue entry into a playable source
  js/search.js         search, filters, sorting
  js/markdown.js       safe Markdown rendering for descriptions and transcripts
  js/transcript.js     finds, reads and tidies a video's transcript
  js/fx.js             SVG filters that make lines look hand-drawn
  js/frontmatter.js    the details-file format (same rules as the builder)
  js/profile.js        Markdown profile export and import
  js/ui/               header and navigation, pages, player, dialogs
builder/
  build_catalog.py     the build: catalogue, thumbnails, stamped pages, checks
  fetch_videos.py      clones the videos project without the videos
  oetube/              the builder's modules
content/               category list and per-video overrides
mock/                  sample videos project and saved Confluence responses
tools/serve.py         local web server with byte-range support
tools/mock_gitlab.py   stand-in for GitLab sign-in, the file API and Confluence
tests/                 unit tests and browser tests
```

## Run it locally

Sample content, videos copied into the site, no sign-in:

```
python3 builder/build_catalog.py --demo --out public
python3 tools/serve.py public
```

The real flow (sign-in, streaming from "GitLab", Confluence) against the
stand-in server, in three terminals:

```
python3 tools/mock_gitlab.py --port 8090 --videos mock/videos --confluence mock/confluence
```

```
OETUBE_GITLAB_URL=http://127.0.0.1:8090 \
OETUBE_VIDEOS_PROJECT=demo/videos \
OETUBE_OAUTH_APP_ID=mock-app-id \
OETUBE_CONFLUENCE_URL=http://127.0.0.1:8090/confluence \
OETUBE_BANNER_TEXT="LOCAL TEST" \
python3 builder/build_catalog.py --videos-dir mock/videos \
    --confluence-fixture mock/confluence --content mock/content --out public
```

```
python3 tools/serve.py public
```

The stand-in has switches for the awkward cases: `--no-range` (a server that
cannot send part of a file), `--no-cors`, `--no-query-token`,
`--confluence-login`, `--token-ttl`. Try each `OETUBE_MEDIA_DELIVERY` value
by rebuilding with it set.

## Tests

```
python3 -m unittest discover -s tests -p "test_*.py"    # builder, mock server, whole build
node --test tests/js/*.test.js                           # browser-side logic (Node 20+)
node tests/e2e/run.mjs                                    # real browser (needs Playwright)
```

The first is what the pipeline runs; the second runs there too when the job
image has Node. The browser tests build the site against the stand-in
server for each delivery mode, sign in, play and seek, and exercise the
diagnostics page. They are skipped where Playwright is not installed.

## Rules the code keeps to

- **Nothing from outside.** No CDN, fonts, packages or analytics. The build
  scans the site for addresses of hosts that are not configured and fails if
  it finds one (`offline_violations` in `builder/oetube/site.py`).
- **Strict content security policy.** The policy is written into each page
  at build time. It forbids inline scripts and inline styles, so the DOM is
  built with the `h()` helper in `site/js/util.js` and dynamic styles are
  set through `element.style`. `innerHTML` is not used anywhere.
- **Every page carries the banners.** They are static HTML between
  `<!--oetube:banner-top-->` markers, filled in by the build. The build
  fails for a page without them. Full screen expands the page, not the
  video element, so the banners stay visible.
- **Nothing installation-specific in the repository.** Hostnames, project
  paths, application IDs and banner text come from `OETUBE_*` environment
  variables and reach the browser through `config.json`.
- **Secrets never reach the site.** Build-time tokens are used in memory;
  the build scans its output for their values and fails on a match.
- **Only images and text reach the site from uploads.** Thumbnails are
  checked by their first bytes (`image_type` in `builder/oetube/thumbs.py`)
  and named after what they are; nothing an uploader names is ever copied
  under its own extension. Uploaded text is published only inside JSON
  (transcripts, the catalogue): a server that does not know an extension
  such as `.md` guesses the type from the first bytes, and text that opens
  like HTML would then be served as a page on the site's origin.
- **Text from uploads is parsed in linear time.** Descriptions, transcripts,
  details files and profiles can be hostile. A repeated part of a pattern
  must stop at the character that could start the next match (see `INLINE`
  in `site/js/markdown.js`); never put two runs that can match the same
  characters side by side (`\s*` then `\s*`, `(.*?)\s*$`, `\s+$` on a long
  line). In JavaScript, `.` stops at U+2028, U+2029 and `\r` but `\s` does
  not, so write `\s+([\s\S]*)$`, not `\s+(.*)$`. Use `trimEnd()`,
  `endsWith()` or a loop instead of a trimming pattern. The tests time each
  parser on megabyte-long hostile lines.
- **No untrusted keys on plain objects.** IDs from a profile file are object
  keys; `__proto__` and friends are refused and edits are rebuilt field by
  field (`cleanOverrides` in `site/js/profile.js`).
- **ffmpeg is fenced in.** It runs only with `FFMPEG_INPUT_OPTIONS` (local
  files, video containers) and `ffmpeg_env()` (no CI/CD variables).
- **One details format, two parsers.** `builder/oetube/frontmatter.py` and
  `site/js/frontmatter.js` implement the same rules and are tested against
  the same fixtures in `tests/fixtures/frontmatter`. Change them together.

## Data the build writes

`catalog.json`:

```json
{
  "version": 1,
  "generatedAt": "2026-12-08T09:10:00Z",
  "categories": [{ "id": "agents", "name": "Agents", "description": "…" }],
  "videos": [{
    "id": "gl:agents/demo.mp4",
    "source": "gitlab",
    "title": "…", "categories": ["agents"], "tags": [], "models": [],
    "date": "2026-11", "description": "Markdown", "duration": 1110,
    "size": null, "thumb": "thumbs/0123456789abcdef.jpg",
    "media": { "type": "gitlab", "path": "agents/demo.mp4", "ref": "main", "mime": "video/mp4" },
    "transcript": { "type": "gitlab", "path": "agents/demo.transcript.md", "ref": "main" }
  }],
  "build": { "warnings": [], "warningCount": 0, "sources": { "gitlab": 1, "confluence": 0 } }
}
```

`media.type` is `gitlab`, `confluence` (`pageId`, `filename`, `download`)
or `file` (`url`; demo builds only). Video IDs are `gl:<path or id>` and
`cf:<pageId>:<file name or id>`.

`transcript` is `null` when the video has no `<name>.transcript.md` beside
it. Otherwise it says where the browser reads the text from: `gitlab`
(`path`, `ref`; fetched with the viewer's token in a header) or `file`
(`url` of a `{"text": ...}` JSON file inside the site; demo builds and
`OETUBE_TRANSCRIPTS=site`).

`config.json` holds the non-secret settings: GitLab address, videos project,
application ID, delivery mode, Confluence address, where transcripts are
read from, default theme.

## Themes

A theme is a set of colour and shape variables under
`html[data-theme="<id>"]`, plus whatever overrides it wants. Adding one
touches several places, and `tests/test_build.py` fails if one is missed:

- `site/css/<id>.css`, linked from `index.html` and `probe.html`;
- `THEMES` in `builder/oetube/site.py`;
- the list in `site/js/theme-init.js` (which runs before first paint);
- `THEME_CYCLE`, labels and icons in `site/js/ui/shell.js`;
- `THEMES` in `site/js/ui/settings.js` and in `site/js/profile.js`;
- a swatch, `.theme-card-<id>`, in `base.css`.

Leave the banners alone in every theme. Crayon and Hand-drawn get their
wobble from the SVG filters that `site/js/fx.js` adds to the page (referred
to from CSS as `url(#fx-pencil)` and so on) and from the artwork in
`site/assets/hand/`. No fonts are shipped: their font stacks name
hand-lettered faces that Windows and macOS already have and end in
`cursive`, so on a machine with none of them the text falls back to that
browser's default cursive face.

## What the browser stores

Keys are prefixed `oetube:<site path>:` so two OETube sites on one origin do
not mix. In `localStorage`: `prefs`, `favourites`, `watchLater`, `history`,
`overrides` (local edits), `visits`. The sign-in token is in
`sessionStorage` under `auth` (or `localStorage` when
`OETUBE_TOKEN_STORAGE=local`).

The profile export (Settings → Your data) is a Markdown file that starts
with `oetube-profile: 1` and has sections for settings, favourites, Watch
later, history and local edits. `site/js/profile.js` writes and reads it.
