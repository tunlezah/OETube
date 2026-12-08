/* OETube media proxy (only used when OETUBE_MEDIA_DELIVERY=header-proxy).

   A <video> tag cannot send an Authorization header. This service worker
   answers the player's requests for "__media/gitlab?path=...&ref=..." by
   fetching the file from the GitLab API with the viewer's token in a
   header, passing byte ranges through so seeking works. The token is held
   in memory only, and only ever sent to the API base the page configured. */

let state = null; // { apiBase, project, token }

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));

function fromThisSite(source) {
  return Boolean(source && typeof source.url === 'string' && source.url.startsWith(self.registration.scope));
}

function validState(value) {
  return Boolean(value && typeof value.apiBase === 'string' && /^https?:\/\//.test(value.apiBase) && typeof value.project === 'string');
}

self.addEventListener('message', (event) => {
  if (!fromThisSite(event.source)) return;
  if (event.data && event.data.type === 'oetube-auth' && validState(event.data.state)) state = event.data.state;
});

async function askPage(clientId) {
  const client = clientId ? await self.clients.get(clientId) : null;
  if (!client || !fromThisSite(client)) return null;
  return new Promise((resolve) => {
    const channel = new MessageChannel();
    const timer = setTimeout(() => resolve(null), 3000);
    channel.port1.onmessage = (event) => {
      clearTimeout(timer);
      resolve(validState(event.data) ? event.data : null);
    };
    client.postMessage({ type: 'oetube-need-auth' }, [channel.port2]);
  });
}

async function proxy(event, url) {
  let current = state;
  if (!current || !current.token) {
    current = await askPage(event.clientId);
    if (current) state = current;
  }
  if (!current || !current.token) return new Response('Not signed in', { status: 401 });

  const path = url.searchParams.get('path') || '';
  const ref = url.searchParams.get('ref') || 'HEAD';
  const upstream = `${current.apiBase}/projects/${encodeURIComponent(current.project)}/repository/files/`
    + `${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}&lfs=true`;
  const headers = new Headers({ Authorization: `Bearer ${current.token}` });
  const range = event.request.headers.get('range');
  if (range) headers.set('Range', range);
  try {
    const response = await fetch(upstream, { headers, mode: 'cors', credentials: 'omit', cache: 'no-store' });
    if (response.status === 401) state = null;
    return response;
  } catch (error) {
    return new Response('GitLab could not be reached, or does not allow cross-origin reads from this site', { status: 502 });
  }
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.endsWith('/__media/gitlab')) return;
  if (!url.href.startsWith(self.registration.scope)) return;
  event.respondWith(proxy(event, url));
});
