// The browsing pages: Home, Newest, a category, search results and the
// viewer's own lists. Each view returns { el, title, deps } where deps
// names the stored data that should make the page redraw when it changes.

import { h, fmtDateTime, fmtDuration, plural, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { href, navigate } from '../router.js';
import { filterVideos, sortVideos, SORTS } from '../search.js';
import { categoryAvatar, emptyState, grid, videoRow } from './cards.js';

const watchedState = (id) => {
  const progress = store.progressOf(id);
  return progress >= 1 ? 'done' : progress > 0 ? 'started' : 'new';
};

function pageHead(title, subtitle, ...controls) {
  return h('div', { class: 'page-head' },
    h('div', { class: 'page-head-text' },
      h('h1', null, title),
      subtitle ? h('p', { class: 'page-sub' }, subtitle) : null),
    controls.length ? h('div', { class: 'page-head-controls' }, controls) : null);
}

function select(label, value, options, onChange) {
  const control = h('select', { class: 'select', 'aria-label': label, onchange: (event) => onChange(event.target.value) },
    options.map(([optionValue, text]) => h('option', { value: optionValue, selected: optionValue === value }, text)));
  return h('label', { class: 'select-wrap' }, h('span', { class: 'select-label' }, label), control);
}

/** Lists keep IDs of videos that may since have left the catalogue. */
function resolveItems(ctx, items) {
  const found = [];
  let missing = 0;
  for (const item of items) {
    const video = ctx.catalog.get(item.id);
    if (video) found.push({ item, video }); else missing += 1;
  }
  return { found, missing };
}

function missingNote(missing, onRemove) {
  if (!missing) return null;
  return h('p', { class: 'note' },
    `${plural(missing, 'saved video')} ${missing === 1 ? 'is' : 'are'} no longer in the catalogue. `,
    h('button', { type: 'button', class: 'link-btn', onclick: onRemove }, 'Remove from this list'));
}

// ---- Home -------------------------------------------------------------------

function setupHelp(ctx) {
  return emptyState('info', 'No videos yet',
    'The catalogue is empty. Once the pipeline can read the videos project or the Confluence page, videos appear here.',
    h('div', { class: 'empty-actions' },
      h('a', { class: 'btn btn-primary', href: 'probe.html' }, 'Open diagnostics'),
      h('a', { class: 'btn', href: href('settings') }, 'Settings')));
}

export function homeView(ctx, route) {
  const cat = route.query.get('cat') || '';
  const all = ctx.catalog.newest();
  if (!all.length) return { el: h('div', null, geoWelcome(ctx), setupHelp(ctx)), title: '' };

  const chip = (label, id) => h('a', {
    class: 'chip',
    href: href('home', { cat: id }),
    'aria-current': cat === id ? 'true' : null,
  }, label);
  const chips = h('div', { class: 'chips', role: 'navigation', 'aria-label': 'Filter by category' },
    chip('All', ''),
    ctx.catalog.usedCategories().map((category) => chip(category.name, category.id)));

  const shown = cat ? all.filter((video) => video.categories.includes(cat)) : all;
  const el = h('div', { class: 'home' }, geoWelcome(ctx), chips);

  if (!cat) {
    const started = store.history()
      .filter((entry) => !entry.done && entry.pos > 5)
      .map((entry) => ctx.catalog.get(entry.id))
      .filter(Boolean)
      .slice(0, 4);
    if (started.length) {
      el.append(h('section', { class: 'shelf' },
        h('h2', { class: 'shelf-title' }, 'Continue watching'),
        grid(ctx, started)));
      el.append(h('h2', { class: 'shelf-title' }, 'All videos'));
    }
  }
  el.append(shown.length ? grid(ctx, shown) : emptyState('tag', 'Nothing in this category yet', ''));
  return { el, title: '', deps: ['overrides'] };
}

function geoWelcome(ctx) {
  return h('div', { class: 'geo-only geo-welcome' },
    h('div', { class: 'geo-marquee' },
      h('span', null, `★ Welcome to OETube!!! ★ ${plural(ctx.catalog.videos.length, 'video')} and counting ★ Sign my guestbook ★ This page is best viewed with your eyes ★`)),
    h('div', { class: 'geo-hr' }));
}

// ---- Newest -----------------------------------------------------------------

export function newestView(ctx) {
  const now = Date.now();
  const day = 86400000;
  const year = new Date().getFullYear();
  const groups = [
    ['This week', (video) => now - video.time < 7 * day],
    ['This month', (video) => now - video.time < 31 * day],
    ['Earlier this year', (video) => new Date(video.time).getFullYear() === year],
    ['Older', () => true],
  ];
  const buckets = groups.map(() => []);
  for (const video of ctx.catalog.newest()) {
    buckets[groups.findIndex(([, test]) => test(video))].push(video);
  }
  const el = h('div', null, pageHead('Newest', 'The latest additions, newest first.'));
  let any = false;
  groups.forEach(([label], index) => {
    if (!buckets[index].length) return;
    any = true;
    el.append(h('section', { class: 'shelf' }, h('h2', { class: 'shelf-title' }, label), grid(ctx, buckets[index])));
  });
  if (!any) el.append(setupHelp(ctx));
  return { el, title: 'Newest', deps: ['overrides'] };
}

// ---- Category ---------------------------------------------------------------

export function categoryView(ctx, route) {
  const id = route.segments[1] || '';
  const sort = route.query.get('sort') || 'newest';
  const name = ctx.catalog.categoryName(id);
  const category = ctx.catalog.categoryById.get(id);
  const videos = sortVideos(ctx.catalog.videos.filter((video) => video.categories.includes(id)), sort);
  if (!category && !videos.length) return notFoundView(ctx);

  const el = h('div', null,
    h('div', { class: 'cat-head' },
      categoryAvatar(ctx, id, 'avatar-xl'),
      h('div', null,
        h('h1', null, name),
        h('p', { class: 'page-sub' }, [category && category.description, plural(videos.length, 'video')].filter(Boolean).join(' • '))),
      h('div', { class: 'page-head-controls' },
        select('Sort', sort, SORTS.slice(0, 3), (value) => navigate(href('category', id, { sort: value === 'newest' ? '' : value }), { replace: true })))),
    videos.length ? grid(ctx, videos) : emptyState('tag', 'Nothing in this category yet', ''));
  return { el, title: name, deps: ['overrides'] };
}

// ---- Search -----------------------------------------------------------------

export function searchView(ctx, route) {
  const criteria = {
    q: route.query.get('q') || '',
    cat: route.query.get('cat') || '',
    model: route.query.get('model') || '',
    tag: route.query.get('tag') || '',
    source: route.query.get('source') || '',
    watched: route.query.get('watched') || '',
  };
  const sort = route.query.get('sort') || (criteria.q ? 'relevance' : 'newest');
  const update = (key, value) => {
    const params = { ...criteria, sort: route.query.get('sort') || '', [key]: value };
    navigate(href('search', params), { replace: true });
  };

  const { videos, parsed } = filterVideos(ctx.catalog.videos, criteria, {
    watchedOf: watchedState,
    categoryName: (id) => ctx.catalog.categoryName(id),
  });
  const results = sortVideos(videos, sort, parsed);

  const facetOptions = (field, anyLabel) => [['', anyLabel], ...ctx.catalog.facet(field).map(([value, count]) => [value, `${value} (${count})`])];
  const sources = [['', 'Any source'], ['gitlab', 'GitLab'], ['confluence', 'Confluence']];
  const activeFilters = ['cat', 'model', 'tag', 'source', 'watched'].filter((key) => criteria[key]).length;

  const filters = h('div', { class: 'filters', role: 'group', 'aria-label': 'Filters' },
    select('Category', criteria.cat, [['', 'Any category'], ...ctx.catalog.usedCategories().map((cat) => [cat.id, `${cat.name} (${ctx.catalog.counts.get(cat.id)})`])], (value) => update('cat', value)),
    select('Model', criteria.model, facetOptions('models', 'Any model'), (value) => update('model', value)),
    select('Tag', criteria.tag, facetOptions('tags', 'Any tag'), (value) => update('tag', value)),
    select('Source', criteria.source, sources, (value) => update('source', value)),
    select('Watched', criteria.watched, [['', 'Any'], ['unwatched', 'Not watched'], ['started', 'Started'], ['watched', 'Watched']], (value) => update('watched', value)),
    select('Sort', sort, SORTS, (value) => update('sort', value)),
    activeFilters ? h('button', {
      type: 'button', class: 'btn', onclick: () => navigate(href('search', { q: criteria.q }), { replace: true }),
    }, icon('close', 18), h('span', null, 'Clear filters')) : null);

  const heading = criteria.q ? `Results for “${criteria.q}”` : 'All videos';
  const el = h('div', { class: 'search-page' },
    pageHead(heading, plural(results.length, 'video')),
    filters,
    results.length
      ? h('div', { class: 'rows rows-wide' }, results.map((video) => videoRow(ctx, video, { snippet: true })))
      : emptyState('search', 'No videos match', 'Try fewer words, or clear a filter. You can also search with tag:, model: or cat: in front of a word.'));
  return { el, title: criteria.q ? `${criteria.q} – Search` : 'Search', deps: ['overrides'] };
}

// ---- Favourites -------------------------------------------------------------

export function favouritesView(ctx) {
  const { found, missing } = resolveItems(ctx, store.favourites.list());
  const el = h('div', null,
    pageHead('Favourites', found.length ? plural(found.length, 'video') : ''),
    missingNote(missing, () => {
      for (const item of store.favourites.list()) if (!ctx.catalog.get(item.id)) store.favourites.remove(item.id);
    }),
    found.length
      ? grid(ctx, found.map((entry) => entry.video))
      : emptyState('heart', 'No favourites yet', 'Use the heart on any video to keep it here. Favourites are stored in this browser only.'));
  return { el, title: 'Favourites', deps: ['favourites', 'overrides'] };
}

// ---- Watch later ------------------------------------------------------------

export function watchLaterView(ctx) {
  const { found, missing } = resolveItems(ctx, store.watchLater.list());
  const removeButton = (video) => h('button', {
    type: 'button', class: 'icon-btn', title: 'Remove from Watch later', 'aria-label': `Remove ${video.title} from Watch later`,
    onclick: () => store.watchLater.remove(video.id),
  }, icon('close', 20));
  const el = h('div', { class: 'list-page' },
    pageHead('Watch later', found.length ? plural(found.length, 'video') : '',
      found.length ? h('button', {
        type: 'button', class: 'btn',
        onclick: () => { if (window.confirm('Remove every video from Watch later?')) store.watchLater.clear(); },
      }, icon('trash', 18), h('span', null, 'Clear list')) : null),
    missingNote(missing, () => {
      for (const item of store.watchLater.list()) if (!ctx.catalog.get(item.id)) store.watchLater.remove(item.id);
    }),
    found.length
      ? h('div', { class: 'rows' }, found.map(({ video }) => videoRow(ctx, video, { actions: removeButton(video) })))
      : emptyState('clock', 'Nothing saved for later', 'Use the clock on any video to save it here. The list is stored in this browser only.'));
  return { el, title: 'Watch later', deps: ['watchLater', 'overrides', 'history'] };
}

// ---- History ----------------------------------------------------------------

function dayLabel(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime()) || date.getTime() === 0) return 'Earlier';
  const startOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOf(new Date()) - startOf(date)) / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}

export function historyView(ctx) {
  const { found, missing } = resolveItems(ctx, store.history());
  const enabled = store.prefs().historyEnabled;
  const el = h('div', { class: 'list-page' },
    pageHead('Watch history', 'Kept in this browser only.',
      h('button', {
        type: 'button', class: 'btn',
        onclick: () => {
          store.setPref('historyEnabled', !enabled);
          toast(enabled ? 'Watch history paused' : 'Watch history turned on');
        },
      }, icon(enabled ? 'pause' : 'play', 18), h('span', null, enabled ? 'Pause history' : 'Turn on history')),
      found.length || missing ? h('button', {
        type: 'button', class: 'btn',
        onclick: () => { if (window.confirm('Clear all watch history? Resume positions are forgotten too.')) store.clearHistory(); },
      }, icon('trash', 18), h('span', null, 'Clear history')) : null),
    enabled ? null : h('p', { class: 'note' }, icon('info', 18), ' Watch history is paused. Videos you play are not being recorded.'),
    missingNote(missing, () => {
      for (const item of store.history()) if (!ctx.catalog.get(item.id)) store.removeHistory(item.id);
    }));

  if (!found.length) {
    el.append(emptyState('history', 'No watch history', enabled ? 'Videos you play show up here, with where you got to.' : ''));
    return { el, title: 'History', deps: ['history', 'prefs', 'overrides'] };
  }

  let currentLabel = '';
  let list = null;
  for (const { item, video } of found) {
    const label = dayLabel(item.at);
    if (label !== currentLabel) {
      currentLabel = label;
      list = h('div', { class: 'rows' });
      el.append(h('section', { class: 'shelf' }, h('h2', { class: 'shelf-title' }, label), list));
    }
    const progress = item.done ? 'Watched' : item.dur ? `Watched ${fmtDuration(item.pos)} of ${fmtDuration(item.dur)}` : 'Started';
    list.append(videoRow(ctx, video, {
      extra: h('span', { title: fmtDateTime(item.at) }, progress),
      actions: h('button', {
        type: 'button', class: 'icon-btn', title: 'Remove from history', 'aria-label': `Remove ${video.title} from history`,
        onclick: () => store.removeHistory(video.id),
      }, icon('close', 20)),
    }));
  }
  return { el, title: 'History', deps: ['history', 'prefs', 'overrides'] };
}

// ---- Not found --------------------------------------------------------------

export function notFoundView() {
  return {
    el: emptyState('warning', 'Page not found', 'That address does not match anything in OETube. The video may have been renamed or removed.',
      h('a', { class: 'btn btn-primary', href: href('home') }, 'Go to Home')),
    title: 'Not found',
  };
}
