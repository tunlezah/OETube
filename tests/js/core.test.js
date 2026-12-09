// Unit tests for the browser modules that need no DOM.
// Optional: run with `node --test tests/js/*.test.js` on a machine that has Node 18+.
// The GitLab pipeline does not need Node; the Python tests cover the builder.

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { parse, splitKey, splitList, serialize } from '../../site/js/frontmatter.js';
import { parseQuery, filterVideos, sortVideos } from '../../site/js/search.js';
import { cleanOverrides, exportProfile, parseProfile } from '../../site/js/profile.js';
import { sha256Fallback, base64url, challengeFor } from '../../site/js/pkce.js';
import { fmtDuration, fmtDate, fmtAge, parseRoughDate, fold } from '../../site/js/util.js';
import { cueAt, loadTranscript, prepareTranscript, startsWithTime } from '../../site/js/transcript.js';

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

test('profile: every theme survives a round trip, unknown ones do not', () => {
  for (const theme of ['light', 'dark', 'geocities', 'crayon', 'sketch']) {
    const result = parseProfile(exportProfile({ prefs: { theme } }, () => '', new Date('2026-12-08T00:00:00Z')));
    assert.equal(result.ok, true, result.error);
    assert.equal(result.data.prefs.theme, theme);
  }
  const odd = parseProfile(exportProfile({ prefs: { theme: 'watercolour' } }, () => '', new Date('2026-12-08T00:00:00Z')));
  assert.equal(odd.ok, true, odd.error);
  assert.notEqual(odd.data.prefs.theme, 'watercolour');
});

test('transcript: a list of timed lines becomes one paragraph per line', () => {
  const text = '﻿---\ntitle: left out\nspeakers:\n  - Mira\n---\n# Heading\n00:00 One\r\n00:05.250 Two\n[00:01:10,500] Three\n\nPlain words about 10:30 in the morning\nthat carry on here\n```\n00:20 code is left alone\n```\n';
  assert.equal(prepareTranscript(text),
    '# Heading\n\n00:00 One\n\n00:05 Two\n\n[00:01:10] Three\n\nPlain words about 10:30 in the morning\nthat carry on here\n```\n00:20 code is left alone\n```');
  // A rule at the top of the file is not mistaken for front matter.
  assert.equal(prepareTranscript('---\nSome prose.\n---\nMore.'), '---\nSome prose.\n---\nMore.');
  assert.equal(prepareTranscript(''), '');
  assert.equal(prepareTranscript(null), '');
});

test('transcript: which line is being spoken', () => {
  assert.equal(startsWithTime('[00:00:04] The rules', '00:00:04'), true);
  assert.equal(startsWithTime('0:42 Speaker: hello', '0:42'), true);
  assert.equal(startsWithTime('We met at 10:30 that day', '10:30'), false);
  const cues = [{ at: 3 }, { at: 6 }, { at: 12 }];
  assert.equal(cueAt(cues, 1), null);
  assert.equal(cueAt(cues, 3), cues[0]);
  assert.equal(cueAt(cues, 5.5), cues[0]);
  assert.equal(cueAt(cues, 6.1), cues[1]);
  assert.equal(cueAt(cues, 500), cues[2]);
  assert.equal(cueAt([], 3), null);
});

test('transcript: read from GitLab with the token in a header, or from the site', async () => {
  const realFetch = globalThis.fetch;
  const calls = [];
  let replies = [];
  globalThis.fetch = async (url, options = {}) => { calls.push({ url: String(url), options }); return replies.shift(); };
  try {
    const config = { gitlab: { url: 'https://gitlab.corp.example', project: 'ai/videos' } };
    const video = { transcript: { type: 'gitlab', path: 'talks/demo one.transcript.md', ref: 'main' } };
    let token = 'old-token';
    const auth = { configured: true, getToken: async () => token, refresh: async () => { token = 'new-token'; return token; } };

    // An expired token is renewed once and the read is tried again.
    replies = [new Response('', { status: 401 }), new Response('00:00 Hello')];
    assert.deepEqual(await loadTranscript(video, { config, auth }), { text: '00:00 Hello' });
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, 'https://gitlab.corp.example/api/v4/projects/ai%2Fvideos/repository/files/talks%2Fdemo%20one.transcript.md/raw?ref=main&lfs=true');
    assert.equal(calls[0].options.headers.Authorization, 'Bearer old-token');
    assert.equal(calls[1].options.headers.Authorization, 'Bearer new-token');
    assert.equal(calls[1].options.credentials, 'omit');
    assert.ok(calls.every((call) => !call.url.includes('token')), 'the token is never put in the address');

    replies = [new Response('', { status: 404 })];
    assert.match((await loadTranscript(video, { config, auth })).error, /not found/);
    replies = [new Response('', { status: 403 })];
    assert.match((await loadTranscript(video, { config, auth })).error, /does not have access/);
    replies = [new Response('version https://git-lfs.invalid/spec/v1\noid sha256:0\nsize 1\n')];
    assert.match((await loadTranscript(video, { config, auth })).error, /Git LFS/);
    replies = [new Response('   \n')];
    assert.deepEqual(await loadTranscript(video, { config, auth }), { none: true });

    // Nothing is asked of GitLab without a sign-in, or without a transcript.
    calls.length = 0;
    const signedOut = { configured: true, getToken: async () => null, refresh: async () => null };
    assert.deepEqual(await loadTranscript(video, { config, auth: signedOut }), { needsAuth: true });
    assert.deepEqual(await loadTranscript({ transcript: null }, { config, auth }), { none: true });
    assert.equal(calls.length, 0);

    // A copy inside the site is JSON, and needs no token at all.
    replies = [new Response(JSON.stringify({ text: '<!doctype html>Just words.' }))];
    assert.deepEqual(await loadTranscript({ transcript: { type: 'file', url: 'transcripts/abc.json' } }, { config, auth: signedOut }),
      { text: '<!doctype html>Just words.' });
    assert.equal(calls[0].url, 'transcripts/abc.json');
    assert.equal(calls[0].options.headers, undefined);
    replies = [new Response('<!doctype html>not JSON')];
    assert.match((await loadTranscript({ transcript: { type: 'file', url: 'transcripts/abc.json' } }, { config, auth: signedOut })).error, /could not be read/);

    globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
    assert.match((await loadTranscript(video, { config, auth })).error, /could not be loaded/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('front matter: keys are read as before, and a long line costs linear time', () => {
  const old = /^([A-Za-z][A-Za-z0-9 _-]*?)\s*:(.*)$/;
  const alphabet = [...'aZ09 _-:\t\u00a0x#\u3000'];
  let seed = 7;
  const next = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let i = 0; i < 20000; i += 1) {
    let line = '';
    for (let j = Math.floor(next() * 11); j > 0; j -= 1) line += alphabet[Math.floor(next() * alphabet.length)];
    const match = old.exec(line);
    assert.deepEqual(splitKey(line), match ? [match[1], match[2]] : null, JSON.stringify(line));
  }
  const start = Date.now();
  const result = parse(`---\na${' '.repeat(1000000)}x\n---\nbody`);
  assert.deepEqual(result.meta, {});
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);
});

test('profile: a crafted file cannot change Object.prototype', () => {
  const text = ['---', 'oetube-profile: 1', '---', '## Local edits', '',
    '### `__proto__`', '- title: injected', '- tags: a, b',
    '### `%5f%5fproto%5f%5f`', '- title: injected again',
    '### `constructor`', '- models: m',
    '### `gl:talks/demo.mp4`', '- title: Mine', '- tags: x'].join('\n');
  const result = parseProfile(text);
  assert.equal(result.ok, true);
  assert.equal(({}).title, undefined);
  assert.equal(({}).tags, undefined);
  assert.equal(Object.getPrototypeOf(result.data.overrides), Object.prototype);
  assert.deepEqual(Object.keys(result.data.overrides), ['gl:talks/demo.mp4']);
  assert.deepEqual(result.data.overrides['gl:talks/demo.mp4'], { title: 'Mine', tags: ['x'] });
  assert.ok(result.warnings.some((warning) => warning.includes("'__proto__' is not a video ID")));
});

test('profile: imported edits keep only fields OETube understands', () => {
  const incoming = JSON.parse('{"__proto__": {"title": "x"}, "gl:a": {"title": "A", "tags": ["t", 3, ""], "extra": 1, "models": "not a list"},'
    + ' "gl:b": "not an object", "gl:c": {"title": "  "}, "gl:d": {"categories": []}}');
  const clean = cleanOverrides(incoming);
  assert.deepEqual(Object.keys(clean), ['gl:a', 'gl:d']);
  assert.deepEqual(clean['gl:a'], { title: 'A', tags: ['t'] });
  assert.deepEqual(clean['gl:d'], { categories: [] });
  assert.equal(({}).title, undefined);
  assert.deepEqual(cleanOverrides(null), {});
  assert.deepEqual(cleanOverrides([1, 2]), {});
});

test('profile: a hostile file is read in linear time', () => {
  const spaces = ' '.repeat(1000000);
  const text = ['---', 'oetube-profile: 1', `theme:${spaces}x`, '---', `## Favourites${spaces}x`,
    `- \`gl:a\`${spaces}x`, '## Local edits', `### \`gl:a\`${spaces}x`, `- title:${spaces}x`].join('\n');
  const start = Date.now();
  assert.equal(parseProfile(text).ok, true);
  assert.ok(Date.now() - start < 2000, `${Date.now() - start} ms`);

  // "." stops at U+2028, U+2029 and "\r" in JavaScript, but "\s" does not.
  for (const end of ['x\u2028y', 'x\u2029y', 'x\ry']) {
    const lines = ['---', 'oetube-profile: 1', '---', `##${spaces}${end}`, '## Favourites',
      `- \`gl:a\` |${spaces}${end}`, '## Local edits', '### `gl:a`', `- title:${spaces}${end}`].join('\n');
    const begin = Date.now();
    assert.equal(parseProfile(lines).ok, true);
    assert.ok(Date.now() - begin < 2000, `${JSON.stringify(end)}: ${Date.now() - begin} ms`);
  }
});

test('front matter: hostile lists, items and titles cost linear time', () => {
  const quotes = "'".repeat(1000000);
  let start = Date.now();
  splitList(`a${quotes}`);
  splitList(`'a',${quotes}`);
  assert.ok(Date.now() - start < 2000, `quotes: ${Date.now() - start} ms`);
  assert.deepEqual(splitList(`  'a, b', "c" , d`), ['a, b', 'c', 'd']);

  start = Date.now();
  const result = parse(`---\ntags:\n-${' '.repeat(1000000)}x\u2028y\n---\nbody`);
  assert.deepEqual(result.meta.tags, ['x\u2028y']);
  assert.ok(Date.now() - start < 2000, `list item: ${Date.now() - start} ms`);

  // The Edit dialog writes the (uploaded) title back out.
  start = Date.now();
  const text = serialize({ title: `a${' '.repeat(1000000)}b` });
  assert.ok(Date.now() - start < 2000, `title: ${Date.now() - start} ms`);
  assert.equal(text.length, 1000000 + 18);
  assert.equal(serialize({ title: 'one \n  two\n\nthree  four' }), '---\ntitle: one two three  four\n---\n');
});
