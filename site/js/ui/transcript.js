// The transcript panel on the watch page. It shows the Markdown file that
// sits next to the video, makes the times in it clickable, and marks the
// line being spoken as the video plays.

import { h, setChildren, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { renderMarkdown } from '../markdown.js';
import { gitlabBlobUrl } from '../media.js';
import { cueAt, loadTranscript, prepareTranscript, startsWithTime } from '../transcript.js';

const CUE_BLOCKS = 'p, li, blockquote, h3, h4, h5, h6';

/** onSeek(seconds) is called when the viewer clicks a time in the transcript. */
export function createTranscriptPanel(ctx, video, { onSeek }) {
  const abort = new AbortController();
  const body = h('div', { class: 'transcript-body' });
  const tools = h('div', { class: 'transcript-tools' });
  const el = h('section', { class: 'transcript', 'aria-label': 'Transcript' },
    h('div', { class: 'transcript-head' },
      h('h2', { class: 'transcript-title' }, icon('page', 20), h('span', null, 'Transcript')),
      tools),
    body);

  let cues = [];
  let active = null;
  let pointerInside = false;
  let lastPosition = 0;

  body.addEventListener('pointerenter', () => { pointerInside = true; });
  body.addEventListener('pointerleave', () => { pointerInside = false; });

  function message(state, text, ...actions) {
    el.dataset.state = state;
    body.removeAttribute('tabindex');
    body.removeAttribute('role');
    setChildren(tools);
    setChildren(body,
      h('p', { class: 'transcript-message muted' }, text),
      actions.length ? h('div', { class: 'transcript-actions' }, actions) : null);
  }

  function sourceLink() {
    const source = video.transcript;
    const gitlab = ctx.config.gitlab;
    if (!source || source.type !== 'gitlab' || !gitlab.url || !gitlab.project) return null;
    return h('a', { class: 'btn', href: gitlabBlobUrl(gitlab, source.path, source.ref), target: '_blank', rel: 'noopener noreferrer' },
      icon('external', 18), h('span', null, 'Open in GitLab'));
  }

  function followSwitch() {
    const input = h('input', { type: 'checkbox', class: 'switch', role: 'switch' });
    input.checked = store.prefs().transcriptFollow !== false;
    input.addEventListener('change', () => {
      store.setPref('transcriptFollow', input.checked);
      if (input.checked) reveal(true);
    });
    return h('label', { class: 'switch-line transcript-follow', title: 'Keep the line being spoken in view' },
      h('span', null, 'Follow video'), input);
  }

  function reveal(force = false) {
    if (!active || (!force && (pointerInside || store.prefs().transcriptFollow === false))) return;
    // Scroll only the transcript box, never the page.
    const top = Math.max(0, active.el.offsetTop - Math.round(body.clientHeight / 3));
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    body.scrollTo({ top, behavior: calm ? 'auto' : 'smooth' });
  }

  function show(text) {
    const content = h('div', { class: 'markdown transcript-text' }, renderMarkdown(prepareTranscript(text), { onTimestamp: onSeek }));
    cues = [];
    active = null;
    const seen = new Set();
    for (const button of content.querySelectorAll('button.timestamp')) {
      const block = button.closest(CUE_BLOCKS);
      if (!block || seen.has(block)) continue;
      seen.add(block);
      const at = Number(button.dataset.seconds);
      if (!Number.isFinite(at) || !startsWithTime(block.textContent, button.textContent)) continue;
      block.classList.add('cue');
      cues.push({ at, el: block });
    }
    el.dataset.state = 'ready';
    el.classList.toggle('has-cues', cues.length > 0);
    // The box scrolls, so keyboard users must be able to focus it.
    body.setAttribute('tabindex', '0');
    body.setAttribute('role', 'region');
    body.setAttribute('aria-label', 'Transcript text');
    setChildren(tools, cues.length > 1 ? followSwitch() : null);
    setChildren(body, content);
    body.scrollTop = 0;
    onTime(lastPosition);
  }

  async function load() {
    if (!video.transcript) {
      message('none', 'No transcript is available for this video.');
      return;
    }
    message('loading', 'Loading the transcript…');
    const result = await loadTranscript(video, { config: ctx.config, auth: ctx.auth, signal: abort.signal });
    if (result.aborted || abort.signal.aborted) return;
    if (result.text) { show(result.text); return; }
    if (result.none) { message('none', 'No transcript is available for this video.'); return; }
    if (result.needsAuth) {
      message('locked', 'The transcript is stored in GitLab. Sign in to read it.',
        h('button', {
          type: 'button', class: 'btn btn-primary',
          onclick: () => ctx.auth.login(location.hash).catch((error) => toast(error.message)),
        }, 'Sign in with GitLab'));
      return;
    }
    message('error', result.error || 'The transcript could not be loaded.',
      h('button', { type: 'button', class: 'btn', onclick: load }, icon('replay', 18), h('span', null, 'Try again')),
      sourceLink());
  }

  /** Mark the line being spoken. Called by the watch page as the video plays. */
  function onTime(position) {
    lastPosition = position;
    if (!cues.length) return;
    const current = cueAt(cues, position);
    if (current === active) return;
    if (active) { active.el.classList.remove('is-current'); active.el.removeAttribute('aria-current'); }
    active = current;
    if (!active) return;
    active.el.classList.add('is-current');
    active.el.setAttribute('aria-current', 'true');
    reveal();
  }

  load();

  return {
    el,
    onTime,
    destroy() { abort.abort(); },
  };
}
