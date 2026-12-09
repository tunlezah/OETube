// Turns a catalogue entry into something a <video> element can play.
//
// GitLab videos need the viewer's token. A <video> tag cannot send request
// headers, so there are three ways to deliver it, chosen per deployment
// (OETUBE_MEDIA_DELIVERY):
//
//   query-token   the token goes in the URL. Works everywhere, streams and
//                 seeks natively. The token shows in GitLab's access logs.
//   header-proxy  a service worker adds the token as a header. Nothing in
//                 URLs, but needs HTTPS and GitLab to allow cross-origin
//                 reads from this site.
//   download      the whole file is fetched with a header, then played.
//                 Same requirements as header-proxy but no service worker;
//                 slow for large files.

const encodePath = (path) => String(path).split('/').map(encodeURIComponent).join('/');

export function gitlabRawUrl(gitlab, media) {
  return `${gitlab.url}/api/v4/projects/${encodeURIComponent(gitlab.project)}/repository/files/`
    + `${encodeURIComponent(media.path)}/raw?ref=${encodeURIComponent(media.ref || 'HEAD')}&lfs=true`;
}

/** The page for one file of the videos project in GitLab's own interface. */
export function gitlabBlobUrl(gitlab, path, ref) {
  return `${gitlab.url}/${encodePath(gitlab.project)}/-/blob/${encodePath(ref || 'HEAD')}/${encodePath(path)}`;
}

/** Where the viewer can see the original file in GitLab or Confluence. */
export function sourceUrl(config, video) {
  const media = video.media;
  if (media.type === 'gitlab' && config.gitlab.url && config.gitlab.project) {
    return gitlabBlobUrl(config.gitlab, media.path, media.ref);
  }
  if (media.type === 'confluence' && config.confluence.url) {
    return `${config.confluence.url}/pages/viewpage.action?pageId=${encodeURIComponent(media.pageId)}`;
  }
  return '';
}

export function sourceLabel(video) {
  if (video.source === 'confluence') return 'Confluence';
  if (video.source === 'gitlab') return 'GitLab';
  return 'OETube';
}

let proxyReady = null;

/** Register the service worker once and keep it supplied with the token. */
function ensureProxy(config, auth) {
  if (!proxyReady) {
    proxyReady = (async () => {
      if (!('serviceWorker' in navigator)) throw new Error('This browser or address (it must be HTTPS) does not support the header proxy.');
      const state = async () => ({
        apiBase: `${config.gitlab.url}/api/v4`,
        project: config.gitlab.project,
        token: await auth.getToken(),
      });
      navigator.serviceWorker.addEventListener('message', async (event) => {
        if (event.data && event.data.type === 'oetube-need-auth' && event.ports[0]) {
          event.ports[0].postMessage(await state());
        }
      });
      await navigator.serviceWorker.register('sw.js', { scope: './' });
      const registration = await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) {
        await new Promise((resolve) => {
          navigator.serviceWorker.addEventListener('controllerchange', resolve, { once: true });
          setTimeout(resolve, 3000);
        });
      }
      const push = async () => {
        const worker = navigator.serviceWorker.controller || registration.active;
        if (worker) worker.postMessage({ type: 'oetube-auth', state: await state() });
      };
      auth.onChange(push);
      await push();
      if (!navigator.serviceWorker.controller) throw new Error('The header proxy did not start. Reload the page and try again.');
    })();
    proxyReady.catch(() => { proxyReady = null; });
  }
  return proxyReady;
}

async function downloadToBlob(url, token, mime, onProgress, signal) {
  const response = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
    credentials: 'omit',
    cache: 'no-store',
    signal,
  });
  if (!response.ok) {
    const error = new Error(`GitLab answered HTTP ${response.status}`);
    error.status = response.status;
    throw error;
  }
  const total = Number(response.headers.get('Content-Length')) || 0;
  if (!response.body) return new Blob([await response.arrayBuffer()], { type: mime });
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    if (onProgress) onProgress(received, total);
  }
  return new Blob(chunks, { type: mime });
}

/**
 * Resolve a playable source.
 * Returns { src, release? } or { needsAuth: true } or { error: message }.
 */
export async function resolveMedia(video, { config, auth, onProgress, signal }) {
  const media = video.media || {};
  if (media.type === 'file') return { src: media.url };

  if (media.type === 'confluence') {
    if (!config.confluence.url) return { error: 'This site has no Confluence address configured (OETUBE_CONFLUENCE_URL).' };
    return { src: config.confluence.url + media.download };
  }

  if (media.type === 'gitlab') {
    const gitlab = config.gitlab;
    if (!gitlab.url || !gitlab.project) return { error: 'This site has no videos project configured (OETUBE_VIDEOS_PROJECT).' };
    if (!auth.configured) return { error: 'GitLab sign-in is not configured for this site (OETUBE_OAUTH_APP_ID).' };
    const token = await auth.getToken();
    if (!token) return { needsAuth: true };
    const url = gitlabRawUrl(gitlab, media);

    if (gitlab.delivery === 'header-proxy') {
      try {
        await ensureProxy(config, auth);
      } catch (error) {
        return { error: error.message };
      }
      const params = new URLSearchParams({ path: media.path, ref: media.ref || 'HEAD' });
      return { src: `__media/gitlab?${params}` };
    }

    if (gitlab.delivery === 'download') {
      try {
        const blob = await downloadToBlob(url, token, media.mime || 'video/mp4', onProgress, signal);
        const src = URL.createObjectURL(blob);
        return { src, release: () => URL.revokeObjectURL(src) };
      } catch (error) {
        if (error.name === 'AbortError') return { aborted: true };
        if (error.status === 401 || error.status === 403) return { needsAuth: true };
        return { error: `The video could not be downloaded from GitLab (${error.message}).` };
      }
    }

    return { src: `${url}&access_token=${encodeURIComponent(token)}` };
  }

  return { error: 'This video has no playable source.' };
}
