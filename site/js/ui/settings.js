// Settings: appearance, playback, history, the Markdown profile for power
// users, the GitLab account, and facts about this deployment.

import { h, copyText, downloadText, fmtDateTime, plural, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { exportProfile, parseProfile } from '../profile.js';
import { switchInput } from './watch.js';

const THEMES = [
  ['system', 'System', 'Follows your device'],
  ['light', 'Light', 'Bright and clean'],
  ['dark', 'Dark', 'Easy on the eyes'],
  ['geocities', 'Geocities', 'Under construction since 1996'],
  ['crayon', 'Crayon', 'Coloured in, mostly inside the lines'],
  ['sketch', 'Hand-drawn', 'Pencil on squared paper'],
];

const SHORTCUTS = [
  ['/', 'Search'],
  ['k or Space', 'Play or pause'],
  ['j / l', 'Back or forward 10 seconds'],
  ['← / →', 'Back or forward 5 seconds'],
  ['↑ / ↓', 'Volume (when the player is focused)'],
  ['m', 'Mute'],
  ['f', 'Full screen'],
  ['0–9', 'Jump to 0%–90%'],
  ['< / >', 'Slower or faster'],
];

function panel(title, ...children) {
  return h('section', { class: 'panel' }, h('h2', null, title), children);
}

function switchRow(label, hint, on, onChange) {
  return h('label', { class: 'switch-line' },
    h('span', { class: 'switch-text' }, h('span', null, label), hint ? h('span', { class: 'field-hint' }, hint) : null),
    switchInput(on, onChange));
}

export function settingsView(ctx) {
  const prefs = store.prefs();
  const chosenTheme = prefs.theme || 'system';
  const titleOf = (id) => { const video = ctx.catalog.get(id); return video ? video.title : ''; };

  // ---- appearance --------------------------------------------------------

  const themes = h('div', { class: 'theme-grid', role: 'radiogroup', 'aria-label': 'Theme' },
    THEMES.map(([value, label, hint]) => {
      const input = h('input', { type: 'radio', name: 'theme', value, class: 'offscreen' });
      input.checked = chosenTheme === value;
      input.addEventListener('change', () => store.setPref('theme', value === 'system' ? '' : value));
      return h('label', { class: `theme-card theme-card-${value}` },
        input,
        h('span', { class: 'theme-swatch', 'aria-hidden': 'true' }, h('i'), h('i'), h('i')),
        h('span', { class: 'theme-name' }, label),
        h('span', { class: 'field-hint' }, value === 'system' && ctx.config.defaultTheme !== 'system' ? `This site's default (${ctx.config.defaultTheme})` : hint));
    }));

  // ---- profile export and import ------------------------------------------

  const importResult = h('div', { class: 'import-result' });
  const fileInput = h('input', { type: 'file', accept: '.md,.markdown,.txt,text/markdown,text/plain', class: 'offscreen', 'aria-label': 'Profile file' });

  function showImport(result) {
    if (!result.ok) {
      importResult.replaceChildren(h('p', { class: 'note note-error' }, icon('warning', 18), ' ', result.error));
      return;
    }
    const { counts } = result;
    const apply = (mode) => {
      store.importState(result.data, mode);
      toast(mode === 'replace' ? 'Profile replaced' : 'Profile merged');
    };
    importResult.replaceChildren(h('div', { class: 'import-card' },
      h('p', null, h('strong', null, 'This file contains: '),
        [plural(counts.favourites, 'favourite'), `${counts.watchLater} in Watch later`, plural(counts.history, 'history entry', 'history entries'),
          plural(counts.overrides, 'local edit'), plural(counts.prefs, 'setting')].join(', '), '.'),
      result.warnings.length ? h('p', { class: 'field-hint' }, `${plural(result.warnings.length, 'line')} could not be read and will be skipped.`) : null,
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => apply('merge') }, 'Merge with what is here'),
        h('button', {
          type: 'button', class: 'btn',
          onclick: () => { if (window.confirm('Replace everything stored in this browser with the contents of this file?')) apply('replace'); },
        }, 'Replace what is here'),
        h('button', { type: 'button', class: 'btn', onclick: () => importResult.replaceChildren() }, 'Cancel'))));
  }

  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { showImport({ ok: false, error: 'The file is too large to be an OETube profile.' }); return; }
    showImport(parseProfile(await file.text()));
  });

  const doExport = () => {
    const stamp = new Date().toISOString().slice(0, 10);
    downloadText(`oetube-profile-${stamp}.md`, exportProfile(store.exportState(), titleOf));
    toast('Profile saved to your downloads');
  };

  // ---- account -----------------------------------------------------------

  const gitlab = ctx.config.gitlab;
  const signedIn = ctx.auth.isSignedIn();
  const needsGitLab = ctx.catalog.videos.some((video) => video.media && video.media.type === 'gitlab');
  const account = !ctx.auth.configured
    ? h('p', { class: 'muted' }, needsGitLab
      ? 'GitLab sign-in is not set up for this site, so videos stored in GitLab cannot be played. Whoever maintains the site needs to set OETUBE_OAUTH_APP_ID.'
      : 'No sign-in is needed: the videos on this site are bundled with it.')
    : h('div', null,
      h('p', null, signedIn
        ? 'You are signed in. OETube can read videos from the videos project on your behalf.'
        : 'Sign in to play videos stored in GitLab. OETube asks for read-only access to repositories.'),
      h('div', { class: 'btn-row' },
        signedIn
          ? h('button', { type: 'button', class: 'btn', onclick: () => ctx.auth.signOut().then(() => toast('Signed out')) }, 'Sign out')
          : h('button', { type: 'button', class: 'btn btn-primary', onclick: () => ctx.auth.login(location.hash).catch((error) => toast(error.message)) }, 'Sign in with GitLab')),
      h('dl', { class: 'facts' },
        h('dt', null, 'GitLab'), h('dd', null, gitlab.url || 'not set'),
        h('dt', null, 'Videos project'), h('dd', null, gitlab.project || 'not set'),
        h('dt', null, 'Token kept in'), h('dd', null, gitlab.tokenStorage === 'local' ? 'This browser, until you sign out' : 'This tab only')));

  // ---- about -------------------------------------------------------------

  const build = ctx.catalog.build || {};
  const sources = build.sources || {};
  const warnings = Array.isArray(build.warnings) ? build.warnings : [];
  const about = h('div', null,
    h('dl', { class: 'facts' },
      h('dt', null, 'Videos'), h('dd', null, `${ctx.catalog.videos.length} (${sources.gitlab || 0} from GitLab, ${sources.confluence || 0} from Confluence)`),
      h('dt', null, 'Catalogue built'), h('dd', null, ctx.catalog.generatedAt ? fmtDateTime(ctx.catalog.generatedAt) : 'never'),
      ctx.config.build.pipeline ? [h('dt', null, 'Pipeline'), h('dd', null, `#${ctx.config.build.pipeline}${ctx.config.build.commit ? ` (${ctx.config.build.commit})` : ''}`)] : null,
      h('dt', null, 'Video delivery'), h('dd', null, gitlab.delivery),
      ctx.auth.configured ? [h('dt', null, 'OAuth redirect URI'), h('dd', null,
        h('code', null, ctx.auth.redirectUri), ' ',
        h('button', { type: 'button', class: 'link-btn', onclick: () => copyText(ctx.auth.redirectUri).then(() => toast('Copied')) }, 'Copy'))] : null),
    warnings.length ? h('details', { class: 'disclosure' },
      h('summary', null, `${plural(build.warningCount || warnings.length, 'build warning')}`),
      h('ul', { class: 'warning-list' }, warnings.map((warning) => h('li', null, warning)))) : null,
    h('div', { class: 'btn-row' }, h('a', { class: 'btn', href: 'probe.html' }, icon('info', 18), h('span', null, 'Diagnostics'))));

  // ---- page --------------------------------------------------------------

  const el = h('div', { class: 'settings' },
    h('div', { class: 'page-head' }, h('div', { class: 'page-head-text' },
      h('h1', null, 'Settings'),
      h('p', { class: 'page-sub' }, 'Everything here is stored in this browser only. Nothing is sent to a server.'))),

    panel('Appearance', themes),

    panel('Playback',
      switchRow('Autoplay the next video', 'When a video ends, start the first one under "Up next".', prefs.autoplayNext, (on) => store.setPref('autoplayNext', on))),

    panel('History and lists',
      switchRow('Record watch history', 'Remembers what you played and where you stopped, so videos can resume.', prefs.historyEnabled, (on) => store.setPref('historyEnabled', on)),
      switchRow('Remove watched videos from Watch later', '', prefs.removeWatchedFromWatchLater, (on) => store.setPref('removeWatchedFromWatchLater', on)),
      h('div', { class: 'btn-row' },
        h('button', {
          type: 'button', class: 'btn',
          onclick: () => { if (window.confirm('Clear all watch history? Resume positions are forgotten too.')) { store.clearHistory(); toast('Watch history cleared'); } },
        }, icon('trash', 18), h('span', null, 'Clear watch history')),
        h('button', {
          type: 'button', class: 'btn btn-danger',
          onclick: () => {
            if (window.confirm('Erase everything OETube stores in this browser: settings, favourites, Watch later, history and your local edits?')) {
              store.clearEverything();
              toast('Everything was erased');
            }
          },
        }, icon('trash', 18), h('span', null, 'Erase everything')))),

    panel('Your data',
      h('p', null, 'Save everything OETube remembers (settings, favourites, Watch later, history and your local edits) as one Markdown file. Keep it as a backup, edit it by hand, or import it in another browser.'),
      h('div', { class: 'btn-row' },
        h('button', { type: 'button', class: 'btn btn-primary', onclick: doExport }, icon('download', 18), h('span', null, 'Export profile (.md)')),
        h('button', { type: 'button', class: 'btn', onclick: () => fileInput.click() }, icon('upload', 18), h('span', null, 'Import profile…')),
        fileInput),
      importResult),

    panel('GitLab account', account),

    panel('Keyboard shortcuts',
      h('dl', { class: 'facts facts-keys' }, SHORTCUTS.flatMap(([keys, what]) => [h('dt', null, h('kbd', null, keys)), h('dd', null, what)]))),

    panel('About this site', about));

  return { el, title: 'Settings', deps: ['prefs'] };
}
