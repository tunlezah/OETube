// Unit tests for the browser modules that need no DOM.
// Optional: run with `node --test tests/js/*.test.js` on a machine that has Node 18+.
// The GitLab pipeline does not need Node; the Python tests cover the builder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { parse, splitList, serialize } from '../../site/js/frontmatter.js';
import { parseQuery, filterVideos, sortVideos } from '../../site/js/search.js';
import { exportProfile, parseProfile } from '../../site/js/profile.js';
import { sha256Fallback, base64url, challengeFor } from '../../site/js/pkce.js';
import { fmtDuration, fmtDate, fmtAge, parseRoughDate, fold } from '../../site/js/util.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtures = path.join(here, '..', 'fixtures', 'frontmatter');

test('front matter: same fixtures as the Python builder', () => {
  const cases = readdirSync(fixtures).filter((name) => name.endsWith('.md')).sort();
  assert.ok(cases.length >= 7);
  for (const name of cases) {
    const expected = JSON.parse(readFileSync(path.join(fixtures, name.replace(/\.md$/, '.json')), 'utf8'));
    const result = parse(readFileSync(path.join(fixtures, name), 'utf8'));
    assert.deepEqual(result.meta, expected.meta, name);
    assert.equal(result.body, expected.body, name);
    assert.equal(result.warnings.length, expected.warnings, `${name}: ${result.warnings.join('; ')}`);
  }
});

test('front matter: list splitting matches the builder', () => {
  for (const item of JSON.parse(readFileSync(path.join(fixtures, 'lists.json'), 'utf8'))) {
    assert.deepEqual(splitList(item.in), item.out, JSON.stringify(item.in));
  }
});

test('front matter: what serialize writes, parse reads back', () => {
  const fields = { title: 'RAG: what "worked"', tags: ['a', 'b, c'], date: '2026-11-30', empty: '', none: [] };
  const text = serialize(fields, 'Body line');
  const { meta, body, warnings } = parse(text);
  assert.equal(warnings.length, 0);
  assert.equal(body, 'Body line');
  assert.deepEqual(Object.keys(meta), ['title', 'tags', 'date']);
  assert.equal(meta.date, '2026-11-30');
  assert.deepEqual(splitList(meta.tags), ['a', 'b, c']);
});

const video = (id, extra = {}) => {
  const base = { id, source: 'gitlab', title: id, tags: [], models: [], categories: ['agents'], description: '', time: 0, ...extra };
  base.hay = fold([base.title, base.tags.join(' '), base.models.join(' '), base.categories.join(' '), base.description].join(' '));
  return base;
};

test('search: terms, field filters, quotes and accents', () => {
  const videos = [
    video('a', { title: 'Building a triage agent', tags: ['agents', 'demo'], models: ['Atlas-7'], time: 3 }),
    video('b', { title: 'Résumé screening with RAG', tags: ['rag'], models: ['Orion 3'], categories: ['rag-and-retrieval'], time: 2 }),
    video('c', { title: 'Agent handoffs', tags: ['agents'], models: ['Atlas-7 Mini'], source: 'confluence', time: 1 }),
  ];
  const ids = (criteria, helpers) => filterVideos(videos, criteria, helpers).videos.map((v) => v.id);
  assert.deepEqual(ids({ q: 'agent' }), ['a', 'c']);
  assert.deepEqual(ids({ q: 'resume' }), ['b']);
  assert.deepEqual(ids({ q: 'agent model:mini' }), ['c']);
  assert.deepEqual(ids({ q: 'model:"orion 3"' }), ['b']);
  assert.deepEqual(ids({ q: 'tag:demo' }), ['a']);
  assert.deepEqual(ids({ q: 'cat:rag' }), ['b']);
  assert.deepEqual(ids({ q: 'source:confluence' }), ['c']);
  assert.deepEqual(ids({ q: '', cat: 'agents', model: 'atlas-7' }), ['a']);
  assert.deepEqual(ids({ q: '', watched: 'unwatched' }, { watchedOf: (id) => (id === 'a' ? 'done' : 'new') }), ['b', 'c']);
  assert.deepEqual(parseQuery('  "two words" x ').terms, ['two words', 'x']);

  const { videos: found, parsed } = filterVideos(videos, { q: 'agent' });
  assert.deepEqual(sortVideos(found, 'relevance', parsed).map((v) => v.id), ['c', 'a']);
  assert.deepEqual(sortVideos(videos, 'oldest').map((v) => v.id), ['c', 'b', 'a']);
  assert.deepEqual(sortVideos(videos, 'title').map((v) => v.id), ['c', 'a', 'b']);
});

test('profile: export then import gives the same data back', () => {
  const state = {
    prefs: { theme: 'geocities', historyEnabled: false, autoplayNext: true, removeWatchedFromWatchLater: true },
    favourites: [{ id: 'gl:talks/demo.mp4', at: '2026-12-01T10:00:00.000Z' }],
    watchLater: [{ id: 'cf:98765:odd `name` | here.webm', at: '2026-12-02T10:00:00.000Z' }],
    history: [
      { id: 'gl:talks/demo.mp4', at: '2026-12-07T09:12:00.000Z', pos: 312, dur: 754, done: false },
      { id: 'gl:b.mp4', at: '2026-12-06T09:12:00.000Z', pos: 0, dur: 60, done: true },
    ],
    overrides: { 'gl:talks/demo.mp4': { title: 'My: own | title', tags: ['x', 'y, z'], categories: ['agents'] } },
  };
  const text = exportProfile(state, (id) => (id === 'gl:talks/demo.mp4' ? 'A title | with a pipe' : ''), new Date('2026-12-08T00:00:00Z'));
  assert.match(text, /^---\noetube-profile: 1\n/);
  const result = parseProfile(text);
  assert.equal(result.ok, true, result.error);
  assert.deepEqual(result.data.favourites, state.favourites);
  assert.deepEqual(result.data.watchLater, state.watchLater);
  assert.deepEqual(result.data.history, state.history);
  assert.deepEqual(result.data.overrides, state.overrides);
  assert.deepEqual(result.data.prefs, state.prefs);
  assert.deepEqual(result.counts, { favourites: 1, watchLater: 1, history: 2, overrides: 1, prefs: 4 });
});

test('profile: rejects other files and survives hand edits', () => {
  assert.equal(parseProfile('').ok, false);
  assert.equal(parseProfile('# Just some notes\n').ok, false);
  assert.equal(parseProfile('---\noetube-profile: 99\n---\n').ok, false);
  const edited = [
    '---', 'oetube-profile: 1', 'theme: neon', 'record-history: maybe', '---',
    '## Favourites', '', '- `gl:a.mp4`', '- `gl:a.mp4` | 2026-01-01T00:00:00Z | duplicate', 'stray text',
    '## History', '- `gl:a.mp4` | not-a-date | nonsense | watched | t',
    '## Something else', '- `gl:ignored.mp4`',
  ].join('\n');
  const result = parseProfile(edited);
  assert.equal(result.ok, true);
  assert.equal(result.data.favourites.length, 1);
  assert.deepEqual(result.data.history, [{ id: 'gl:a.mp4', at: new Date(0).toISOString(), pos: 0, dur: 0, done: true }]);
  assert.deepEqual(result.data.prefs, {});
  assert.equal(result.warnings.length, 2);
});

test('pkce: fallback SHA-256 agrees with a reference implementation', async () => {
  const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'a'.repeat(64), 'x'.repeat(1000), 'café ☃'];
  for (const sample of samples) {
    const bytes = new TextEncoder().encode(sample);
    const expected = createHash('sha256').update(bytes).digest('hex');
    assert.equal(Buffer.from(sha256Fallback(bytes)).toString('hex'), expected, `length ${bytes.length}`);
  }
  // The example from RFC 7636, appendix B.
  assert.equal(await challengeFor('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  assert.equal(base64url(new Uint8Array([251, 255, 254])), '-__-');
});

test('formatting: durations and rough dates', () => {
  assert.equal(fmtDuration(7), '0:07');
  assert.equal(fmtDuration(125), '2:05');
  assert.equal(fmtDuration(3723), '1:02:03');
  assert.equal(fmtDate('2026'), '2026');
  assert.equal(fmtDate('2026-06'), 'Jun 2026');
  assert.equal(fmtDate('2026-11-30'), '30 Nov 2026');
  assert.equal(fmtDate('rubbish'), '');
  const now = new Date(2026, 11, 8, 15);
  assert.equal(fmtAge('2026-12-08', now), 'Today');
  assert.equal(fmtAge('2026-12-07', now), 'Yesterday');
  assert.equal(fmtAge('2026-12-03', now), '5 days ago');
  assert.equal(fmtAge('2026-11-24', now), '2 weeks ago');
  assert.equal(fmtAge('2026-09-17', now), '2 months ago');
  assert.equal(fmtAge('2025-10-01', now), '1 year ago');
  assert.equal(fmtAge('2026-06', now), 'Jun 2026');
  assert.ok(parseRoughDate('2026-06').time > parseRoughDate('2026-06-15').time);
  assert.ok(parseRoughDate('2026-06').time < parseRoughDate('2026-07-01').time);
});
