// Diagnostics: checks, from the viewer's own browser, the things OETube
// depends on but cannot know in advance about a GitLab or Confluence
// installation: whether sign-in works, whether the file API allows this
// site to read from it, whether videos stream and seek, and which way of
// delivering the token works. Run it once after setting the site up.

import { h, copyText, fmtBytes, fmtDuration, setChildren, toast } from './util.js';
import { icon, logoMark } from './icons.js';
import { loadCatalog, loadConfig } from './data.js';
import { createAuth } from './auth.js';
import { gitlabRawUrl, resolveMedia } from './media.js';
import { installEffects } from './fx.js';

const TIMEOUT_MS = 20000;
const DOWNLOAD_TEST_LIMIT = 64 * 1024 * 1024;
// How a Git LFS pointer file starts (matched loosely so no address is spelled out here).
const LFS_POINTER = /^version \S*git-lfs/;
const MODES = [
  ['header-proxy', 'Header proxy', 'the token stays out of addresses and logs'],
  ['query-token', 'Token in the address', 'works on most installations'],
  ['download', 'Download, then play', 'a last resort: slow for large files'],
];

const results = [];
let facts = [];

const redact = (text) => String(text).replace(/(access_token|private_token|code|refresh_token)=[^&\s]+/g, '$1=…');

function statusBadge(state) {
  const label = { pass: 'PASS', warn: 'CHECK', fail: 'FAIL', skip: 'SKIPPED', run: '…' }[state] || state;
  return h('span', { class: 'probe-status', dataset: { state } }, label);
}

function resultRow(result) {
  return h('div', { class: 'probe-row' },
    statusBadge(result.state),
    h('div', null,
      h('div', { class: 'probe-name' }, result.name),
      result.detail ? h('div', { class: 'probe-detail' }, result.detail) : null));
}

/** Show a list of results that fills in as each check finishes. */
function resultList(host) {
  const rows = [];
  const paint = () => setChildren(host, rows.map(resultRow));
  return {
    async run(group, name, fn) {
      const row = { group, name, state: 'run', detail: '' };
      rows.push(row);
      paint();
      let outcome;
      try {
        outcome = await fn();
      } catch (error) {
        outcome = { state: 'fail', detail: `Unexpected error: ${error && error.message ? error.message : error}` };
      }
      Object.assign(row, outcome, { detail: redact(outcome.detail || '') });
      results.push(row);
      paint();
      return row;
    },
    clear() {
      for (const row of rows) {
        const at = results.indexOf(row);
        if (at >= 0) results.splice(at, 1);
      }
      rows.length = 0;
      paint();
    },
  };
}

const once = (target, names, ms) => new Promise((resolve) => {
  const done = (name) => { clearTimeout(timer); names.forEach((n) => target.removeEventListener(n, handlers[n])); resolve(name); };
  const handlers = Object.fromEntries(names.map((name) => [name, () => done(name)]));
  names.forEach((name) => target.addEventListener(name, handlers[name]));
  const timer = setTimeout(() => done('timeout'), ms);
});

/** Load src in a real <video>, then seek most of the way through it. */
async function playTest(src, stage) {
  let blocked = '';
  const onViolation = (event) => {
    if (String(event.violatedDirective || '').startsWith('media-src')) blocked = event.blockedURI || 'another host';
  };
  document.addEventListener('securitypolicyviolation', onViolation);
  const video = h('video', { preload: 'metadata', playsinline: true });
  video.muted = true;
  stage.append(video);
  try {
    video.src = src;
    const first = await once(video, ['loadedmetadata', 'error'], TIMEOUT_MS);
    if (first !== 'loadedmetadata') {
      return { ok: false, blocked, reason: first === 'timeout' ? 'nothing loaded within 20 seconds' : `the browser could not load it (media error ${video.error ? video.error.code : '?'})` };
    }
    const duration = video.duration;
    if (!Number.isFinite(duration) || duration <= 0) return { ok: true, duration: 0, seekMs: null };
    const started = performance.now();
    video.currentTime = duration * 0.8;
    const second = await once(video, ['seeked', 'error'], TIMEOUT_MS);
    if (second !== 'seeked') return { ok: true, duration, seekMs: null, seekFailed: true };
    return { ok: true, duration, seekMs: Math.round(performance.now() - started) };
  } finally {
    document.removeEventListener('securitypolicyviolation', onViolation);
    video.removeAttribute('src');
    video.load();
    video.remove();
  }
}

function describePlay(test) {
  if (!test.ok) {
    if (test.blocked) {
      let origin = test.blocked;
      try { origin = new URL(test.blocked).origin; } catch (error) { /* keep as reported */ }
      return { state: 'fail', detail: `The video was redirected to ${origin}, which this site is not allowed to load from. Add it to OETUBE_EXTRA_MEDIA_HOSTS and rebuild.` };
    }
    return { state: 'fail', detail: `Did not play: ${test.reason}.` };
  }
  const length = test.duration ? `Loaded (${fmtDuration(test.duration)} long)` : 'Loaded';
  if (test.seekFailed) return { state: 'warn', detail: `${length}, but jumping ahead did not finish within 20 seconds. The server probably does not support partial downloads.` };
  if (test.seekMs == null) return { state: 'pass', detail: `${length}.` };
  if (test.seekMs > 4000) return { state: 'warn', detail: `${length}; jumping ahead took ${(test.seekMs / 1000).toFixed(1)} s, which suggests the whole file is downloaded first.` };
  return { state: 'pass', detail: `${length}; jumping ahead took ${test.seekMs} ms.` };
}

async function boot() {
  const main = document.getElementById('main');
  installEffects();
  const [config, loaded] = await Promise.all([loadConfig(), loadCatalog()]);
  const auth = createAuth(config);
  const gitlab = config.gitlab;
  const videos = Array.isArray(loaded.raw.videos) ? loaded.raw.videos.filter((video) => video && video.media) : [];
  const gitlabVideos = videos.filter((video) => video.media.type === 'gitlab');
  const confluenceVideos = videos.filter((video) => video.media.type === 'confluence');
  const stage = h('div', { class: 'probe-stage', 'aria-hidden': 'true' });

  setChildren(document.getElementById('header'),
    h('div', { class: 'header-start' },
      h('a', { class: 'logo', href: './', 'aria-label': 'OETube home' }, logoMark(), h('span', { class: 'logo-word' }, 'OETube')),
      h('span', { class: 'probe-title' }, 'Diagnostics')),
    h('div', { class: 'header-center' }),
    h('div', { class: 'header-end' }, h('a', { class: 'btn', href: './' }, 'Back to OETube')));

  // ---- facts about this deployment ---------------------------------------

  facts = [
    ['Address', location.origin + location.pathname.replace(/[^/]*$/, '')],
    ['Secure context (HTTPS)', window.isSecureContext ? 'yes' : 'no – the header proxy cannot be used'],
    ['Service workers', 'serviceWorker' in navigator ? 'available' : 'not available'],
    ['GitLab', gitlab.url || 'not set'],
    ['Videos project', gitlab.project || 'not set (OETUBE_VIDEOS_PROJECT)'],
    ['OAuth application ID', gitlab.oauthAppId ? 'set' : 'not set (OETUBE_OAUTH_APP_ID)'],
    ['Redirect URI to register', auth.redirectUri],
    ['Video delivery', gitlab.delivery],
    ['Confluence', config.confluence.url || 'not set'],
    ['Catalogue', loaded.error ? 'could not be loaded' : `${videos.length} videos (${gitlabVideos.length} GitLab, ${confluenceVideos.length} Confluence)`],
    ['Built', config.build.time || 'unknown'],
  ];

  // ---- sign-in -----------------------------------------------------------

  const signInBox = h('div');
  function paintSignIn() {
    const error = location.hash.startsWith('#error=') ? decodeURIComponent(location.hash.slice(7)) : '';
    if (!auth.configured) {
      setChildren(signInBox, h('p', { class: 'muted' }, 'GitLab sign-in is not configured: the site was built without OETUBE_OAUTH_APP_ID or a GitLab address.'));
      return;
    }
    const signedIn = auth.isSignedIn();
    setChildren(signInBox,
      error ? h('p', { class: 'note note-error' }, icon('warning', 18), ` Sign-in did not complete: ${error}`) : null,
      h('p', null, signedIn
        ? 'You are signed in to GitLab in this tab.'
        : 'Sign in first. GitLab asks you to approve read-only access to repositories, then sends you back here.'),
      h('div', { class: 'btn-row' }, signedIn
        ? h('button', { type: 'button', class: 'btn', id: 'probe-signout', onclick: () => auth.signOut().then(() => toast('Signed out')) }, 'Sign out')
        : h('button', {
          type: 'button', class: 'btn btn-primary', id: 'probe-signin',
          onclick: () => auth.login('#/', 'probe.html').catch((failure) => toast(failure.message)),
        }, 'Sign in with GitLab')),
      !signedIn ? h('p', { class: 'field-hint' },
        'If GitLab shows "The redirect URI included is not valid", the OAuth application must list exactly the redirect URI shown above, including the final slash.') : null);
  }
  auth.onChange(paintSignIn);
  paintSignIn();

  // ---- GitLab checks -----------------------------------------------------

  const option = (video) => h('option', { value: video.id }, `${video.title}${video.size ? ` (${fmtBytes(video.size)})` : ''}`);
  const gitlabSelect = h('select', { class: 'select', id: 'probe-gitlab-video', 'aria-label': 'Video to test' }, gitlabVideos.slice(0, 300).map(option));
  const gitlabHost = h('div', { class: 'probe-list', id: 'probe-gitlab-results' });
  const gitlabList = resultList(gitlabHost);
  const advice = h('p', { class: 'note', id: 'probe-advice', hidden: true });

  async function apiCheck(url, token) {
    const abort = new AbortController();
    let response;
    try {
      response = await fetch(url, {
        headers: { Authorization: `Bearer ${token}`, Range: 'bytes=0-1023' },
        credentials: 'omit',
        cache: 'no-store',
        signal: abort.signal,
      });
    } catch (error) {
      return { state: 'fail', cors: false, detail: 'The browser could not read from the GitLab API from this site. Either GitLab is unreachable, or it does not allow cross-origin reads (CORS). The header proxy and download modes need this, and so do transcripts (unless OETUBE_TRANSCRIPTS=site); the token-in-address mode does not.' };
    }
    if (response.status === 401 || response.status === 403) {
      abort.abort();
      return { state: 'fail', cors: true, detail: `GitLab refused the token (HTTP ${response.status}). Check that the OAuth application has the read_repository scope and that your account can see the videos project.` };
    }
    if (response.status === 404) {
      abort.abort();
      return { state: 'fail', cors: true, detail: 'GitLab answered 404. Check OETUBE_VIDEOS_PROJECT, that your account can see the project, and that the file still exists on the branch the catalogue was built from.' };
    }
    if (!response.ok) {
      abort.abort();
      return { state: 'fail', cors: true, detail: `GitLab answered HTTP ${response.status}.` };
    }
    // Read only the start, then stop: with no Range support this is the whole file.
    const reader = response.body ? response.body.getReader() : null;
    let head = new Uint8Array(0);
    if (reader) {
      const { value } = await reader.read();
      if (value) head = value.slice(0, 64);
      reader.cancel().catch(() => {});
    }
    abort.abort();
    if (LFS_POINTER.test(new TextDecoder().decode(head))) {
      return { state: 'fail', cors: true, detail: 'GitLab sent the Git LFS pointer instead of the video. This GitLab version does not support "lfs=true" on the raw-file API; store the videos as ordinary files, or upgrade GitLab.' };
    }
    const type = response.headers.get('Content-Type') || 'unknown type';
    if (response.status === 206) return { state: 'pass', cors: true, ranges: true, detail: `Readable from this site, and partial downloads work (HTTP 206, ${type}).` };
    return { state: 'warn', cors: true, ranges: false, detail: `Readable from this site, but GitLab ignored the request for part of the file (HTTP ${response.status}). Videos will play; jumping ahead in large ones will be slow.` };
  }

  async function runGitlab() {
    gitlabList.clear();
    advice.hidden = true;
    const video = gitlabVideos.find((item) => item.id === gitlabSelect.value);
    if (!video) return;
    const token = await auth.getToken();
    const signedIn = await gitlabList.run('GitLab', 'Signed in', async () => (token
      ? { state: 'pass', detail: 'A token is available in this tab.' }
      : { state: 'fail', detail: 'Sign in with GitLab first (step 1).' }));
    if (signedIn.state !== 'pass') return;

    const api = await gitlabList.run('GitLab', 'File API readable from this site', () => apiCheck(gitlabRawUrl(gitlab, video.media), token));

    const outcome = {};
    for (const [mode, label] of MODES) {
      const row = await gitlabList.run('GitLab', `Playback: ${label} (${mode})`, async () => {
        if (mode === 'download' && video.size && video.size > DOWNLOAD_TEST_LIMIT) {
          return { state: 'skip', detail: `Not tried: this file is ${fmtBytes(video.size)}. It would work if the file API check above passed.` };
        }
        if (mode !== 'query-token' && api.cors === false) {
          return { state: 'skip', detail: 'Not tried: it needs the file API to be readable from this site.' };
        }
        const resolved = await resolveMedia(video, { config: { ...config, gitlab: { ...gitlab, delivery: mode } }, auth });
        if (resolved.needsAuth) return { state: 'fail', detail: 'GitLab no longer accepts the token. Sign in again.' };
        if (resolved.error) return { state: 'fail', detail: resolved.error };
        try {
          return describePlay(await playTest(resolved.src, stage));
        } finally {
          if (resolved.release) resolved.release();
        }
      });
      outcome[mode] = row.state;
    }

    const usable = MODES.filter(([mode]) => outcome[mode] === 'pass').concat(MODES.filter(([mode]) => outcome[mode] === 'warn'));
    const best = usable[0];
    let text;
    if (!best) {
      text = 'No way of playing this video worked. Fix the failures above (most often the OAuth scope, project access, or an LFS/object-storage setting), then run the checks again.';
    } else if (best[0] === gitlab.delivery) {
      text = `This site is set to OETUBE_MEDIA_DELIVERY=${gitlab.delivery}, which is the best choice here (${best[2]}).`;
    } else {
      text = `Recommended: set the CI/CD variable OETUBE_MEDIA_DELIVERY=${best[0]} (${best[2]}) and run the pipeline again. It is currently ${gitlab.delivery}`
        + `${['pass', 'warn'].includes(outcome[gitlab.delivery]) ? ', which also works.' : ', which did not work in this test.'}`;
    }
    results.push({ group: 'GitLab', name: 'Advice', state: best ? 'pass' : 'fail', detail: text });
    setChildren(advice, icon('info', 18), ' ', text);
    advice.hidden = false;
    paintReport();
  }

  // ---- Confluence check --------------------------------------------------

  const confluenceSelect = h('select', { class: 'select', id: 'probe-confluence-video', 'aria-label': 'Confluence video to test' }, confluenceVideos.slice(0, 300).map(option));
  const confluenceHost = h('div', { class: 'probe-list', id: 'probe-confluence-results' });
  const confluenceList = resultList(confluenceHost);

  async function runConfluence() {
    confluenceList.clear();
    const video = confluenceVideos.find((item) => item.id === confluenceSelect.value);
    if (!video) return;
    await confluenceList.run('Confluence', 'Playback straight from Confluence', async () => {
      const resolved = await resolveMedia(video, { config, auth });
      if (resolved.error) return { state: 'fail', detail: resolved.error };
      const test = await playTest(resolved.src, stage);
      if (test.ok || test.blocked) return describePlay(test);
      return {
        state: 'fail',
        detail: `Did not play: ${test.reason}. The usual causes: you are not logged in to Confluence in this browser; Confluence and this site are on unrelated domains, so the browser will not send your Confluence login with the request; or the attachment is in a format this browser cannot play. Viewers can still use "Open in Confluence".`,
      };
    });
    paintReport();
  }

  // ---- report ------------------------------------------------------------

  const report = h('textarea', { class: 'input probe-report', id: 'probe-report', readonly: true, spellcheck: 'false', 'aria-label': 'Diagnostics report' });
  function paintReport() {
    const lines = ['OETube diagnostics', new Date().toISOString(), `Browser: ${navigator.userAgent}`, ''];
    for (const [name, value] of facts) lines.push(`${name}: ${value}`);
    lines.push(`Signed in to GitLab: ${auth.isSignedIn() ? 'yes' : 'no'}`, '');
    if (!results.length) lines.push('No checks have been run yet.');
    for (const row of results) lines.push(`[${row.state.toUpperCase()}] ${row.group} – ${row.name}: ${row.detail}`);
    report.value = redact(lines.join('\n'));
  }
  paintReport();

  // ---- page --------------------------------------------------------------

  const panel = (title, ...children) => h('section', { class: 'panel' }, h('h2', null, title), children);
  setChildren(main,
    h('div', { class: 'page-head' },
      h('div', null,
        h('h1', null, 'Diagnostics'),
        h('p', { class: 'page-sub' }, 'Checks what this site needs from GitLab and Confluence, using your browser and your account. Nothing is changed, and nothing leaves your network.'))),
    panel('This site', h('dl', { class: 'facts' }, facts.flatMap(([name, value]) => [h('dt', null, name), h('dd', null, value)]))),
    panel('1. Sign in to GitLab', signInBox),
    panel('2. Videos stored in GitLab',
      gitlabVideos.length
        ? [
          h('p', null, 'Pick a video, ideally a long one, and run the checks. Each way of delivering the video is tried in turn.'),
          h('div', { class: 'probe-controls' },
            gitlabSelect,
            h('button', { type: 'button', class: 'btn btn-primary', id: 'probe-run-gitlab', onclick: () => runGitlab().catch((error) => toast(String(error))) }, 'Run checks')),
          gitlabHost,
          advice,
        ]
        : h('p', { class: 'muted' }, 'The catalogue has no videos that are played from GitLab, so there is nothing to check here.')),
    panel('3. Videos attached to Confluence pages',
      confluenceVideos.length
        ? [
          h('p', null, 'These play with your existing Confluence login. Make sure you are logged in to Confluence in this browser first.'),
          h('div', { class: 'probe-controls' },
            confluenceSelect,
            h('button', { type: 'button', class: 'btn btn-primary', id: 'probe-run-confluence', onclick: () => runConfluence().catch((error) => toast(String(error))) }, 'Run check')),
          confluenceHost,
        ]
        : h('p', { class: 'muted' }, 'The catalogue has no videos that are played from Confluence.')),
    panel('Report',
      h('p', null, 'A plain-text summary to keep or pass to whoever maintains the site. It includes the GitLab and Confluence addresses, but never a token.'),
      report,
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn', onclick: () => { paintReport(); copyText(report.value).then((ok) => toast(ok ? 'Report copied' : 'Could not copy')); } }, icon('link', 18), h('span', null, 'Copy report')))),
    stage);
}

boot().catch((error) => {
  console.error(error);
  const main = document.getElementById('main');
  if (main) main.replaceChildren(h('p', { class: 'boot' }, 'The diagnostics page could not start. Reload the page.'));
});
