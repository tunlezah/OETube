// Search and filtering, all in the browser over the loaded catalogue.

import { fold } from './util.js';

const FIELD_ALIASES = {
  tag: 'tag', tags: 'tag',
  model: 'model', models: 'model',
  cat: 'cat', category: 'cat', categories: 'cat', topic: 'cat',
  source: 'source',
};

/** Split on spaces, keeping "quoted phrases" and field:"quoted values" together. */
function tokenise(query) {
  const tokens = [];
  const re = /(\w+:)?"([^"]*)"|(\S+)/g;
  let match;
  while ((match = re.exec(query))) {
    if (match[3] !== undefined) tokens.push(match[3]);
    else tokens.push((match[1] || '') + match[2]);
  }
  return tokens;
}

/**
 * "agents model:atlas tag:demo" -> free terms plus field filters.
 * Free terms must all appear somewhere in the video's text.
 */
export function parseQuery(query) {
  const parsed = { terms: [], tag: [], model: [], cat: [], source: [] };
  for (const token of tokenise(String(query || ''))) {
    const colon = token.indexOf(':');
    const field = colon > 0 ? FIELD_ALIASES[token.slice(0, colon).toLowerCase()] : undefined;
    const value = fold(field ? token.slice(colon + 1) : token).trim();
    if (!value) continue;
    if (field) parsed[field].push(value); else parsed.terms.push(value);
  }
  return parsed;
}

function anyIncludes(values, needle) {
  return values.some((value) => fold(value).includes(needle));
}

/** A video carries precomputed folded text in video.hay (see data.js). */
export function matchesQuery(video, parsed, categoryName = (id) => id) {
  for (const term of parsed.terms) if (!video.hay.includes(term)) return false;
  for (const tag of parsed.tag) if (!anyIncludes(video.tags, tag)) return false;
  for (const model of parsed.model) if (!anyIncludes(video.models, model)) return false;
  for (const cat of parsed.cat) {
    if (!video.categories.some((id) => id.includes(cat) || fold(categoryName(id)).includes(cat))) return false;
  }
  for (const source of parsed.source) if (!video.source.includes(source)) return false;
  return true;
}

export function relevance(video, parsed) {
  let score = 0;
  const title = fold(video.title);
  for (const term of parsed.terms) {
    if (title.includes(term)) score += title.startsWith(term) ? 4 : 3;
    if (video.tags.some((tag) => fold(tag) === term)) score += 2;
    if (video.models.some((model) => fold(model).includes(term))) score += 2;
  }
  return score;
}

/**
 * criteria: { q, cat, model, tag, source, watched }
 * watchedOf(id) -> 'done' | 'started' | 'new'
 */
export function filterVideos(videos, criteria, helpers = {}) {
  const parsed = parseQuery(criteria.q);
  const model = fold(criteria.model || '');
  const tag = fold(criteria.tag || '');
  const out = [];
  for (const video of videos) {
    if (criteria.cat && !video.categories.includes(criteria.cat)) continue;
    if (criteria.source && video.source !== criteria.source) continue;
    if (model && !video.models.some((value) => fold(value) === model)) continue;
    if (tag && !video.tags.some((value) => fold(value) === tag)) continue;
    if (criteria.watched && helpers.watchedOf) {
      const state = helpers.watchedOf(video.id);
      if (criteria.watched === 'unwatched' && state === 'done') continue;
      if (criteria.watched === 'watched' && state !== 'done') continue;
      if (criteria.watched === 'started' && state !== 'started') continue;
    }
    if (!matchesQuery(video, parsed, helpers.categoryName)) continue;
    out.push(video);
  }
  return { videos: out, parsed };
}

export const SORTS = [
  ['newest', 'Newest first'],
  ['oldest', 'Oldest first'],
  ['title', 'Title A–Z'],
  ['relevance', 'Best match'],
];

export function sortVideos(videos, sort, parsed) {
  const list = [...videos];
  const byTitle = (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
  const byNewest = (a, b) => (b.time - a.time) || byTitle(a, b);
  if (sort === 'oldest') list.sort((a, b) => (a.time - b.time) || byTitle(a, b));
  else if (sort === 'title') list.sort(byTitle);
  else if (sort === 'relevance' && parsed && parsed.terms.length) {
    const scores = new Map(list.map((video) => [video.id, relevance(video, parsed)]));
    list.sort((a, b) => (scores.get(b.id) - scores.get(a.id)) || byNewest(a, b));
  } else list.sort(byNewest);
  return list;
}
