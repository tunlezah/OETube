# Central metadata overrides

Files here change how a video is listed without touching the videos project
or the Confluence page. They use the same format as a sidecar file and win
over it, field by field.

| Video lives in | Override file |
|---|---|
| Videos project, at `talks/demo.mp4` | `content/metadata/gitlab/talks/demo.mp4.md` |
| Confluence page `12345`, attachment `demo.mp4` | `content/metadata/confluence/12345/demo.mp4.md` |

The file name is the video's full file name with `.md` added.

```
---
title: A better title
categories: Agents, Demos & Showcases
tags: agents, demo
models: Atlas-7
date: 2026-11-30
---

Optional description in Markdown. It replaces the sidecar's description.
```

Add `hidden: true` to leave a video out of OETube altogether.
