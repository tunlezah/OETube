// Video thumbnails, grid cards and list rows.

import { h, fmtAge, fmtDate, fmtDuration, hashHue, plainSnippet, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { href, watchHref } from '../router.js';

export const hueClass = (key) => `hue-${hashHue(String(key || ''))}`;

function initials(name) {
  const words = String(name).replace(/&/g, ' ').split(/[\s/-]+/).filter(Boolean);
  return ((words[0] || '?')[0] + (words[1] ? words[1][0] : '')).toUpperCase();
}

/** A round badge for a category, standing where a channel avatar would. */
export function categoryAvatar(ctx, categoryId, size = '') {
  const name = ctx.catalog.categoryName(categoryId);
  return h('a', {
    class: `avatar ${size} ${hueClass(categoryId)}`.replace(/\s+/g, ' '),
    href: href('category', categoryId),
    title: name,
    'aria-label': `Category: ${name}`,
  }, initials(name));
}

function placeholder(video) {
  return h('span', { class: 'thumb-ph' },
    h('span', { class: 'thumb-ph-title' }, video.title),
    h('span', { class: 'thumb-ph-play' }, icon('play', 22)));
}

/** The 16:9 picture for a video, with duration, progress and watched markers. */
export function thumbnail(video) {
  const box = h('span', { class: `thumb-box ${hueClass(video.categories[0] || video.id)}` });
  if (video.thumb) {
    const img = h('img', { src: video.thumb, alt: '', loading: 'lazy', decoding: 'async' });
    img.addEventListener('error', () => {
      img.remove();
      box.prepend(placeholder(video));
    }, { once: true });
    box.append(img);
  } else {
    box.append(placeholder(video));
  }
  const entry = store.historyEntry(video.id);
  const duration = video.duration || (entry && entry.dur) || 0;
  if (duration) box.append(h('span', { class: 'thumb-badge' }, fmtDuration(duration)));
  if (entry && entry.done) {
    box.append(h('span', { class: 'thumb-watched' }, icon('check', 14), 'Watched'));
  }
  const progress = store.progressOf(video.id);
  if (progress > 0.01) {
    const fill = h('i');
    fill.style.setProperty('width', `${Math.round(progress * 100)}%`);
    box.append(h('span', { class: 'thumb-progress' }, fill));
  }
  return box;
}

/** An icon button that flips between two states and keeps itself in sync. */
export function toggleButton({ on, icons, labels, onToggle, className = 'icon-btn', withText = false }) {
  const button = h('button', { type: 'button', class: className });
  const paint = (state) => {
    button.replaceChildren(icon(state ? icons[1] : icons[0], 20));
    if (withText) button.append(h('span', null, state ? labels[1] : labels[0]));
    button.setAttribute('aria-pressed', String(state));
    button.setAttribute('aria-label', state ? labels[1] : labels[0]);
    button.title = state ? labels[1] : labels[0];
    button.classList.toggle('is-on', state);
  };
  paint(on);
  button.addEventListener('click', (event) => {
    event.preventDefault();
    event.stopPropagation();
    paint(onToggle());
  });
  return button;
}

export function favouriteButton(video, options = {}) {
  return toggleButton({
    on: store.favourites.has(video.id),
    icons: ['heart', 'heart-on'],
    labels: options.withText ? ['Favourite', 'Favourited'] : ['Add to favourites', 'Remove from favourites'],
    onToggle: () => {
      const on = store.favourites.toggle(video.id);
      toast(on ? 'Added to favourites' : 'Removed from favourites');
      return on;
    },
    ...options,
  });
}

export function watchLaterButton(video, options = {}) {
  return toggleButton({
    on: store.watchLater.has(video.id),
    icons: ['clock', 'clock-on'],
    labels: options.withText ? ['Watch later', 'Saved'] : ['Save to Watch later', 'Remove from Watch later'],
    onToggle: () => {
      const on = store.watchLater.toggle(video.id);
      toast(on ? 'Saved to Watch later' : 'Removed from Watch later');
      return on;
    },
    ...options,
  });
}

function categoryLinks(ctx, video, limit = 2) {
  const out = [];
  video.categories.slice(0, limit).forEach((id, index) => {
    if (index) out.push(', ');
    out.push(h('a', { href: href('category', id) }, ctx.catalog.categoryName(id)));
  });
  if (video.categories.length > limit) out.push(` +${video.categories.length - limit}`);
  return out;
}

function ageNode(video) {
  if (!video.date) return null;
  return h('span', { title: fmtDate(video.date) }, fmtAge(video.date));
}

function dotted(parts) {
  const out = [];
  for (const part of parts) {
    if (part == null || part === '' || (Array.isArray(part) && !part.length)) continue;
    if (out.length) out.push(h('span', { class: 'dot', 'aria-hidden': 'true' }, '•'));
    out.push(part);
  }
  return out;
}

/** Grid card: picture on top, category badge, title and two lines of detail. */
export function videoCard(ctx, video) {
  const link = watchHref(video.id);
  return h('article', { class: 'card' },
    h('a', { class: 'thumb', href: link, tabindex: '-1', 'aria-hidden': 'true' }, thumbnail(video)),
    h('div', { class: 'card-actions' },
      watchLaterButton(video, { className: 'overlay-btn' }),
      favouriteButton(video, { className: 'overlay-btn' })),
    h('div', { class: 'card-body' },
      categoryAvatar(ctx, video.categories[0]),
      h('div', { class: 'card-text' },
        h('h3', { class: 'card-title' }, h('a', { href: link, title: video.title }, video.title)),
        h('div', { class: 'card-meta' }, categoryLinks(ctx, video)),
        h('div', { class: 'card-meta' }, dotted([video.models.join(', '), ageNode(video)])))));
}

/** List row: picture on the left, text on the right. compact is for the side rail. */
export function videoRow(ctx, video, { compact = false, extra = null, actions = null, snippet = false } = {}) {
  const link = watchHref(video.id);
  return h('article', { class: compact ? 'row row-compact' : 'row' },
    h('a', { class: 'thumb', href: link, tabindex: '-1', 'aria-hidden': 'true' }, thumbnail(video)),
    h('div', { class: 'row-text' },
      h('h3', { class: 'row-title' }, h('a', { href: link, title: video.title }, video.title)),
      h('div', { class: 'row-meta' }, compact ? ctx.catalog.categoryName(video.categories[0]) : categoryLinks(ctx, video, 3)),
      h('div', { class: 'row-meta' }, dotted([video.models.join(', '), ageNode(video)])),
      extra ? h('div', { class: 'row-meta' }, extra) : null,
      snippet && plainSnippet(video.description) ? h('p', { class: 'row-snippet' }, plainSnippet(video.description)) : null),
    actions ? h('div', { class: 'row-actions' }, actions) : null);
}

export function grid(ctx, videos) {
  return h('div', { class: 'grid' }, videos.map((video) => videoCard(ctx, video)));
}

export function emptyState(iconName, title, text, action = null) {
  return h('div', { class: 'empty' },
    h('div', { class: 'empty-icon' }, icon(iconName, 40)),
    h('h2', null, title),
    text ? h('p', null, text) : null,
    action);
}
