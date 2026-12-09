// The watch page: player, details, transcript and the "Up next / Newest" side rail.

import { h, copyText, fmtAge, fmtBytes, fmtDate, fmtDuration, setChildren, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { href, navigate, watchHref } from '../router.js';
import { resolveMedia, sourceLabel, sourceUrl } from '../media.js';
import { renderMarkdown } from '../markdown.js';
import { categoryAvatar, favouriteButton, videoRow, watchLaterButton } from './cards.js';
import { createPlayer } from './player.js';
import { createTranscriptPanel } from './transcript.js';
import { openEditDialog } from './edit.js';
import { notFoundView } from './views.js';

const SAVE_EVERY_SECONDS = 5;
const WATCHED_AT = 0.9;
const NEXT_DELAY_SECONDS = 6;

export function watchView(ctx, route) {
  const id = route.segments[1] || '';
  if (!ctx.catalog.get(id)) return notFoundView(ctx);
  const current = () => ctx.catalog.get(id);
  const media = current().media;

  let destroyed = false;
  let release = null;
  let retried = false;
  let started = false;
  let lastSaved = -SAVE_EVERY_SECONDS;
  let blockedHost = '';
  let nextTimer = 0;
  const abort = new AbortController();

  const previous = store.historyEntry(id);
  const requested = Number(route.query.get('t'));
  const resumeAt = requested > 0 ? requested : (previous && !previous.done && previous.pos > 5 ? previous.pos : 0);

  // ---- progress ----------------------------------------------------------

  function save(position, duration, finished = false) {
    if (!started) return;
    lastSaved = position;
    const done = finished || (duration > 0 && position / duration >= WATCHED_AT);
    store.recordProgress(id, position, duration, done);
  }

  const flush = () => { if (started) save(player.currentTime, player.duration); };
  const onHide = () => { if (document.visibilityState === 'hidden') flush(); };

  // ---- player ------------------------------------------------------------

  const player = createPlayer({
    onPlaying: () => { started = true; retried = false; },
    onTime: (position, duration) => {
      transcript.onTime(position);
      if (Math.abs(position - lastSaved) >= SAVE_EVERY_SECONDS) save(position, duration);
    },
    onPause: (position, duration) => save(position, duration),
    onEnded: (position, duration) => { save(position, duration, true); offerNext(); },
    onError: handleError,
  });

  const jumpTo = (seconds) => {
    player.seek(seconds);
    player.el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const transcript = createTranscriptPanel(ctx, current(), { onSeek: jumpTo });

  const onPolicyViolation = (event) => {
    if (String(event.violatedDirective || '').startsWith('media-src')) blockedHost = event.blockedURI || '';
  };
  document.addEventListener('securitypolicyviolation', onPolicyViolation);
  document.addEventListener('visibilitychange', onHide);
  window.addEventListener('pagehide', flush);

  function sourceActions(retryLabel = 'Try again') {
    const actions = [{ label: retryLabel, primary: true, onClick: () => { retried = false; start(player.currentTime, true); } }];
    const url = sourceUrl(ctx.config, current());
    if (url) actions.push({ label: `Open in ${sourceLabel(current())}`, href: url });
    return actions;
  }

  function signInMessage() {
    player.showMessage({
      iconName: 'lock',
      title: 'Sign in to play',
      text: 'This video is stored in GitLab. Sign in with your GitLab account to watch it.',
      actions: [{
        label: 'Sign in with GitLab',
        primary: true,
        onClick: () => ctx.auth.login(location.hash).catch((error) => toast(error.message)),
      }],
    });
  }

  function failureMessage() {
    const blocked = blockedHost
      ? `This site's security policy blocked a request to ${blockedHost}. If GitLab serves large files from that address, add it to OETUBE_EXTRA_MEDIA_HOSTS.`
      : '';
    if (media.type === 'confluence') {
      player.showMessage({
        iconName: 'warning',
        title: 'Confluence did not serve this video',
        text: 'Videos from Confluence play using your Confluence login. Sign in to Confluence in this browser, then try again.',
        detail: blocked,
        actions: sourceActions(),
      });
    } else if (media.type === 'gitlab') {
      player.showMessage({
        iconName: 'warning',
        title: 'GitLab did not serve this video',
        text: 'You may not have access to the videos project, the file may have moved, or this browser cannot play its format.',
        detail: blocked,
        actions: [...sourceActions(), {
          label: 'Sign in again',
          onClick: () => ctx.auth.login(location.hash).catch((error) => toast(error.message)),
        }],
      });
    } else {
      player.showMessage({ iconName: 'warning', title: 'This video could not be loaded', text: '', detail: blocked, actions: sourceActions() });
    }
  }

  async function handleError() {
    if (destroyed) return;
    const at = player.currentTime;
    if (media.type === 'gitlab' && !retried) {
      // The usual cause part-way through a video is an expired token.
      retried = true;
      const token = await ctx.auth.refresh(true);
      if (destroyed) return;
      if (token) { start(at, true); return; }
      if (!ctx.auth.isSignedIn()) { signInMessage(); return; }
    }
    failureMessage();
  }

  async function start(position, autoplay) {
    if (release) { release(); release = null; }
    player.showBusy('');
    const result = await resolveMedia(current(), {
      config: ctx.config,
      auth: ctx.auth,
      signal: abort.signal,
      onProgress: (received, total) => player.showBusy(total ? `Downloading ${Math.round((received / total) * 100)}%` : `Downloading ${fmtBytes(received)}`),
    });
    if (destroyed) { if (result.release) result.release(); return; }
    if (result.aborted) return;
    if (result.needsAuth) { signInMessage(); return; }
    if (result.error) {
      player.showMessage({ iconName: 'warning', title: 'This video cannot be played here', text: result.error, actions: sourceActions().slice(1) });
      return;
    }
    release = result.release || null;
    player.load(result.src, { startAt: position, autoplay });
    if (position > 0 && position === resumeAt && !requested) {
      player.showNotice(`Resuming at ${fmtDuration(position)}`, 'Start over', () => player.seek(0));
    }
  }

  // ---- up next -----------------------------------------------------------

  let upNext = [];

  function offerNext() {
    const next = upNext[0];
    if (!next || !store.prefs().autoplayNext || destroyed) return;
    let remaining = NEXT_DELAY_SECONDS;
    const text = () => `Up next in ${remaining}: ${next.title}`;
    let dismiss = player.showNotice(text(), 'Cancel', () => clearInterval(nextTimer), 0);
    nextTimer = setInterval(() => {
      remaining -= 1;
      if (destroyed) { clearInterval(nextTimer); return; }
      if (remaining <= 0) {
        clearInterval(nextTimer);
        navigate(watchHref(next.id));
        return;
      }
      dismiss();
      dismiss = player.showNotice(text(), 'Cancel', () => clearInterval(nextTimer), 0);
    }, 1000);
  }

  const rail = h('aside', { class: 'rail', 'aria-label': 'More videos' });
  let railTab = 'next';

  function renderRail() {
    const video = current();
    upNext = ctx.catalog.related(video, 12);
    const list = railTab === 'next' ? upNext : ctx.catalog.newest().filter((other) => other.id !== id).slice(0, 12);
    const tab = (key, label) => h('button', {
      type: 'button', class: 'chip', role: 'tab', 'aria-selected': String(railTab === key), 'aria-current': railTab === key ? 'true' : null,
      onclick: () => { railTab = key; renderRail(); },
    }, label);
    setChildren(rail,
      h('div', { class: 'rail-tabs', role: 'tablist' }, tab('next', 'Up next'), tab('newest', 'Newest')),
      railTab === 'next' ? h('label', { class: 'switch-line rail-autoplay' },
        h('span', null, 'Autoplay next'),
        switchInput(store.prefs().autoplayNext, (on) => store.setPref('autoplayNext', on))) : null,
      list.length
        ? h('div', { class: 'rows rail-rows' }, list.map((other) => videoRow(ctx, other, { compact: true })))
        : h('p', { class: 'note' }, 'No other videos yet.'));
  }

  // ---- details -----------------------------------------------------------

  const info = h('section', { class: 'watch-info' });

  function shareLink(atCurrentTime) {
    const base = location.origin + location.pathname;
    const params = atCurrentTime && player.currentTime > 1 ? { t: Math.floor(player.currentTime) } : {};
    copyText(base + watchHref(id, params)).then((ok) => toast(ok ? 'Link copied' : 'Could not copy the link'));
  }

  function moreMenu(video) {
    const watched = store.progressOf(id) >= 1;
    const url = sourceUrl(ctx.config, video);
    const menu = h('details', { class: 'menu' });
    const item = (iconName, label, onClick) => h('button', {
      type: 'button', class: 'menu-item', role: 'menuitem',
      onclick: () => { menu.open = false; onClick(); },
    }, icon(iconName, 20), h('span', null, label));
    menu.append(
      h('summary', { class: 'btn btn-round', 'aria-label': 'More actions', title: 'More actions' }, icon('more', 20)),
      h('div', { class: 'menu-list', role: 'menu' },
        item('link', 'Copy link at current time', () => shareLink(true)),
        item(watched ? 'eye-off' : 'eye', watched ? 'Mark as not watched' : 'Mark as watched', () => {
          store.setWatched(id, !watched);
          toast(watched ? 'Marked as not watched' : 'Marked as watched');
          renderInfo();
        }),
        url ? h('a', { class: 'menu-item', role: 'menuitem', href: url, target: '_blank', rel: 'noopener noreferrer' },
          icon('external', 20), h('span', null, `Open in ${sourceLabel(video)}`)) : null));
    return menu;
  }

  function renderInfo() {
    const video = current();
    const facts = [
      video.date ? h('span', { title: fmtAge(video.date) }, fmtDate(video.date)) : null,
      video.duration ? fmtDuration(video.duration) : null,
      h('span', { class: 'source-tag' }, icon(video.source === 'confluence' ? 'page' : 'folder', 16), sourceLabel(video)),
    ].filter(Boolean);

    setChildren(info,
      h('h1', { class: 'watch-title' }, video.title),
      h('div', { class: 'watch-bar' },
        h('div', { class: 'watch-cats' }, video.categories.map((cat) => h('span', { class: 'watch-cat' },
          categoryAvatar(ctx, cat),
          h('a', { class: 'watch-cat-name', href: href('category', cat) }, ctx.catalog.categoryName(cat))))),
        h('div', { class: 'watch-actions' },
          favouriteButton(video, { className: 'btn', withText: true }),
          watchLaterButton(video, { className: 'btn', withText: true }),
          h('button', { type: 'button', class: 'btn', onclick: () => shareLink(false) }, icon('link', 20), h('span', null, 'Share')),
          h('button', {
            type: 'button', class: 'btn',
            onclick: () => openEditDialog(ctx, current(), () => { renderInfo(); renderRail(); }),
          }, icon('edit', 20), h('span', null, 'Edit details')),
          moreMenu(video))),
      h('div', { class: 'desc' },
        h('div', { class: 'desc-facts' }, facts.flatMap((fact, index) => (index ? [h('span', { class: 'dot', 'aria-hidden': 'true' }, '•'), fact] : [fact]))),
        video.models.length ? h('div', { class: 'pill-row' },
          h('span', { class: 'pill-label' }, video.models.length === 1 ? 'Model' : 'Models'),
          video.models.map((model) => h('a', { class: 'pill', href: href('search', { model }) }, model))) : null,
        video.description
          ? h('div', { class: 'markdown' }, renderMarkdown(video.description, { onTimestamp: jumpTo }))
          : h('p', { class: 'muted' }, 'No description.'),
        video.tags.length ? h('div', { class: 'tag-row' }, video.tags.map((tag) => h('a', { class: 'hashtag', href: href('search', { tag }) }, `#${tag}`))) : null,
        video.edited ? h('p', { class: 'note local-note' },
          icon('edit', 16),
          ' You changed these details in this browser. Other people still see the shared ones. ',
          h('button', {
            type: 'button', class: 'link-btn',
            onclick: () => { store.setOverride(id, null); toast('Your changes were removed'); renderInfo(); renderRail(); },
          }, 'Undo my changes')) : null));
    document.title = `${video.title} – OETube`;
  }

  const closeMenus = (event) => {
    for (const menu of info.querySelectorAll('details.menu[open]')) {
      if (!menu.contains(event.target)) menu.open = false;
    }
  };
  document.addEventListener('click', closeMenus);

  renderInfo();
  renderRail();
  start(resumeAt, true);

  const el = h('div', { class: 'watch' },
    h('div', { class: 'watch-main' }, player.el, info, transcript.el),
    rail);

  return {
    el,
    title: current().title,
    destroy() {
      flush();
      destroyed = true;
      clearInterval(nextTimer);
      abort.abort();
      document.removeEventListener('securitypolicyviolation', onPolicyViolation);
      document.removeEventListener('visibilitychange', onHide);
      document.removeEventListener('click', closeMenus);
      window.removeEventListener('pagehide', flush);
      transcript.destroy();
      player.destroy();
      if (release) release();
    },
  };
}

export function switchInput(on, onChange, label) {
  const input = h('input', { type: 'checkbox', class: 'switch', role: 'switch', checked: on, 'aria-label': label || null });
  input.checked = Boolean(on);
  input.addEventListener('change', () => onChange(input.checked));
  return input;
}
