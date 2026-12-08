// Hash routing: the site is static files under a GitLab Pages sub-path, so
// every address is index.html plus a "#/..." fragment.

export function parseHash(hash) {
  const raw = String(hash || '').replace(/^#/, '');
  const text = raw.startsWith('/') ? raw : '/';
  const cut = text.indexOf('?');
  const path = cut < 0 ? text : text.slice(0, cut);
  const query = new URLSearchParams(cut < 0 ? '' : text.slice(cut + 1));
  const segments = path.split('/').filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch (error) { return part; }
  });
  return { name: segments[0] || 'home', segments, query, path };
}

export function href(name, ...rest) {
  let params = null;
  if (rest.length && typeof rest[rest.length - 1] === 'object' && rest[rest.length - 1] !== null) params = rest.pop();
  const parts = name === 'home' ? [] : [name, ...rest.map((part) => encodeURIComponent(part))];
  let out = '#/' + parts.join('/');
  if (params) {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value != null && value !== '') query.set(key, String(value));
    }
    const text = query.toString();
    if (text) out += '?' + text;
  }
  return out;
}

export const watchHref = (id, params) => href('watch', id, params || {});

export function navigate(target, { replace = false } = {}) {
  if (replace) {
    history.replaceState(null, '', target);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = target;
  }
}
