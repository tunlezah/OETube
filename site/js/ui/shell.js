// The frame around every page: header with search, the left navigation,
// and theme handling. The top and bottom banners are plain HTML in
// index.html (stamped at build time) so they show even before this runs.

import { h, debounce, fmtDateTime, isTypingTarget, setChildren, toast } from '../util.js';
import { icon, logoMark } from '../icons.js';
import * as store from '../store.js';
import { href, navigate, parseHash, watchHref } from '../router.js';

const THEME_CYCLE = ['light', 'dark', 'geocities', 'crayon', 'sketch'];
const THEME_LABELS = { light: 'Light', dark: 'Dark', geocities: 'Geocities', crayon: 'Crayon', sketch: 'Hand-drawn', system: 'System' };
const THEME_ICONS = { light: 'sun', dark: 'moon', geocities: 'sparkle', crayon: 'crayon', sketch: 'scribble' };
const WIDE = '(min-width: 1101px)';

export function resolvedTheme(ctx) {
  const chosen = store.prefs().theme || ctx.config.defaultTheme || 'system';
  if (THEME_CYCLE.includes(chosen)) return chosen;
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

export function createShell(ctx) {
  const root = document.documentElement;
  const header = document.getElementById('header');
  const nav = document.getElementById('nav');
  const scrim = document.getElementById('scrim');
  let route = parseHash(location.hash);

  // ---- theme -------------------------------------------------------------

  const themeButton = h('button', { type: 'button', class: 'icon-btn', onclick: cycleTheme });

  function applyTheme() {
    const theme = resolvedTheme(ctx);
    root.setAttribute('data-theme', theme);
    themeButton.replaceChildren(icon(THEME_ICONS[theme], 22));
    const label = `Theme: ${THEME_LABELS[theme]}. Click to change`;
    themeButton.title = label;
    themeButton.setAttribute('aria-label', label);
  }

  function cycleTheme() {
    const next = THEME_CYCLE[(THEME_CYCLE.indexOf(resolvedTheme(ctx)) + 1) % THEME_CYCLE.length];
    store.setPref('theme', next);
    toast(`Theme: ${THEME_LABELS[next]}`);
  }

  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme);

  // ---- navigation drawer -------------------------------------------------

  function applyNavState() {
    root.classList.toggle('nav-collapsed', Boolean(store.prefs().navCollapsed));
  }

  function closeDrawer() {
    root.classList.remove('nav-open');
  }

  function toggleNav() {
    const drawerMode = !window.matchMedia(WIDE).matches || root.dataset.route === 'watch';
    if (drawerMode) root.classList.toggle('nav-open');
    else store.setPref('navCollapsed', !store.prefs().navCollapsed);
  }

  scrim.addEventListener('click', closeDrawer);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeDrawer();
    if (event.key === '/' && !isTypingTarget(event.target) && !event.ctrlKey && !event.metaKey && !event.altKey) {
      event.preventDefault();
      searchInput.focus();
      searchInput.select();
    }
  });

  // ---- search ------------------------------------------------------------

  const searchInput = h('input', {
    type: 'search',
    class: 'search-input',
    placeholder: 'Search',
    'aria-label': 'Search videos',
    autocomplete: 'off',
    spellcheck: 'false',
    enterkeyhint: 'search',
  });

  function runSearch() {
    const current = parseHash(location.hash);
    const onSearch = current.name === 'search';
    const params = onSearch ? Object.fromEntries(current.query) : {};
    params.q = searchInput.value.trim();
    navigate(href('search', params), { replace: onSearch });
  }
  const liveSearch = debounce(runSearch, 200);

  searchInput.addEventListener('input', liveSearch);
  const searchForm = h('form', {
    class: 'search',
    role: 'search',
    onsubmit: (event) => { event.preventDefault(); liveSearch.cancel(); runSearch(); searchInput.blur(); },
  }, searchInput, h('button', { type: 'submit', class: 'search-btn', 'aria-label': 'Search', title: 'Search' }, icon('search', 22)));

  // ---- header ------------------------------------------------------------

  const account = h('div', { class: 'account' });

  function renderAccount() {
    if (!ctx.auth.configured) { account.replaceChildren(); return; }
    if (ctx.auth.isSignedIn()) {
      account.replaceChildren(h('a', {
        class: 'icon-btn account-on', href: href('settings'), title: 'Signed in to GitLab', 'aria-label': 'Signed in to GitLab. Open settings',
      }, icon('user', 22)));
    } else {
      account.replaceChildren(h('button', {
        type: 'button',
        class: 'btn btn-outline',
        onclick: () => ctx.auth.login(location.hash).catch((error) => toast(error.message)),
      }, icon('user', 20), h('span', null, 'Sign in')));
    }
  }

  setChildren(header,
    h('div', { class: 'header-start' },
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Menu', title: 'Menu', onclick: toggleNav }, icon('menu')),
      h('a', { class: 'logo', href: href('home'), 'aria-label': 'OETube home' }, logoMark(), h('span', { class: 'logo-word' }, 'OETube'))),
    h('div', { class: 'header-center' }, searchForm),
    h('div', { class: 'header-end' },
      themeButton,
      h('a', { class: 'icon-btn', href: href('settings'), title: 'Settings', 'aria-label': 'Settings' }, icon('settings', 22)),
      account));

  // ---- left navigation ---------------------------------------------------

  function navItem(label, iconName, target, active, count) {
    return h('a', {
      class: 'nav-item',
      href: target,
      title: label,
      'aria-current': active ? 'page' : null,
    }, icon(iconName, 22), h('span', { class: 'nav-label' }, label),
    count ? h('span', { class: 'nav-count' }, String(count)) : null);
  }

  function geocitiesExtras() {
    const visits = String(ctx.visits || 1).padStart(6, '0');
    const videos = ctx.catalog.videos;
    const randomVideo = () => {
      if (videos.length) navigate(watchHref(videos[Math.floor(Math.random() * videos.length)].id));
    };
    return h('div', { class: 'geo-only geo-nav' },
      h('div', { class: 'geo-hr' }),
      h('div', { class: 'geo-counter-label' }, 'You are visitor number'),
      h('div', { class: 'geo-counter', 'aria-label': `Visit number ${Number(visits)}` }, [...visits].map((digit) => h('span', null, digit))),
      h('div', { class: 'geo-construction' }, 'UNDER CONSTRUCTION'),
      h('div', { class: 'geo-webring' },
        h('span', null, '« OETube WebRing »'),
        h('button', { type: 'button', class: 'geo-ring-btn', onclick: randomVideo }, 'Random video!')),
      h('div', { class: 'geo-best' }, 'Best viewed at 800×600'));
  }

  function renderNav() {
    const name = route.name;
    const category = name === 'category' ? route.segments[1] : '';
    const count = (list) => list.list().filter((item) => ctx.catalog.get(item.id)).length;
    const cats = ctx.catalog.usedCategories();
    setChildren(nav,
      h('div', { class: 'nav-section' },
        navItem('Home', 'home', href('home'), name === 'home'),
        navItem('Newest', 'newest', href('newest'), name === 'newest')),
      h('div', { class: 'nav-section' },
        h('div', { class: 'nav-heading' }, 'You'),
        navItem('Favourites', 'heart', href('favourites'), name === 'favourites', count(store.favourites)),
        navItem('Watch later', 'clock', href('watch-later'), name === 'watch-later', count(store.watchLater)),
        navItem('History', 'history', href('history'), name === 'history')),
      cats.length ? h('div', { class: 'nav-section nav-categories' },
        h('div', { class: 'nav-heading' }, 'Categories'),
        cats.map((cat) => navItem(cat.name, 'tag', href('category', cat.id), category === cat.id, ctx.catalog.counts.get(cat.id)))) : null,
      h('div', { class: 'nav-section' },
        navItem('Settings', 'settings', href('settings'), name === 'settings')),
      h('div', { class: 'nav-foot' },
        ctx.catalog.generatedAt ? `Catalogue updated ${fmtDateTime(ctx.catalog.generatedAt)}` : 'Catalogue not built yet'),
      geocitiesExtras(),
      // A drawing at the foot of the list; only the hand-drawn themes show it.
      h('div', { class: 'nav-doodle', 'aria-hidden': 'true' }));
  }

  // ---- wiring ------------------------------------------------------------

  applyTheme();
  applyNavState();
  renderAccount();
  renderNav();
  ctx.auth.onChange(renderAccount);

  return {
    setRoute(next) {
      route = next;
      root.dataset.route = next.name;
      closeDrawer();
      if (next.name === 'search') {
        const q = next.query.get('q') || '';
        if (document.activeElement !== searchInput) searchInput.value = q;
      } else if (document.activeElement !== searchInput) {
        searchInput.value = '';
      }
      renderNav();
    },
    refresh(key) {
      if (key === 'prefs') { applyTheme(); applyNavState(); }
      renderNav();
    },
  };
}
