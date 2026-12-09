# OETube

A video library in the style of a modern video site, for teams whose videos
live inside their own network. OETube is a static site published with
**GitLab Pages**. It lists and plays videos kept in a **separate GitLab
project** and, optionally, videos attached to **Confluence pages**.

- Home grid with category chips, Newest, search with filters, and a watch
  page with an "Up next / Newest" side rail.
- Categories are a curated list of AI topics; videos also carry free tags,
  the model(s) they were made with, a rough date and a Markdown description.
- Favourites, Watch later, watch history with resume, and local edits to a
  video's details are kept in the viewer's browser. Power users can export
  all of it to a Markdown file and import it elsewhere.
- A transcript panel on the watch page, read from a Markdown file kept
  next to the video. Times in it jump the video there, and the line being
  spoken is marked as it plays.
- Five themes: Light, Dark, Geocities, Crayon and Hand-drawn.
- A banner along the top and bottom of every page, with text set per
  deployment.
- **Runs fully offline.** No CDN, web fonts, package installs or analytics.
  The site is plain HTML, CSS and JavaScript; the builder is Python standard
  library plus git. The pipeline fails if the site ever refers to a host you
  did not configure.

## How it fits together

```
 videos project (GitLab)          Confluence page(s)
   talks/demo.mp4                   attachments + optional table
   talks/demo.md   (details)              │
   talks/demo.jpg  (thumbnail)            │
   talks/demo.transcript.md               │
          │                               │
          └──────────┐       ┌────────────┘
                     ▼       ▼
        OETube project pipeline (this repository)
        reads names, details and thumbnails only,
        writes catalog.json + the static site
                         │
                         ▼
                   GitLab Pages
                         │
          viewer's browser plays each video straight
          from GitLab (signed in with GitLab) or from
          Confluence (using their Confluence login)
```

Videos are never copied into the site. The pipeline does not download them
either, so it stays quick however large the library grows.

## Try it on your own machine

Needs only Python 3.8+ and a browser.

```
python3 builder/build_catalog.py --demo --out public
python3 tools/serve.py public
```

Open the address it prints. The demo uses the sample clips in `mock/`.

## Set it up

1. [docs/SETUP.md](docs/SETUP.md) — create the GitLab projects, register the
   sign-in application, set the CI/CD variables, publish.
2. [docs/UPLOADING.md](docs/UPLOADING.md) — how to add videos and describe
   them, in GitLab or on a Confluence page.
3. [docs/DEVELOPING.md](docs/DEVELOPING.md) — layout of the code, tests, and
   the local stand-in for GitLab.

After the first deployment, open **Settings → Diagnostics** on the site. It
checks sign-in and video playback against your GitLab and Confluence from
your own browser and tells you which delivery setting to use.

## What is in this repository

| Path | What it is |
|---|---|
| `site/` | The site itself: HTML, CSS, JavaScript modules, icons |
| `builder/` | The catalogue builder run by the pipeline |
| `content/` | The category list and optional per-video overrides |
| `mock/` | Sample videos and saved Confluence responses for the demo and tests |
| `tools/` | A local web server and a stand-in GitLab/Confluence for development |
| `tests/` | Unit tests (Python, Node) and browser tests |
| `.gitlab-ci.yml` | The pipeline: test, build, publish to Pages |
