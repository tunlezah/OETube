/* Runs before first paint so the page never flashes the wrong theme.
   Kept as a tiny classic script because the site's content security
   policy forbids inline scripts. The storage key matches js/store.js. */
(function () {
  var root = document.documentElement;
  var theme = root.getAttribute('data-default-theme') || 'system';
  try {
    var key = 'oetube:' + location.pathname.replace(/[^/]*$/, '') + ':prefs';
    var prefs = JSON.parse(localStorage.getItem(key) || '{}');
    if (prefs && typeof prefs.theme === 'string') theme = prefs.theme;
  } catch (error) { /* storage unavailable: use the default */ }
  if (['light', 'dark', 'geocities', 'crayon', 'sketch'].indexOf(theme) < 0) {
    theme = window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  root.setAttribute('data-theme', theme);
})();
