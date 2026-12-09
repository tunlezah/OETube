# Adding videos

A video can live in the **videos project** in GitLab or be attached to a
**Confluence page**. Either way it shows up in OETube after the next
pipeline run of the OETube project (see "Keep the catalogue fresh" in
[SETUP.md](SETUP.md)).

## In the videos project

Put the video anywhere in the project. Folders are only for your own
tidiness; they do not become categories.

```
agents/
  2026-11-24_triage-agent-tool-use.mp4     the video
  2026-11-24_triage-agent-tool-use.md      its details (optional)
  2026-11-24_triage-agent-tool-use.jpg     its thumbnail (optional)
  2026-11-24_triage-agent-tool-use.transcript.md     its transcript (optional)
```

With no details file, the title comes from the file name
(`triage-agent-tool-use` becomes "Triage agent tool use"), the date from a
`YYYY-MM-DD` at the start of the name or else the day the file was added,
and the video is listed as Uncategorised.

### The details file

A Markdown file with the same name as the video and `.md` on the end
(`demo.md` or `demo.mp4.md` for `demo.mp4`). Settings go between two `---`
lines at the top; everything below is the description.

```
---
title: Building a triage agent with tool use
categories: Agents, Demos & Showcases
tags: agents, tool-use, triage
models: Atlas-7, Atlas-7 Mini
date: 2026-11
duration: 18:30
---

A walkthrough of the alert-triage agent: how the tool loop is wired, where
it goes wrong, and what we changed after the first week.

- 00:00 Intro and the problem
- 06:10 The tool loop
- 12:45 Failure cases and guardrails
```

| Setting | Meaning |
|---|---|
| `title` | Shown everywhere |
| `categories` | One or more names from the category list (below). Unknown names are reported in the pipeline log and ignored |
| `tags` | Free words for search and filtering |
| `models` | The model or models the work was done with. Free text |
| `date` | Rough is fine: `2026`, `2026-11` or `2026-11-24` |
| `duration` | `18:30`, `1:02:10` or seconds. Shown on thumbnails before the video has been played |
| `thumbnail` | A picture elsewhere in the project (`.jpg`, `.jpeg`, `.png`, `.webp` or `.gif`), if it is not named after the video |
| `hidden` | `true` leaves the video out of OETube |
| `id` | A stable name for the video. Set it *before* renaming or moving a file if you want viewers' favourites and history to follow it |

A details file over 1 MB is ignored, and a description over 50,000
characters is cut short; both are reported in the pipeline log.

Lists can be written `a, b, c`, as `[a, b, c]`, or one per line:

```
tags:
  - agents
  - tool-use
```

All settings are optional, and lines starting with `#` are ignored. This is
a small, forgiving format rather than full YAML: one setting per line, no
nesting.

In the description, ordinary Markdown works (headings, lists, links, bold,
code). Times such as `06:10` become links that jump to that point. Pictures
are shown as links, not loaded.

**Tip.** On any video's page, **Edit details** lets you try values in your
own browser. Open "Share these details with everyone" there to get the
text of a details file ready to paste.

### Thumbnails

A `.jpg`, `.png`, `.webp` or `.gif` with the same name as the video, up to
5 MB. 1280×720 is plenty. Without one, OETube draws a coloured tile with the
title (or grabs a frame, if your maintainer switched that on).

The build looks inside the file, not just at its name: anything that is not
really a JPEG, PNG, WebP or GIF image is skipped, with a line in the pipeline
log. (Only images are ever copied into the site, so nobody can publish a web
page on OETube's address by calling it a thumbnail.)

### Transcripts

A Markdown file with the same name as the video and `.transcript.md` on the
end (`demo.transcript.md`, or `demo.mp4.transcript.md`, for `demo.mp4`). The
watch page shows it in a "Transcript" box under the description. A video
without one shows "No transcript is available for this video."

Write it however suits the recording: plain paragraphs, headings, speaker
names in bold. If a line starts with a time, the time becomes a link that
jumps the video there, and the line being spoken is marked while the video
plays:

```
00:00 **Mira:** Thanks for joining. Today I'm walking through the agent.
00:42 **Dev:** How many tool calls does it usually make?
[00:01:05] Brackets and hours:minutes:seconds work too.
```

- Times are written `m:ss`, `mm:ss` or `h:mm:ss`. Fractions of a second
  (`00:01:05.250`, as speech-to-text tools write them) are accepted and
  dropped.
- Every line that starts with a time gets a line of its own on the page; no
  blank lines are needed between them.
- A transcript with no times at all is simply shown as text.
- Keep it under 2 MB, and keep it an ordinary file, not LFS.
- Videos attached to Confluence pages do not have transcripts.

A new transcript shows up, like a new video, after the next pipeline run.
After that, edits to it show straight away: the text is read from the
videos project each time someone opens the video, with their own GitLab
sign-in. (If your maintainer set `OETUBE_TRANSCRIPTS=site`, transcripts are
copied into the site instead, and every edit needs a pipeline run.)

### File formats and large files

- Use **MP4 (H.264 video, AAC audio)** or **WebM**. Those play in every
  current browser. `.mov` and `.mkv` files are listed but often will not
  play.
- Export MP4 files with "fast start" / "web optimised" switched on, so
  playback can begin before the whole file has arrived. With ffmpeg:
  `ffmpeg -i in.mp4 -c copy -movflags +faststart out.mp4`
- **Store videos with Git LFS** if your GitLab has it enabled
  (`git lfs track "*.mp4" "*.webm"`, commit the `.gitattributes` file it
  writes, then add videos as usual). Large files in plain git make the
  project slow to work with, and on many GitLab versions viewers cannot jump
  ahead in them until that part has downloaded. Keep details files,
  transcripts and thumbnails as ordinary files, not LFS.
- A few hundred megabytes per video is comfortable. For longer recordings,
  lower the resolution or bitrate rather than uploading the raw capture.

## On a Confluence page

Attach the video to one of the pages your OETube is set up to read. That is
enough for it to appear, titled from its file name.

To describe videos, add a table to the page whose first row has a
**Video** column:

| Video | Title | Categories | Tags | Model | Date | Description |
|---|---|---|---|---|---|---|
| guild-update.mp4 | AI guild quarterly update | Demos & Showcases | guild, update | Atlas-7 | 2026-11-27 | What shipped this quarter. |

- The **Video** cell holds the attachment's file name, typed or inserted as
  a link to the attachment.
- The other columns are optional and can be in any order. `Duration` is
  also understood.
- Several values in a cell can be separated by commas or written as a
  bullet list.
- A Confluence date (type `//`) works in the Date column.

Also picked up, when the table does not say otherwise: the attachment's
labels become tags, its comment becomes the description, and an image
attachment with the same name as the video (`guild-update.jpg`) becomes its
thumbnail.

Viewers play Confluence videos with their own Confluence login, so they see
only what Confluence would show them anyway.

## The category list

Categories are a short, curated list kept in the OETube project, in
`content/categories.md`:

```
- Agents — Autonomous and tool-using systems, planning and orchestration
- Prompting — Prompt design, patterns and context engineering
```

One bullet per category: the name, a dash, and a short description. If
`content/categories.md` does not exist, the bundled
`content/categories.example.md` is used; copy it to `categories.md` to start
your own list. A video can be in several categories.

## Fixing details without touching the video

Maintainers of the OETube project can override any video's details from
there, which is handy for Confluence attachments or videos owned by someone
else. See [content/metadata/README.md](../content/metadata/README.md).

The order, later winning over earlier, field by field:

1. the file name and the date the file was added;
2. the details file next to the video, or the Confluence table;
3. an override in the OETube project;
4. a viewer's own edits, which only that viewer sees.
