// OETube entry point: load the deployment settings and the catalogue, then
// draw the page for the current "#/..." address and redraw when it changes.

import { h, toast } from './util.js';
import * as store from './store.js';
import { Catalog, loadCatalog, loadConfig } from './data.js';
import { createAuth } from './auth.js';
import { parseHash } from './router.js';
import { createShell } from './ui/shell.js';
import { installEffects } from './fx.js';
import {
  categoryView, favouritesView, historyView, homeView, newestView, notFoundView, searchView, watchLaterView,
} from './ui/views.js';
import { watchView } from './ui/watch.js';
import { settingsView } from './ui/settings.js';

const ROUTES = {
  home: homeView,
  newest: newestView,
  category: categoryView,
  search: searchView,
  watch: watchView,
  favourites: favouritesView,
  'watch-later': watchLaterView,
  history: historyView,
  settings: settingsView,
};

async function boot() {
  const main = document.getElementById('main');
  installEffects();
  const [config, loaded] = await Promise.all([loadConfig(), loadCatalog()]);
  const auth = createAuth(config);
  const callback = await auth.handleCallback();
  if (callback.handled && callback.returnPage) {
    // The sign-in was started from the diagnostics page: go back to it.
    location.replace(callback.returnPage + (callback.error ? `#error=${encodeURIComponent(callback.error)}` : ''));
    return;
  }
  const ctx = { config, auth, catalog: new Catalog(loaded.raw), visits: store.countVisit() };
  const shell = createShell(ctx);

  let view = null;
  let viewKey = '';

  function render({ keepScroll = false } = {}) {
    // Anything that is not "#/..." (an in-page anchor, say) leaves the page as it is.
    if (location.hash && !location.hash.startsWith('#/') && view) return;
    const route = parseHash(location.hash);
    const key = `${route.name}/${route.segments.slice(1).join('/')}`;
    const scroll = window.scrollY;
    if (view && view.destroy) view.destroy();
    let next;
    try {
      next = (ROUTES[route.name] || notFoundView)(ctx, route);
    } catch (error) {
      console.error(error);
      next = { el: h('div', { class: 'empty' }, h('h2', null, 'Something went wrong showing this page'), h('p', null, String(error && error.message ? error.message : error))), title: 'Error' };
    }
    view = next;
    shell.setRoute(route);
    main.replaceChildren(view.el);
    document.title = view.title ? `${view.title} – OETube` : 'OETube';
    if (keepScroll || key === viewKey) window.scrollTo(0, scroll); else window.scrollTo(0, 0);
    viewKey = key;
  }

  window.addEventListener('hashchange', () => render());

  store.onChange((key) => {
    if (key === 'overrides') ctx.catalog.rebuild();
    shell.refresh(key);
    if (view && view.deps && view.deps.includes(key)) render({ keepScroll: true });
  });
  let signedIn = auth.isSignedIn();
  auth.onChange(() => {
    // Only a real sign-in or sign-out redraws; a silent token refresh must
    // not interrupt a video that is playing.
    const now = auth.isSignedIn();
    if (now === signedIn) return;
    signedIn = now;
    const route = parseHash(location.hash);
    if (route.name === 'settings' || route.name === 'watch') render({ keepScroll: true });
  });

  document.getElementById('skip-link').addEventListener('click', () => main.focus());

  render();
  if (loaded.error) toast('The catalogue could not be loaded. Try reloading the page.', { timeout: 8000 });
  if (callback.handled && callback.error) toast(`GitLab sign-in did not complete: ${callback.error}`, { timeout: 10000 });
  else if (callback.handled) toast('Signed in to GitLab');
}

boot().catch((error) => {
  console.error(error);
  const main = document.getElementById('main');
  if (main) main.replaceChildren(h('p', { class: 'boot' }, 'OETube could not start. Reload the page; if that does not help, the site may be mid-deployment.'));
});
