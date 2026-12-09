// Transcripts: a Markdown file that sits next to a video in the videos
// project (talk.mp4 -> talk.transcript.md). The build only records where it
// is; the text is read here when the watch page is opened.
//
// Nothing in this file touches the page, so it can be tested on its own.

import { gitlabRawUrl } from './media.js';

export const MAX_TRANSCRIPT_CHARS = 2 * 1024 * 1024;

// A line that opens with a time, e.g. "0:42 ...", "[00:01:05] ..." or "**1:02:10** ...".
// (One run of spaces before the time, not two in a row: two would make a long
// line of spaces take time that grows with the square of its length.)
const CUE_LINE = /^\s*(?:(?:\[|\(|\*\*|__)\s*)?(?:\d{1,2}:)?\d{1,2}:\d{2}(?!\d)/;
// Fractions of a second, as speech-to-text tools write them (00:01:05.250 or 00:01:05,250).
const FRACTION = /\b((?:\d{1,2}:)?\d{1,2}:\d{2})[.,]\d{1,3}\b/g;
const FRONT_MATTER_LINE = /^(\s*|#.*|[A-Za-z][\w .-]*:.*|\s+-\s.*)$/;
const LFS_POINTER = /^version \S*git-lfs/;

/** Drop a leading "--- key: value ---" block, if the file has one. */
function withoutFrontMatter(lines) {
  let start = 0;
  while (start < lines.length && !lines[start].trim()) start += 1;
  if (start >= lines.length || lines[start].trim() !== '---') return lines;
  for (let index = start + 1; index < Math.min(lines.length, start + 40); index += 1) {
    if (lines[index].trim() === '---') return lines.slice(index + 1);
    if (!FRONT_MATTER_LINE.test(lines[index])) break;
  }
  return lines;
}

/**
 * Tidy transcript text for the Markdown renderer: every line that starts
 * with a time becomes its own paragraph, so a plain list of timed lines
 * reads as one line per cue without needing blank lines in the file.
 */
export function prepareTranscript(text) {
  let raw = String(text || '');
  if (raw.charCodeAt(0) === 0xfeff) raw = raw.slice(1);
  const lines = withoutFrontMatter(raw.replace(/\r\n?/g, '\n').split('\n'));
  const out = [];
  let fenced = false;
  for (const line of lines) {
    if (line.startsWith('```')) fenced = !fenced;
    if (fenced || line.startsWith('```')) { out.push(line); continue; }
    if (CUE_LINE.test(line) && out.length && out[out.length - 1].trim()) out.push('');
    out.push(line.replace(FRACTION, '$1'));
  }
  return out.join('\n').trim();
}

/** True if the text of a block starts with this time (ignoring brackets and emphasis marks). */
export function startsWithTime(blockText, timeText) {
  const at = String(blockText).indexOf(timeText);
  return at >= 0 && /^[\s[(*_-]*$/.test(String(blockText).slice(0, at));
}

/** The cue that is being spoken at `position` seconds: the last one that has started. */
export function cueAt(cues, position) {
  let found = null;
  for (const cue of cues) {
    if (cue.at <= position + 0.25 && (!found || cue.at >= found.at)) found = cue;
  }
  return found;
}

/**
 * Read a video's transcript.
 * Returns { text } or { none: true } or { needsAuth: true } or { aborted: true } or { error: message }.
 */
export async function loadTranscript(video, { config, auth, signal }) {
  const source = video.transcript;
  if (!source || (source.type !== 'file' && source.type !== 'gitlab')) return { none: true };
  try {
    let response;
    if (source.type === 'file') {
      response = await fetch(source.url, { cache: 'no-cache', signal });
    } else {
      const gitlab = config.gitlab;
      if (!gitlab.url || !gitlab.project || !auth.configured) {
        return { error: 'GitLab sign-in is not configured for this site, so the transcript cannot be read.' };
      }
      let token = await auth.getToken();
      if (!token) return { needsAuth: true };
      // The token travels in a header and is only ever sent to the configured GitLab.
      const get = (bearer) => fetch(gitlabRawUrl(gitlab, source), {
        headers: { Authorization: `Bearer ${bearer}` },
        credentials: 'omit',
        cache: 'no-store',
        signal,
      });
      response = await get(token);
      if (response.status === 401) {
        token = await auth.refresh(true);
        if (!token) return { needsAuth: true };
        response = await get(token);
      }
    }
    if (response.status === 404) {
      return { error: 'The transcript file was not found. It may have been moved or removed since this site was last built.' };
    }
    if (response.status === 401 || response.status === 403) {
      return { error: 'Your GitLab account does not have access to this transcript.' };
    }
    if (!response.ok) return { error: `The transcript could not be loaded (HTTP ${response.status}).` };
    // A copy inside the site is JSON, {"text": "..."}: the build never
    // publishes uploaded text as a file of its own (see build_catalog.py).
    // Escaping can make the JSON up to six times longer than the text.
    const json = source.type === 'file' && /\.json$/i.test(source.url);
    if (Number(response.headers.get('Content-Length')) > MAX_TRANSCRIPT_CHARS * (json ? 6 : 1)) {
      return { error: 'The transcript is too large to show here.' };
    }
    let text = await response.text();
    if (json) {
      let data = null;
      try { data = JSON.parse(text); } catch { /* reported below */ }
      if (!data || typeof data.text !== 'string') return { error: 'The transcript file in this site could not be read.' };
      text = data.text;
    }
    if (text.length > MAX_TRANSCRIPT_CHARS) return { error: 'The transcript is too large to show here.' };
    if (LFS_POINTER.test(text)) return { error: 'The transcript is stored in Git LFS and GitLab did not return its text.' };
    if (!text.trim()) return { none: true };
    return { text };
  } catch (error) {
    if (error && error.name === 'AbortError') return { aborted: true };
    return { error: 'The transcript could not be loaded. GitLab may be unreachable, or may not allow this site to read files from it.' };
  }
}
