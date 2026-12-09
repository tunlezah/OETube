// Loads the two files the build writes next to the site: config.json
// (deployment settings) and catalog.json (the videos).

import { fold, parseRoughDate } from './util.js';
import * as store from './store.js';

const CONFIG_DEFAULTS = {
  defaultTheme: 'system',
  gitlab: { url: '', project: '', oauthAppId: '', scope: 'read_repository', delivery: 'query-token', tokenStorage: 'session' },
  confluence: { url: '' },
  transcripts: 'gitlab',
  extraMediaHosts: [],
  build: { time: '', pipeline: '', commit: '' },
};

async function fetchJson(path) {
  const response = await fetch(path, { cache: 'no-cache' });
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  return response.json();
}

export async function loadConfig() {
  let raw = {};
  try { raw = await fetchJson('config.json'); } catch (error) { raw = {}; }
  return {
    ...CONFIG_DEFAULTS,
    ...raw,
    gitlab: { ...CONFIG_DEFAULTS.gitlab, ...(raw.gitlab || {}) },
    confluence: { ...CONFIG_DEFAULTS.confluence, ...(raw.confluence || {}) },
    build: { ...CONFIG_DEFAULTS.build, ...(raw.build || {}) },
  };
}

export async function loadCatalog() {
  try {
    return { raw: await fetchJson('catalog.json'), error: null };
  } catch (error) {
    return { raw: { version: 1, generatedAt: '', categories: [], videos: [], build: {} }, error };
  }
}

const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string' && item) : []);

export class Catalog {
  constructor(raw) {
    this.generatedAt = raw.generatedAt || '';
    this.build = raw.build || {};
    this.categories = (Array.isArray(raw.categories) ? raw.categories : [])
      .filter((cat) => cat && typeof cat.id === 'string')
      .map((cat) => ({ id: cat.id, name: String(cat.name || cat.id), description: String(cat.description || '') }));
    this.categoryById = new Map(this.categories.map((cat) => [cat.id, cat]));
    this.base = (Array.isArray(raw.videos) ? raw.videos : []).filter((video) => video && typeof video.id === 'string' && video.media);
    this.rebuild();
  }

  /** Apply the viewer's local edits on top of the shared catalogue. */
  rebuild() {
    const overrides = store.overrides();
    this.videos = this.base.map((video) => {
      const local = overrides[video.id];
      const merged = {
        id: video.id,
        source: video.source || 'gitlab',
        title: String(video.title || video.id),
        categories: strings(video.categories),
        tags: strings(video.tags),
        models: strings(video.models),
        date: video.date || '',
        description: String(video.description || ''),
        duration: Number.isFinite(video.duration) ? video.duration : null,
        size: Number.isFinite(video.size) ? video.size : null,
        thumb: typeof video.thumb === 'string' ? video.thumb : '',
        media: video.media,
        transcript: video.transcript && typeof video.transcript === 'object' ? video.transcript : null,
        edited: false,
        shared: video,
      };
      if (local && typeof local === 'object') {
        if (typeof local.title === 'string' && local.title.trim()) merged.title = local.title.trim();
        if (Array.isArray(local.tags)) merged.tags = strings(local.tags);
        if (Array.isArray(local.models)) merged.models = strings(local.models);
        if (Array.isArray(local.categories)) {
          const known = strings(local.categories).filter((id) => this.categoryById.has(id));
          if (known.length) merged.categories = known;
        }
        merged.edited = true;
      }
      if (!merged.categories.length) merged.categories = ['uncategorised'];
      const rough = parseRoughDate(merged.date);
      merged.time = rough ? rough.time : 0;
      merged.hay = fold([
        merged.title,
        merged.tags.join(' '),
        merged.models.join(' '),
        merged.categories.map((id) => this.categoryName(id)).join(' '),
        merged.description,
      ].join(' \n '));
      return merged;
    });
    this.byId = new Map(this.videos.map((video) => [video.id, video]));
    this.counts = new Map();
    for (const video of this.videos) {
      for (const id of video.categories) this.counts.set(id, (this.counts.get(id) || 0) + 1);
    }
  }

  get(id) { return this.byId.get(id) || null; }

  categoryName(id) {
    const cat = this.categoryById.get(id);
    return cat ? cat.name : (id === 'uncategorised' ? 'Uncategorised' : id);
  }

  /** Categories that have at least one video, in the curated order. */
  usedCategories() {
    return this.categories.filter((cat) => this.counts.get(cat.id));
  }

  newest() {
    return [...this.videos].sort((a, b) => (b.time - a.time) || a.title.localeCompare(b.title));
  }

  /** Distinct values with counts, most used first: [[value, count], ...] */
  facet(field) {
    const counts = new Map();
    for (const video of this.videos) {
      for (const value of video[field]) {
        const key = fold(value);
        const seen = counts.get(key);
        if (seen) seen[1] += 1; else counts.set(key, [value, 1]);
      }
    }
    return [...counts.values()].sort((a, b) => (b[1] - a[1]) || a[0].localeCompare(b[0]));
  }

  /** Videos related to one video: shared categories first, then tags and models. */
  related(video, limit = 12) {
    const scored = [];
    for (const other of this.videos) {
      if (other.id === video.id) continue;
      let score = 0;
      for (const id of other.categories) if (video.categories.includes(id)) score += 3;
      for (const tag of other.tags) if (video.tags.includes(tag)) score += 1;
      for (const model of other.models) if (video.models.includes(model)) score += 1;
      if (store.progressOf(other.id) >= 1) score -= 2;
      scored.push([score, other]);
    }
    scored.sort((a, b) => (b[0] - a[0]) || (b[1].time - a[1].time));
    return scored.slice(0, limit).map((pair) => pair[1]);
  }
}
