// End-to-end check in a real browser: builds the site against the mock
// GitLab/Confluence server (tools/mock_gitlab.py), then signs in and plays
// videos with each way of delivering the token.
//
//     node tests/e2e/run.mjs
//
// It needs Playwright with Chromium, which is a developer convenience and
// not something the site or its pipeline depends on. Where Playwright is
// not installed the run is skipped (exit 0); set OETUBE_E2E_REQUIRED=1 to
// make that a failure instead.

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PYTHON = process.env.PYTHON || 'python3';
const APP_ID = 'mock-app-id';
const PROJECT = 'demo/videos';
const CONFLUENCE_TOKEN = 'mock-confluence-build-token';
const GITLAB_VIDEO = 'gl:agents/2026-11-24_triage-agent-tool-use.webm';
const CONFLUENCE_VIDEO = 'cf:98765:ai-guild-quarterly-update.webm';

let chromium;
try {
  ({ chromium } = createRequire(import.meta.url)('playwright'));
} catch (error) {
  const required = process.env.OETUBE_E2E_REQUIRED === '1';
  console.log(`Playwright is not installed; browser tests ${required ? 'cannot run' : 'skipped'}.`);
  process.exit(required ? 1 : 0);
}

const children = [];
const failures = [];
let passed = 0;

function check(condition, label, detail = '') {
  if (condition) { passed += 1; console.log(`  ok    ${label}`); } else { failures.push(label); console.log(`  FAIL  ${label}${detail ? ` — ${detail}` : ''}`); }
}

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)); });
});

async function waitForPort(port) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const open = await new Promise((resolve) => {
      const socket = net.connect(port, '127.0.0.1');
      socket.once('connect', () => { socket.destroy(); resolve(true); });
      socket.once('error', () => resolve(false));
    });
    if (open) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`nothing is listening on port ${port}`);
}

function start(args, env = {}) {
  const child = spawn(PYTHON, args, { cwd: ROOT, env: { ...process.env, ...env }, stdio: ['ignore', 'ignore', 'inherit'] });
  children.push(child);
  return child;
}

function build(outDir, env, extraArgs) {
  const result = spawnSync(PYTHON, ['builder/build_catalog.py', '--content', 'mock/content', '--out', outDir, '--cache-dir', path.join(outDir, '..', 'cache'), ...extraArgs], {
    cwd: ROOT,
    env: { PATH: process.env.PATH, HOME: process.env.HOME || '', ...env },
    encoding: 'utf8',
  });
  if (result.status !== 0) throw new Error(`build failed (${result.status}):\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

/** One site build for a delivery mode, with its own static server and mock. */
async function stack(work, mode, mockArgs = []) {
  const mockPort = await freePort();
  const sitePort = await freePort();
  const mock = `http://127.0.0.1:${mockPort}`;
  const site = `http://127.0.0.1:${sitePort}/`;
  start(['tools/mock_gitlab.py', '--port', String(mockPort), '--videos', 'mock/videos', '--confluence', 'mock/confluence',
    '--project', PROJECT, '--app-id', APP_ID, '--redirect', site, '--confluence-token', CONFLUENCE_TOKEN, ...mockArgs]);
  await waitForPort(mockPort);
  const outDir = path.join(work, `site-${mode}-${sitePort}`);
  // Confluence is read over HTTP here, so the builder's real client is exercised too.
  const output = build(outDir, {
    OETUBE_GITLAB_URL: mock,
    OETUBE_VIDEOS_PROJECT: PROJECT,
    OETUBE_OAUTH_APP_ID: APP_ID,
    OETUBE_MEDIA_DELIVERY: mode,
    OETUBE_CONFLUENCE_URL: `${mock}/confluence`,
    OETUBE_CONFLUENCE_PAGE_IDS: '98765',
    OETUBE_CONFLUENCE_TOKEN: CONFLUENCE_TOKEN,
    OETUBE_BANNER_TEXT: 'E2E TEST BANNER',
  }, ['--videos-dir', 'mock/videos']);
  start(['tools/serve.py', outDir, '--port', String(sitePort)], { OETUBE_SERVE_QUIET: '1' });
  await waitForPort(sitePort);
  return { mock, site, output };
}

async function newPage(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  page.on('pageerror', (error) => problems.push(`pageerror: ${error.message}`));
  page.on('console', (message) => { if (message.type() === 'error') problems.push(`console: ${message.text()}`); });
  page.on('request', (request) => requests.push(request.url()));
  return { context, page, problems, requests };
}

const watchUrl = (site, id) => `${site}#/watch/${encodeURIComponent(id)}`;

async function videoState(page) {
  return page.locator('video.player-video').evaluate((video) => ({
    time: video.currentTime, duration: video.duration, paused: video.paused, ready: video.readyState, src: video.currentSrc, error: video.error ? video.error.code : 0,
  }));
}

async function playAndSeek(page) {
  await page.waitForFunction(() => { const v = document.querySelector('video.player-video'); return v && v.readyState >= 1 && v.duration > 0; }, null, { timeout: 15000 });
  await page.locator('video.player-video').evaluate((video) => { video.muted = true; return video.play().catch(() => {}); });
  await page.waitForFunction(() => document.querySelector('video.player-video').currentTime > 0.3, null, { timeout: 15000 });
  await page.locator('video.player-video').evaluate((video) => { video.currentTime = video.duration * 0.7; });
  await page.waitForFunction(() => { const v = document.querySelector('video.player-video'); return !v.seeking && v.currentTime >= v.duration * 0.69; }, null, { timeout: 15000 });
  return videoState(page);
}

async function signInFromWatch(page) {
  await page.locator('.player-message').getByRole('button', { name: 'Sign in with GitLab' }).click();
  await page.waitForSelector('#authorize');
  await page.click('#authorize');
  await page.waitForSelector('video.player-video');
}

async function scenarioDelivery(browser, work, mode) {
  console.log(`\nDelivery mode: ${mode}`);
  const { mock, site, output } = await stack(work, mode);
  check(/15 videos \(12 GitLab, 3 Confluence\)/.test(output), 'catalogue built from the videos folder and from Confluence over HTTP', output.split('\n')[0]);
  const { context, page, problems, requests } = await newPage(browser);

  await page.goto(site);
  await page.waitForSelector('.card');
  check((await page.locator('.banner-top').innerText()).includes('E2E TEST BANNER'), 'banner text comes from the build setting');
  check(await page.locator('.card').count() === 15, 'home lists every video');

  await page.goto(watchUrl(site, GITLAB_VIDEO));
  await page.waitForSelector('.player-message:not([hidden])');
  check((await page.locator('.player-message').innerText()).includes('Sign in to play'), 'a GitLab video asks for sign-in first');
  check(await page.locator('.transcript').getAttribute('data-state') === 'locked' && !requests.some((url) => url.includes('.transcript.md')),
    'and its transcript is not fetched until then');

  await signInFromWatch(page);
  check(page.url().includes('#/watch/') && !page.url().includes('code='), 'returns to the same video with the one-time code removed from the address', page.url());
  const state = await playAndSeek(page);
  check(state.error === 0 && state.time >= state.duration * 0.69, 'the video plays and seeks', JSON.stringify(state));

  // The transcript is a file next to the video, read with the same sign-in.
  await page.waitForSelector('.transcript[data-state="ready"]');
  const transcriptRequests = requests.filter((url) => url.includes('.transcript.md'));
  check(await page.locator('.transcript .cue').count() === 8, 'the transcript next to the video is read from GitLab', `${await page.locator('.transcript .cue').count()} lines`);
  check(transcriptRequests.length > 0 && transcriptRequests.every((url) => url.startsWith(mock) && !url.includes('access_token=')),
    'with the token in a header, whatever the delivery mode', transcriptRequests[0]);

  const mediaRequests = requests.filter((url) => url.startsWith(mock) && url.includes('/repository/files/'));
  if (mode === 'query-token') {
    check(state.src.startsWith(mock) && state.src.includes('access_token='), 'the player streams straight from the GitLab API');
  } else {
    check(mediaRequests.every((url) => !url.includes('access_token=')), 'the token never appears in an address', mediaRequests[0]);
    check(mode === 'download' ? state.src.startsWith('blob:') : state.src.includes('__media/gitlab'), mode === 'download' ? 'the player plays a downloaded copy' : 'the player goes through the service worker');
  }
  const stored = await page.evaluate(() => ({
    session: Object.keys(sessionStorage).filter((key) => key.endsWith(':auth')).length,
    local: Object.keys(localStorage).filter((key) => key.endsWith(':auth')).length,
  }));
  check(stored.session === 1 && stored.local === 0, 'the token is kept in this tab only');

  // An expired token is renewed without sending the viewer back to GitLab.
  const before = await page.evaluate(() => { const key = Object.keys(sessionStorage).find((k) => k.endsWith(':auth')); const record = JSON.parse(sessionStorage.getItem(key)); record.expiresAt = Date.now() - 1000; sessionStorage.setItem(key, JSON.stringify(record)); return record.access; });
  await page.goto(watchUrl(site, 'gl:agents/agent-handoffs-planner-worker.webm'));
  await page.waitForSelector('video.player-video');
  const renewed = await playAndSeek(page);
  const after = await page.evaluate(() => JSON.parse(sessionStorage.getItem(Object.keys(sessionStorage).find((k) => k.endsWith(':auth')))).access);
  check(renewed.error === 0 && after && after !== before, 'an expired token is refreshed silently and playback continues');

  // History and resume.
  await page.locator('video.player-video').evaluate((video) => video.pause());
  await page.goto(`${site}#/history`);
  await page.waitForSelector('.row');
  check(await page.locator('.row').count() >= 2, 'watched videos appear in History');

  // Confluence attachments play with no GitLab involvement.
  await page.goto(watchUrl(site, CONFLUENCE_VIDEO));
  await page.waitForSelector('video.player-video');
  const confluence = await playAndSeek(page);
  check(confluence.error === 0 && confluence.src.includes('/confluence/download/attachments/98765/'), 'a Confluence attachment plays straight from Confluence', JSON.stringify(confluence));

  check(problems.length === 0, 'no script errors', problems.join(' | '));
  await context.close();
}

async function scenarioProbe(browser, work) {
  console.log('\nDiagnostics page');
  const { site } = await stack(work, 'query-token');
  const { context, page, problems } = await newPage(browser);
  await page.goto(`${site}probe.html`);
  await page.waitForSelector('#probe-signin');
  check((await page.locator('.banner-bottom').innerText()).includes('E2E TEST BANNER'), 'the diagnostics page carries the banners too');
  await page.click('#probe-signin');
  await page.waitForSelector('#authorize');
  await page.click('#authorize');
  await page.waitForSelector('#probe-signout');
  check(page.url().endsWith('probe.html'), 'sign-in started on the diagnostics page returns to it', page.url());

  await page.click('#probe-run-gitlab');
  await page.waitForSelector('#probe-advice:not([hidden])', { timeout: 90000 });
  const rows = await page.locator('#probe-gitlab-results .probe-row').evaluateAll((els) => els.map((el) => `${el.querySelector('.probe-status').dataset.state}: ${el.querySelector('.probe-name').textContent}`));
  check(rows.length === 5 && rows.every((row) => row.startsWith('pass')), 'every GitLab check passes against the mock', rows.join(' | '));
  const advice = await page.locator('#probe-advice').innerText();
  check(advice.includes('OETUBE_MEDIA_DELIVERY=header-proxy'), 'it recommends the header proxy when that works', advice);

  await page.click('#probe-run-confluence');
  await page.waitForSelector('#probe-confluence-results .probe-status[data-state="pass"]', { timeout: 30000 });
  const report = await page.locator('#probe-report').inputValue();
  check(report.includes('[PASS] GitLab') && report.includes('[PASS] Confluence') && !/mock-at-|mock-rt-/.test(report), 'the report lists results and contains no token');
  check(problems.length === 0, 'no script errors', problems.join(' | '));
  await context.close();
}

async function scenarioEdges(browser, work) {
  console.log('\nRefusals and limits');
  // A GitLab that refuses tokens in addresses and ignores Range requests.
  const { site } = await stack(work, 'query-token', ['--no-query-token', '--no-range']);
  const { context, page } = await newPage(browser);

  await page.goto(watchUrl(site, GITLAB_VIDEO));
  await page.locator('.player-message').getByRole('button', { name: 'Sign in with GitLab' }).click();
  await page.waitForSelector('#deny');
  await page.click('#deny');
  await page.waitForSelector('.toast');
  check((await page.locator('.toast').first().innerText()).includes('sign-in did not complete'), 'declining at GitLab is reported and nothing is stored');
  check(await page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.endsWith(':auth')).length) === 0, 'no token after a declined sign-in');

  await page.waitForSelector('.player-message:not([hidden])');
  await signInFromWatch(page);
  await page.waitForSelector('.player-message:not([hidden])', { timeout: 20000 });
  const message = await page.locator('.player-message').innerText();
  check(/could not be played|cannot be played|did not play|not play/i.test(message), 'a video GitLab will not serve shows an explanation instead of a blank player', message.replace(/\s+/g, ' '));
  check(await page.locator('.player-message a', { hasText: 'Open in GitLab' }).count() === 1, 'and offers the file in GitLab as a way out');

  await page.goto(`${site}probe.html`);
  await page.click('#probe-run-gitlab');
  await page.waitForSelector('#probe-advice:not([hidden])', { timeout: 90000 });
  const rows = await page.locator('#probe-gitlab-results .probe-row').evaluateAll((els) => els.map((el) => `${el.querySelector('.probe-status').dataset.state}: ${el.querySelector('.probe-name').textContent}`));
  check(rows.some((row) => row.startsWith('warn: File API')), 'diagnostics notice that partial downloads are not supported', rows.join(' | '));
  check(rows.some((row) => row.startsWith('fail: Playback: Token in the address')), 'diagnostics notice that tokens in addresses are refused', rows.join(' | '));
  const advice = await page.locator('#probe-advice').innerText();
  check(/OETUBE_MEDIA_DELIVERY=(header-proxy|download)/.test(advice) && advice.includes('did not work'), 'and recommend a delivery mode that does work', advice);
  await context.close();
}

async function scenarioLocal(browser, work) {
  console.log('\nBrowser-only features (demo build)');
  const sitePort = await freePort();
  const outDir = path.join(work, 'site-demo');
  build(outDir, {}, ['--demo']);
  start(['tools/serve.py', outDir, '--port', String(sitePort)], { OETUBE_SERVE_QUIET: '1' });
  await waitForPort(sitePort);
  const site = `http://127.0.0.1:${sitePort}/`;
  const { context, page, problems } = await newPage(browser);
  page.on('dialog', (dialog) => dialog.accept());
  const theme = () => page.evaluate(() => document.documentElement.dataset.theme);

  await page.goto(site);
  await page.waitForSelector('.card');
  check((await page.locator('.banner-top').innerText()).includes('DEMO') && (await page.locator('.banner-bottom').innerText()).includes('DEMO'), 'both banners are shown');

  // Search and filters.
  await page.fill('input[type="search"]', 'triage');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.row');
  check(await page.locator('.row').count() === 1 && page.url().includes('#/search'), 'search finds a video by a word in its title');
  await page.goto(`${site}#/search?q=${encodeURIComponent('model:"Atlas-7"')}`);
  await page.waitForSelector('.row');
  check(await page.locator('.row').count() >= 3, 'search can filter by model');

  // Favourite and local edit on the watch page.
  await page.locator('.row a').first().click();
  await page.waitForSelector('video.player-video');
  await page.getByRole('button', { name: 'Favourite' }).click();
  await page.getByRole('button', { name: 'Edit details' }).click();
  await page.fill('#edit-title', 'My local title');
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  check(await page.locator('h1.watch-title').innerText() === 'My local title', 'a local edit changes the title in this browser');

  // Full screen keeps the banners on screen.
  await page.keyboard.press('f');
  await page.waitForFunction(() => document.documentElement.classList.contains('player-fs'));
  const boxes = await page.evaluate(() => {
    const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return { top: r.top, bottom: r.bottom }; };
    return { top: box('.banner-top'), bottom: box('.banner-bottom'), player: box('.player'), height: window.innerHeight };
  });
  check(boxes.top.top === 0 && boxes.bottom.bottom === boxes.height && boxes.player.top >= boxes.top.bottom && boxes.player.bottom <= boxes.bottom.top,
    'in full screen the video sits between the two banners', JSON.stringify(boxes));
  await page.keyboard.press('f');
  await page.waitForFunction(() => !document.documentElement.classList.contains('player-fs'));

  // Transcripts: a Markdown file next to the video.
  await page.goto(watchUrl(site, GITLAB_VIDEO));
  await page.waitForSelector('.transcript[data-state="ready"]');
  check(await page.locator('.transcript .cue').count() === 8, 'a transcript next to the video is shown on its page');
  await page.locator('video.player-video').evaluate((video) => { video.muted = true; });
  await page.locator('.transcript .cue .timestamp', { hasText: '00:12' }).click();
  await page.waitForFunction(() => { const v = document.querySelector('video.player-video'); return !v.seeking && v.currentTime >= 12; }, null, { timeout: 15000 });
  await page.waitForSelector('.transcript .cue.is-current');
  const spoken = await page.locator('.transcript .cue.is-current').innerText();
  check(/^00:1[257]/.test(spoken), 'clicking a time in it jumps the video there and marks the line being spoken', spoken.slice(0, 40));
  await page.locator('video.player-video').evaluate((video) => video.pause());

  await page.goto(watchUrl(site, 'gl:rag/rag-over-a-messy-wiki.webm'));
  await page.waitForSelector('.transcript[data-state="ready"]');
  check(await page.locator('.transcript .cue').count() === 0 && await page.locator('.transcript-text p').count() === 4 && await page.locator('.transcript-follow').count() === 0,
    'a transcript without times is shown as plain paragraphs');
  check(await page.locator('.desc .markdown strong').innerText() === 'inconsistent structure', 'bold text in a description is drawn (it used to freeze the page)');

  await page.goto(watchUrl(site, 'gl:evals/evals-before-prompts.webm'));
  await page.waitForSelector('.transcript[data-state="none"]');
  check((await page.locator('.transcript').innerText()).includes('No transcript is available for this video.'), 'a video without a transcript says so');
  await page.goto(watchUrl(site, CONFLUENCE_VIDEO));
  await page.waitForSelector('.transcript[data-state="none"]');
  check(true, 'and so does a video from Confluence');
  await page.locator('video.player-video').evaluate((video) => video.pause());

  // Theme choice survives a reload.
  await page.goto(`${site}#/settings`);
  for (const [id, label] of [['crayon', 'Crayon'], ['sketch', 'Hand-drawn']]) {
    await page.locator(`.theme-card-${id}`).click();
    const applied = await page.evaluate(() => ({
      theme: document.documentElement.dataset.theme,
      paper: getComputedStyle(document.body).backgroundImage,
      filters: [...document.querySelectorAll('#fx-defs filter')].map((filter) => filter.id).join(' '),
      doodle: getComputedStyle(document.querySelector('.nav-doodle')).display,
      banner: getComputedStyle(document.querySelector('.banner-top')).backgroundColor,
      bannerFont: getComputedStyle(document.querySelector('.banner-top')).fontFamily,
    }));
    check(applied.theme === id && applied.paper !== 'none' && applied.doodle === 'block' && applied.filters === 'fx-pencil fx-pencil-fine fx-crayon',
      `the ${label} theme can be chosen and draws its paper`, JSON.stringify(applied));
    check(applied.banner === 'rgb(164, 38, 44)' && applied.bannerFont.startsWith('system-ui'), 'and leaves the banners exactly as they are', JSON.stringify(applied));
  }
  await page.locator('.theme-card-geocities').click();
  check(await theme() === 'geocities', 'the Geocities theme can be chosen');
  await page.reload();
  await page.waitForSelector('.theme-card-geocities');
  check(await theme() === 'geocities', 'and is remembered');

  // Export the profile, erase everything, import it again.
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: /Export profile/ }).click()]);
  const profilePath = path.join(work, 'profile.md');
  await download.saveAs(profilePath);
  const profile = readFileSync(profilePath, 'utf8');
  check(profile.includes('oetube-profile: 1') && profile.includes('My local title') && profile.includes('geocities'), 'the Markdown profile holds settings, favourites and edits');

  await page.getByRole('button', { name: 'Erase everything' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme !== 'geocities');
  await page.goto(`${site}#/favourites`);
  await page.waitForSelector('.empty');
  check(await page.locator('.card, .row').count() === 0, 'erasing clears favourites and the theme');

  await page.goto(`${site}#/settings`);
  await page.setInputFiles('input[type="file"]', profilePath);
  await page.getByRole('button', { name: 'Replace what is here' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'geocities');
  await page.goto(`${site}#/favourites`);
  await page.waitForSelector('.card, .row');
  check((await page.locator('.card, .row').first().innerText()).includes('My local title'), 'importing the profile brings back favourites, edits and theme');

  // Narrow screens: the navigation becomes a drawer.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto(site);
  await page.waitForSelector('.card');
  const hidden = await page.evaluate(() => document.querySelector('#nav').getBoundingClientRect().right <= 0);
  await page.getByRole('button', { name: 'Menu' }).click();
  await page.waitForFunction(() => document.querySelector('#nav').getBoundingClientRect().left >= 0);
  check(hidden, 'on a phone-sized screen the navigation opens as a drawer');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  check(overflow <= 0, 'and the page does not scroll sideways', `overflow ${overflow}px`);

  check(problems.length === 0, 'no script errors', problems.join(' | '));
  await context.close();
}

async function main() {
  const work = mkdtempSync(path.join(os.tmpdir(), 'oetube-e2e-'));
  const browser = await chromium.launch();
  try {
    for (const mode of ['query-token', 'header-proxy', 'download']) await scenarioDelivery(browser, work, mode);
    await scenarioLocal(browser, work);
    await scenarioProbe(browser, work);
    await scenarioEdges(browser, work);
  } finally {
    await browser.close();
    for (const child of children) child.kill();
    rmSync(work, { recursive: true, force: true });
  }
  console.log(`\n${passed} passed, ${failures.length} failed`);
  if (failures.length) { for (const label of failures) console.log(`  failed: ${label}`); process.exit(1); }
}

main().catch((error) => {
  console.error(error);
  for (const child of children) child.kill();
  process.exit(1);
});
