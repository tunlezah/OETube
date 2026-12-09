// Everything personal lives here, in this browser's localStorage and
// nowhere else: preferences, favourites, Watch later, history and local
// edits to video details. Nothing in this file talks to a server.

import { cleanOverrides } from './profile.js';

// Several GitLab Pages sites can share one origin (same group, different
// paths), so keys are scoped to this site's path.
const SCOPE = location.pathname.replace(/[^/]*$/, '');
export const PREFIX = `oetube:${SCOPE}:`;

const HISTORY_LIMIT = 1000;
const LIST_LIMIT = 2000;

export const DEFAULT_PREFS = Object.freeze({
  theme: '',              // '' means "use the deployment's default"
  historyEnabled: true,
  autoplayNext: false,
  removeWatchedFromWatchLater: true,
  navCollapsed: false,
  transcriptFollow: true,
  volume: 1,
  muted: false,
  rate: 1,
});

const cache = new Map();
const bus = new EventTarget();
let historyIndex = null;

function read(key, fallback) {
  if (cache.has(key)) return cache.get(key);
  let value = fallback;
  try {
    const raw = localStorage.getItem(PREFIX + key);
    if (raw != null) value = JSON.parse(raw);
  } catch (error) { value = fallback; }
  cache.set(key, value);
  return value;
}

function write(key, value) {
  cache.set(key, value);
  if (key === 'history') historyIndex = null;
  try { localStorage.setItem(PREFIX + key, JSON.stringify(value)); } catch (error) { /* full or blocked: keep in memory */ }
  emit(key);
}

function emit(key) {
  bus.dispatchEvent(new CustomEvent('change', { detail: key }));
}

/** Call fn(key) whenever stored data changes, in this tab or another. */
export function onChange(fn) {
  const listener = (event) => fn(event.detail);
  bus.addEventListener('change', listener);
  return () => bus.removeEventListener('change', listener);
}

window.addEventListener('storage', (event) => {
  if (!event.key || !event.key.startsWith(PREFIX)) return;
  const key = event.key.slice(PREFIX.length);
  cache.delete(key);
  if (key === 'history') historyIndex = null;
  emit(key);
});

const asList = (value) => (Array.isArray(value) ? value.filter((item) => item && typeof item.id === 'string') : []);
const nowIso = () => new Date().toISOString();

// ---- preferences ---------------------------------------------------------

export function prefs() {
  const stored = read('prefs', {});
  return { ...DEFAULT_PREFS, ...(stored && typeof stored === 'object' ? stored : {}) };
}

export function setPref(name, value) {
  const stored = read('prefs', {});
  write('prefs', { ...(stored && typeof stored === 'object' ? stored : {}), [name]: value });
}

// ---- favourites and Watch later -----------------------------------------

function makeList(key) {
  const list = () => asList(read(key, []));
  const has = (id) => list().some((item) => item.id === id);
  const add = (id) => {
    if (has(id)) return;
    write(key, [{ id, at: nowIso() }, ...list()].slice(0, LIST_LIMIT));
  };
  const remove = (id) => {
    if (has(id)) write(key, list().filter((item) => item.id !== id));
  };
  const toggle = (id) => {
    const on = !has(id);
    if (on) add(id); else remove(id);
    return on;
  };
  const clear = () => write(key, []);
  return { list, has, add, remove, toggle, clear };
}

export const favourites = makeList('favourites');
export const watchLater = makeList('watchLater');

// ---- history -------------------------------------------------------------

export function history() {
  return asList(read('history', []));
}

export function historyEntry(id) {
  if (!historyIndex) historyIndex = new Map(history().map((entry) => [entry.id, entry]));
  return historyIndex.get(id) || null;
}

/** Record where the viewer is in a video. No-op while history is paused. */
export function recordProgress(id, position, duration, done = false) {
  if (!prefs().historyEnabled) return;
  const previous = historyEntry(id);
  const entry = {
    id,
    at: nowIso(),
    pos: Math.max(0, Math.floor(position || 0)),
    dur: Number.isFinite(duration) && duration > 0 ? Math.round(duration) : (previous ? previous.dur : 0),
    done: Boolean(done || (previous && previous.done)),
  };
  write('history', [entry, ...history().filter((item) => item.id !== id)].slice(0, HISTORY_LIMIT));
  if (entry.done && prefs().removeWatchedFromWatchLater) watchLater.remove(id);
}

export function setWatched(id, watched) {
  const previous = historyEntry(id);
  if (watched) {
    const entry = { id, at: nowIso(), pos: 0, dur: previous ? previous.dur : 0, done: true };
    write('history', [entry, ...history().filter((item) => item.id !== id)].slice(0, HISTORY_LIMIT));
  } else if (previous) {
    write('history', history().filter((item) => item.id !== id));
  }
}

export function removeHistory(id) {
  write('history', history().filter((item) => item.id !== id));
}

export function clearHistory() {
  write('history', []);
}

/** 0..1 for a partly watched video, 1 when finished, 0 when untouched. */
export function progressOf(id) {
  const entry = historyEntry(id);
  if (!entry) return 0;
  if (entry.done) return 1;
  return entry.dur > 0 ? Math.min(1, entry.pos / entry.dur) : 0;
}

// ---- local edits to video details ---------------------------------------

export function overrides() {
  const stored = read('overrides', {});
  return stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
}

export function setOverride(id, fields) {
  const next = { ...overrides() };
  if (fields && Object.keys(fields).length) next[id] = fields; else delete next[id];
  write('overrides', next);
}

// ---- whole-profile export, import and reset ------------------------------

export function exportState() {
  const { navCollapsed, volume, muted, rate, ...portable } = prefs();
  return {
    prefs: portable,
    favourites: favourites.list(),
    watchLater: watchLater.list(),
    history: history(),
    overrides: overrides(),
  };
}

function mergeById(current, incoming, limit) {
  const byId = new Map();
  for (const item of [...incoming, ...current]) {
    const seen = byId.get(item.id);
    if (!seen || String(item.at) > String(seen.at)) byId.set(item.id, item);
  }
  return [...byId.values()].sort((a, b) => String(b.at).localeCompare(String(a.at))).slice(0, limit);
}

/** mode 'replace' swaps everything; 'merge' keeps what is here and adds the file. */
export function importState(data, mode) {
  const replace = mode === 'replace';
  const incomingPrefs = data.prefs && typeof data.prefs === 'object' ? data.prefs : {};
  const cleanPrefs = {};
  for (const [name, value] of Object.entries(incomingPrefs)) {
    if (Object.prototype.hasOwnProperty.call(DEFAULT_PREFS, name) && typeof value === typeof DEFAULT_PREFS[name]) cleanPrefs[name] = value;
  }
  const keep = read('prefs', {});
  write('prefs', replace ? { navCollapsed: keep.navCollapsed, volume: keep.volume, muted: keep.muted, rate: keep.rate, ...cleanPrefs } : { ...keep, ...cleanPrefs });
  write('favourites', replace ? asList(data.favourites).slice(0, LIST_LIMIT) : mergeById(favourites.list(), asList(data.favourites), LIST_LIMIT));
  write('watchLater', replace ? asList(data.watchLater).slice(0, LIST_LIMIT) : mergeById(watchLater.list(), asList(data.watchLater), LIST_LIMIT));
  write('history', replace ? asList(data.history).slice(0, HISTORY_LIMIT) : mergeById(history(), asList(data.history), HISTORY_LIMIT));
  const incomingOverrides = cleanOverrides(data.overrides);
  write('overrides', replace ? incomingOverrides : { ...overrides(), ...incomingOverrides });
}

export function clearEverything() {
  for (const key of ['prefs', 'favourites', 'watchLater', 'history', 'overrides', 'visits']) write(key, key === 'prefs' || key === 'overrides' ? {} : key === 'visits' ? 0 : []);
}

/** Page-view counter shown by the Geocities theme. Local, like everything else. */
export function countVisit() {
  const visits = Number(read('visits', 0)) || 0;
  cache.set('visits', visits + 1);
  try { localStorage.setItem(PREFIX + 'visits', JSON.stringify(visits + 1)); } catch (error) { /* ignore */ }
  return visits + 1;
}
