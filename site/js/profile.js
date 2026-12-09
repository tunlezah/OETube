// The power-user profile: everything this browser remembers, written as one
// readable Markdown file that can be saved, edited by hand and imported in
// another browser. No DOM and no storage access here, so it can be tested.
//
//   ---
//   oetube-profile: 1
//   exported: 2026-12-08T10:00:00.000Z
//   theme: dark
//   record-history: on
//   ---
//   ## Favourites
//   - `gl:talks/demo.mp4` | 2026-12-01T10:00:00.000Z | Building a triage agent
//   ## History
//   - `gl:talks/demo.mp4` | 2026-12-07T09:12:00.000Z | 312 / 754 | watched | Building a triage agent
//   ## Local edits
//   ### `gl:talks/demo.mp4`
//   - title: My own title
//
// The text after the last "|" is the video title, for the human reader; it
// is ignored on import.

import { parse, serialize, splitList, unquote } from './frontmatter.js';

export const PROFILE_VERSION = 1;
const MAX_BYTES = 5 * 1024 * 1024;
const THEMES = ['', 'system', 'light', 'dark', 'geocities', 'crayon', 'sketch'];

const PREF_KEYS = {
  'record-history': 'historyEnabled',
  'autoplay-next': 'autoplayNext',
  'remove-watched-from-watch-later': 'removeWatchedFromWatchLater',
};

// IDs are wrapped in backticks, so those few characters are escaped.
const encodeId = (id) => String(id).replace(/[%`|\n\r]/g, (ch) => '%' + ch.charCodeAt(0).toString(16).padStart(2, '0'));
const decodeId = (text) => String(text).replace(/%([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
const oneLine = (text) => String(text || '').replace(/\s+/g, ' ').trim();
const onOff = (value) => (value ? 'on' : 'off');
const isIso = (text) => /^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:?\d{2})$/.test(text);

/** state: the object from store.exportState(). titleOf(id) gives a display title or ''. */
export function exportProfile(state, titleOf = () => '', now = new Date()) {
  const prefs = state.prefs || {};
  const header = serialize({
    'oetube-profile': String(PROFILE_VERSION),
    exported: now.toISOString(),
    theme: prefs.theme || 'system',
    'record-history': onOff(prefs.historyEnabled !== false),
    'autoplay-next': onOff(prefs.autoplayNext === true),
    'remove-watched-from-watch-later': onOff(prefs.removeWatchedFromWatchLater !== false),
  });
  const out = [header.trimEnd(), '', '# OETube profile', '',
    'Everything OETube remembers in one browser. Import it under Settings → Your data.',
    'Lines that start with "- `" are data. Keep the part in backticks and the fields between "|" as they are;',
    'the text after the last "|" is only the title, for you to read.', ''];

  const listSection = (heading, items) => {
    out.push(`## ${heading}`, '');
    if (!items.length) out.push('_None._');
    for (const item of items) out.push(`- \`${encodeId(item.id)}\` | ${item.at || ''} | ${oneLine(titleOf(item.id))}`);
    out.push('');
  };
  listSection('Favourites', state.favourites || []);
  listSection('Watch later', state.watchLater || []);

  out.push('## History', '');
  if (!(state.history || []).length) out.push('_None._');
  for (const item of state.history || []) {
    out.push(`- \`${encodeId(item.id)}\` | ${item.at || ''} | ${item.pos || 0} / ${item.dur || 0} | ${item.done ? 'watched' : 'started'} | ${oneLine(titleOf(item.id))}`);
  }
  out.push('');

  out.push('## Local edits', '');
  const edits = Object.entries(state.overrides || {});
  if (!edits.length) out.push('_None._', '');
  for (const [id, fields] of edits) {
    out.push(`### \`${encodeId(id)}\``, '');
    if (fields.title) out.push(`- title: ${oneLine(fields.title)}`);
    for (const key of ['categories', 'tags', 'models']) {
      if (Array.isArray(fields[key])) out.push(`- ${key}: ${fields[key].map((v) => (/[,"']/.test(v) ? `"${v.replace(/"/g, "'")}"` : v)).join(', ')}`);
    }
    out.push('');
  }
  return out.join('\n');
}

// A profile file can come from anyone. Its video IDs become object keys, so
// these names are never used as IDs (one of them would change the prototype
// of every object in the page), and edits are gathered in an object that has
// no prototype at all.
const RESERVED_IDS = new Set(['__proto__', 'constructor', 'prototype']);
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);

/**
 * Local edits, keeping only what OETube understands: per video ID, a title
 * (text) and categories, tags and models (lists of text). Returns a new plain
 * object; whatever else was in the input is dropped.
 */
export function cleanOverrides(value) {
  const out = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [id, fields] of Object.entries(value)) {
    if (RESERVED_IDS.has(id) || !fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const entry = {};
    if (own(fields, 'title') && typeof fields.title === 'string' && fields.title.trim()) entry.title = fields.title;
    for (const key of ['categories', 'tags', 'models']) {
      if (own(fields, key) && Array.isArray(fields[key])) entry[key] = fields[key].filter((item) => typeof item === 'string' && item);
    }
    if (Object.keys(entry).length) out[id] = entry;
  }
  return out;
}

const ITEM_RE = /^\s*[-*]\s+`([^`]+)`\s*(?:\|([\s\S]*))?$/;
const EDIT_HEADING_RE = /^###\s+`([^`]+)`\s*$/;
const EDIT_FIELD_RE = /^\s*[-*]\s+(title|categories|tags|models)\s*:\s*([\s\S]*)$/i;

/**
 * Parse a profile file.
 * Returns { ok, error?, data?, counts?, warnings }. data has the shape
 * store.importState() expects.
 */
export function parseProfile(text) {
  if (typeof text !== 'string' || !text.trim()) return { ok: false, error: 'The file is empty.', warnings: [] };
  if (text.length > MAX_BYTES) return { ok: false, error: 'The file is too large to be an OETube profile.', warnings: [] };
  const { meta, body, warnings } = parse(text);
  if (!('oetube-profile' in meta)) {
    return { ok: false, error: 'This is not an OETube profile: the "oetube-profile" line is missing from the top of the file.', warnings };
  }
  const version = Number(unquote(String(meta['oetube-profile'])));
  if (!Number.isInteger(version) || version < 1 || version > PROFILE_VERSION) {
    return { ok: false, error: `This profile is version ${meta['oetube-profile']}, which this OETube does not understand.`, warnings };
  }

  const prefs = {};
  const theme = unquote(String(meta.theme || '')).toLowerCase();
  if (meta.theme !== undefined) {
    if (THEMES.includes(theme)) prefs.theme = theme === 'system' ? '' : theme;
    else warnings.push(`theme '${theme}' is not known; ignored`);
  }
  for (const [key, pref] of Object.entries(PREF_KEYS)) {
    if (meta[key] === undefined) continue;
    const value = unquote(String(meta[key])).toLowerCase();
    if (['on', 'true', 'yes'].includes(value)) prefs[pref] = true;
    else if (['off', 'false', 'no'].includes(value)) prefs[pref] = false;
    else warnings.push(`${key}: '${value}' is not on or off; ignored`);
  }

  const data = { prefs, favourites: [], watchLater: [], history: [], overrides: Object.create(null) };
  const seen = { favourites: new Set(), watchLater: new Set(), history: new Set() };
  let section = '';
  let editId = '';
  const lines = body.split('\n');
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const heading = /^##\s+([\s\S]*)$/.exec(line);
    if (heading && !line.startsWith('###')) {
      const name = heading[1].trim().toLowerCase();
      section = name.startsWith('favo') ? 'favourites'
        : name.startsWith('watch later') ? 'watchLater'
          : name.startsWith('history') ? 'history'
            : name.startsWith('local edit') ? 'overrides' : '';
      editId = '';
      continue;
    }
    if (!section) continue;

    if (section === 'overrides') {
      const editHeading = EDIT_HEADING_RE.exec(line);
      if (editHeading) {
        editId = decodeId(editHeading[1]);
        if (RESERVED_IDS.has(editId)) {
          warnings.push(`'${editId}' is not a video ID; its edits are ignored`);
          editId = '';
        }
        continue;
      }
      const field = EDIT_FIELD_RE.exec(line);
      if (field && editId) {
        const key = field[1].toLowerCase();
        const entry = data.overrides[editId] || (data.overrides[editId] = {});
        if (key === 'title') { if (field[2].trim()) entry.title = unquote(field[2]); } else entry[key] = splitList(field[2]);
      }
      continue;
    }

    const item = ITEM_RE.exec(line);
    if (!item) continue;
    const id = decodeId(item[1]);
    if (seen[section].has(id)) continue;
    seen[section].add(id);
    const fields = (item[2] || '').split('|').map((part) => part.trim());
    const at = isIso(fields[0] || '') ? fields[0] : new Date(0).toISOString();
    if (section === 'history') {
      const progress = /^(\d+)\s*\/\s*(\d+)$/.exec(fields[1] || '');
      data.history.push({
        id,
        at,
        pos: progress ? Number(progress[1]) : 0,
        dur: progress ? Number(progress[2]) : 0,
        done: /^watched$/i.test(fields[2] || ''),
      });
    } else {
      data[section].push({ id, at });
    }
  }
  data.overrides = cleanOverrides(data.overrides);

  return {
    ok: true,
    data,
    warnings,
    counts: {
      favourites: data.favourites.length,
      watchLater: data.watchLater.length,
      history: data.history.length,
      overrides: Object.keys(data.overrides).length,
      prefs: Object.keys(prefs).length,
    },
  };
}
