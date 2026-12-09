# Setting up OETube

OETube needs two GitLab projects on the same GitLab installation:

| Project | Holds | Example path |
|---|---|---|
| **OETube** | This repository. Its pipeline builds the site and publishes it with GitLab Pages. | `ai/oetube` |
| **Videos** | The video files, each with an optional details file and thumbnail. | `ai/videos` |

Nothing specific to your installation is written into either repository.
Every setting is a CI/CD variable on the OETube project
(**Settings → CI/CD → Variables**). Menu names below are from recent GitLab
versions and may differ slightly on yours.

## 1. Put this repository in GitLab

Create the OETube project and push this repository to it. Create the videos
project too if it does not exist yet; [UPLOADING.md](UPLOADING.md) describes
its layout.

## 2. Choose a job image

The pipeline needs an image with **Python 3.8 or newer and git**. It installs
nothing while it runs.

- If your runners can pull `python:3.12` (directly or through a mirror), do
  nothing.
- Otherwise set the variable `OETUBE_CI_IMAGE` to an image in your own
  registry that has Python and git.

`ffmpeg` in the image is optional; see `OETUBE_FFMPEG_THUMBS` below.

## 3. Let the pipeline read the videos project

The pipeline clones the videos project (names, details files and thumbnails
only, never the videos themselves). Pick one:

**A. Job token (no secret to manage).** In the *videos* project open
**Settings → CI/CD → Job token permissions** and add the OETube project to
the list of projects allowed to access it.

**B. A read-only token.** In the videos project create a deploy token or a
project access token with the `read_repository` scope. On the OETube project
set `OETUBE_VIDEOS_TOKEN` (masked) to the token. For a deploy token also set
`OETUBE_VIDEOS_TOKEN_USER` to the deploy token's user name.

Then set `OETUBE_VIDEOS_PROJECT` to the path of the videos project, for
example `ai/videos`.

## 4. Run the pipeline once and note the site address

Run a pipeline on the default branch (**Build → Pipelines → New pipeline**).
When the `pages` job finishes, its log ends with a line like:

```
OAuth redirect URI to register: https://ai.pages.example.internal/oetube/
```

That is the address of your site. The same address is shown under
**Deploy → Pages**. Videos will be listed but will not play yet.

## 5. Register the sign-in application

Viewers sign in with their GitLab account so the browser can read videos
from the videos project on their behalf.

Create an OAuth application in GitLab. Any of these places works: your own
**Preferences → Applications**, a group's **Settings → Applications**, or
(administrators) **Admin → Applications**.

| Field | Value |
|---|---|
| Name | `OETube` |
| Redirect URI | The site address from step 4, exactly, **including the final `/`** |
| Confidential | **Unticked.** A static site cannot keep a secret; it uses PKCE instead |
| Scopes | `read_repository` only |

Save, then copy the **Application ID** into the variable
`OETUBE_OAUTH_APP_ID`. The application's secret is not used. Run the pipeline
again.

Each viewer sees GitLab's consent screen the first time they sign in. An
application created by an administrator in the Admin area can be marked as
trusted, which skips that screen.

Viewers must be able to read the videos project's repository. For a private
project that means the Reporter role or higher; an internal project is
readable by everyone who can sign in.

## 6. Set the banner

Set `OETUBE_BANNER_TEXT` to the text for the red bar along the top and bottom
of every page. Use `OETUBE_BANNER_TEXT_TOP` and `OETUBE_BANNER_TEXT_BOTTOM`
if the two should differ. Viewers cannot change or hide it.

## 7. Add Confluence pages (optional)

OETube can also list videos attached to Confluence Data Center pages.

1. In Confluence create a personal access token for an account that can
   *view* the pages (**Profile → Settings → Personal Access Tokens**). A
   dedicated read-only account is best.
2. Find each page's ID: open the page, choose **⋯ → Page Information**, and
   read `pageId=` in the address.
3. Set these variables:

| Variable | Value |
|---|---|
| `OETUBE_CONFLUENCE_URL` | Confluence base address, for example `https://wiki.example.internal` (include the context path, such as `/confluence`, if yours has one) |
| `OETUBE_CONFLUENCE_PAGE_IDS` | One or more page IDs, separated by commas |
| `OETUBE_CONFLUENCE_TOKEN` | The token. Tick **Masked** |

The token is used only by the pipeline, to read the page and its attachment
list. It is never written into the site, and the build fails if it ever
would be.

**How Confluence videos play.** The viewer's browser loads the attachment
straight from Confluence using the viewer's own Confluence login. That works
when the viewer is logged in to Confluence in the same browser and
Confluence and the Pages site share a parent domain (for example
`wiki.example.internal` and `ai.pages.example.internal`). If they are on
unrelated domains the browser withholds the login, the player explains this,
and the viewer uses the **Open in Confluence** button instead.

## 8. Keep the catalogue fresh

The list of videos is built by the pipeline, so a new video appears after
the next pipeline run.

**When the videos project changes**, have it start OETube's pipeline. Add
this to the *videos* project's `.gitlab-ci.yml` (adjust the path and branch):

```yaml
refresh-oetube:
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH
  trigger:
    project: ai/oetube
    branch: main
```

**For Confluence**, nothing tells GitLab when a page changes. Add a schedule
on the OETube project (**Build → Pipeline schedules**), for example every
hour during the working day.

A refresh takes well under a minute for a few hundred videos.

## 9. Run the diagnostics

Open the site, go to **Settings → Diagnostics**, sign in, and run the
checks. They use your browser and your account against your GitLab and
Confluence, and report:

- whether sign-in works and the redirect address is right;
- whether videos stream and whether you can jump ahead in them;
- which value of `OETUBE_MEDIA_DELIVERY` to use.

A `<video>` element cannot send a sign-in header, so there are three ways to
hand GitLab the viewer's token:

| `OETUBE_MEDIA_DELIVERY` | How | Trade-off |
|---|---|---|
| `query-token` (default) | The token is part of the video address | Works on most installations. The token can appear in server access logs |
| `header-proxy` | A service worker adds the token as a header | Token stays out of addresses. Needs HTTPS and a GitLab that allows cross-origin API reads (most do; transcripts rely on the same thing) |
| `download` | The whole file is downloaded, then played | Last resort. Slow for large videos |

Use `header-proxy` if the diagnostics say it works.

## All variables

Only `OETUBE_VIDEOS_PROJECT`, `OETUBE_OAUTH_APP_ID` and `OETUBE_BANNER_TEXT`
are needed for a GitLab-only setup.

| Variable | Default | Meaning |
|---|---|---|
| `OETUBE_BANNER_TEXT` | a reminder to set it | Banner text, top and bottom |
| `OETUBE_BANNER_TEXT_TOP`, `OETUBE_BANNER_TEXT_BOTTOM` | `OETUBE_BANNER_TEXT` | Different text for each bar |
| `OETUBE_VIDEOS_PROJECT` | none | Path of the videos project, such as `ai/videos` |
| `OETUBE_VIDEOS_REF` | the default branch | Branch or tag of the videos project to read |
| `OETUBE_VIDEOS_DIR` | whole project | Only look inside this folder of the videos project |
| `OETUBE_VIDEOS_TOKEN` | the job token | Read token for the videos project (masked) |
| `OETUBE_VIDEOS_TOKEN_USER` | `oauth2` | User name that goes with that token |
| `OETUBE_GITLAB_URL` | this GitLab (`CI_SERVER_URL`) | GitLab address, if viewers reach it under a different one |
| `OETUBE_OAUTH_APP_ID` | none | Application ID from step 5 |
| `OETUBE_OAUTH_SCOPE` | `read_repository` | Scope requested at sign-in |
| `OETUBE_MEDIA_DELIVERY` | `query-token` | See step 9 |
| `OETUBE_TOKEN_STORAGE` | `session` | `session`: sign-in lasts until the tab closes. `local`: it lasts until sign-out |
| `OETUBE_CONFLUENCE_URL` | none | Confluence base address |
| `OETUBE_CONFLUENCE_PAGE_IDS` | none | Page IDs, comma separated |
| `OETUBE_CONFLUENCE_TOKEN` | none | Read token for Confluence (masked) |
| `OETUBE_CONFLUENCE_REQUIRED` | off | `1`: fail the build if Confluence cannot be read, instead of leaving its videos out |
| `OETUBE_CA_BUNDLE` | the runner's bundle | Path to a certificate bundle, if GitLab or Confluence use an internal certificate authority the image does not trust |
| `OETUBE_EXTRA_MEDIA_HOSTS` | none | Extra origins videos may load from, such as an object-storage host GitLab redirects to. Space or comma separated, `https://host` form |
| `OETUBE_TRANSCRIPTS` | `gitlab` | Where the browser reads a video's transcript from. `gitlab`: the videos project, with the viewer's sign-in. `site`: a copy made inside the site at build time. See "Access and security" |
| `OETUBE_DEFAULT_THEME` | `system` | `system`, `light`, `dark`, `geocities`, `crayon` or `sketch` (shown as "Hand-drawn"), until the viewer picks one |
| `OETUBE_FFMPEG_THUMBS` | off | `1`: make missing thumbnails and durations with ffmpeg. Needs ffmpeg in the image and downloads each new video once. See "Uploaded files" below |
| `OETUBE_STRICT` | off | `1`: treat build warnings as failures |
| `OETUBE_CI_IMAGE` | `python:3.12` | Job image |

## Access and security

- **Who can open the site.** That is GitLab Pages access control, under
  **Settings → General → Visibility → Pages** on the OETube project (if your
  administrators have enabled it). Without it, anyone who can reach the
  Pages address can see titles, descriptions and thumbnails. They still
  cannot play a GitLab video without signing in and having access to the
  videos project.
- **Who can play a video.** GitLab and Confluence decide, per viewer.
  OETube adds no access of its own.
- **Who can read a transcript.** By default, exactly the people who can
  play the video: the transcript stays in the videos project and the
  browser reads it from GitLab with the viewer's sign-in, the token sent in
  a header. That needs your GitLab to allow cross-origin API reads; the
  "File API readable from this site" line of the diagnostics tells you.
  If it does not, set `OETUBE_TRANSCRIPTS=site`: the pipeline then copies
  every transcript into the site, where anyone who can open the site can
  read it without signing in. Choose that only if the words spoken in your
  videos may be seen by everyone who can reach the Pages address.
- **Give the site its own address.** Unless "Use unique domain" is on
  (**Deploy → Pages**), every Pages site in the same group shares one
  browser origin, and scripts on a sibling site could read what OETube
  stores, including the sign-in token. Turn unique domains on, or keep
  OETube in a group whose other Pages sites you trust. If you change this
  after step 5, the address changes: update the redirect URI.
- **The sign-in token** is read-only (`read_repository`) but covers every
  repository the viewer can read, not just the videos project; GitLab has no
  narrower scope for browser sign-in. It is kept in the tab's session
  storage by default and expires after about two hours, renewing silently
  while the tab stays open.
- **Uploaded files.** Anyone who can push to the videos project chooses
  files the pipeline reads. The build copies only real images (checked by
  their contents) and, with `OETUBE_TRANSCRIPTS=site`, the text of
  transcripts (as JSON, so a server never takes one for a web page) into
  the site, under names it picks itself. It ignores details files over 1 MB. With `OETUBE_FFMPEG_THUMBS`
  on, ffmpeg also opens each video. It is only allowed to read local files
  in the formats the site plays (MP4/QuickTime, WebM/Matroska, Ogg), and it
  is started without the job's CI/CD variables. It still runs in the job
  that holds the tokens, so keep ffmpeg in your image up to date, or leave
  the setting off if the people who upload are not trusted with those tokens.
- **The page can only talk to hosts you configured.** A content security
  policy written at build time limits scripts to the site itself and network
  access to your GitLab and Confluence. There are no inline scripts, and
  descriptions are rendered as text, never as HTML.
- **Personal data** (history, favourites, Watch later, local edits,
  settings) stays in the viewer's browser. Nothing is sent anywhere.
- **Secrets** (`OETUBE_CONFLUENCE_TOKEN`, `OETUBE_VIDEOS_TOKEN`, the job
  token) are used by the pipeline only. The build scans its output for them
  and fails if one is found.

## Troubleshooting

| What you see | Likely cause |
|---|---|
| GitLab says "The redirect URI included is not valid" | The application's redirect URI differs from the site address. It must match exactly, with the final `/` |
| "GitLab sign-in did not complete: … could not be reached from this page" | GitLab, or a proxy in front of it, does not answer cross-origin requests to `/oauth/token` |
| "The sign-in response did not match a request from this tab" | Sign-in was started in one tab and finished in another. Start again in one tab |
| A video does not play | Run the diagnostics. The usual causes are no access to the videos project, or a file format the browser cannot play |
| The Transcript box says the transcript could not be loaded | GitLab does not let this site read files from its API (the "File API" line of the diagnostics fails). Ask for cross-origin API reads to be allowed, or set `OETUBE_TRANSCRIPTS=site` after reading "Access and security" |
| You cannot jump ahead in a long video | GitLab is sending the whole file rather than the part asked for. Store videos with Git LFS (see UPLOADING.md) |
| "…redirected to https://…, which this site is not allowed to load from" | GitLab hands large files to an object store. Add that origin to `OETUBE_EXTRA_MEDIA_HOSTS` |
| Diagnostics: "GitLab sent the Git LFS pointer instead of the video" | This GitLab version does not serve LFS files through the file API. Store videos as ordinary files, or upgrade GitLab |
| Pipeline: `git clone failed` | The job token is not allowed to read the videos project (step 3), or `OETUBE_VIDEOS_PROJECT` is wrong |
| Pipeline: "filtering not recognized by server" | Partial clone is switched off on this GitLab. The build still works but downloads the videos each time; ask an administrator to allow it |
| Confluence videos are missing | The token cannot view the page, or the page ID is wrong. The `pages` job log says which |
| Confluence videos are listed but do not play | See "How Confluence videos play" in step 7 |
| A new video does not appear | The pipeline has not run since it was added (step 8) |
