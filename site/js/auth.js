// Sign in with GitLab (OAuth authorization code flow with PKCE).
//
// A static site cannot keep a secret, so there is no client secret: the
// OAuth application is registered as non-confidential and each sign-in is
// protected by a one-time code verifier. The token only allows reading
// repositories (scope read_repository by default) and is kept in this tab's
// sessionStorage unless the deployment chose otherwise.

import { PREFIX } from './store.js';
import { challengeFor, randomToken } from './pkce.js';

const REFRESH_MARGIN_MS = 60 * 1000;
// Pages of this site, other than the main one, that may start a sign-in.
const RETURN_PAGES = ['probe.html'];

class AuthError extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}

export function createAuth(config) {
  const gitlab = config.gitlab;
  const configured = Boolean(gitlab.url && gitlab.oauthAppId);
  const KEY = PREFIX + 'auth';
  const PENDING = PREFIX + 'auth-pending';
  const redirectUri = location.origin + location.pathname.replace(/[^/]*$/, '');
  const listeners = new Set();
  let refreshing = null;

  const tokenStore = () => (gitlab.tokenStorage === 'local' ? window.localStorage : window.sessionStorage);

  function load() {
    try { return JSON.parse(tokenStore().getItem(KEY) || 'null'); } catch (error) { return null; }
  }

  function save(record) {
    try {
      if (record) tokenStore().setItem(KEY, JSON.stringify(record));
      else tokenStore().removeItem(KEY);
    } catch (error) { /* storage blocked: the viewer will be asked to sign in again */ }
    for (const fn of listeners) fn();
  }

  async function tokenRequest(fields) {
    let response;
    try {
      // A form-encoded POST is a "simple" cross-origin request, so it works
      // even where GitLab does not answer CORS preflights.
      response = await fetch(`${gitlab.url}/oauth/token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: new URLSearchParams(fields).toString(),
        credentials: 'omit',
        cache: 'no-store',
      });
    } catch (error) {
      throw new AuthError('network', 'GitLab could not be reached from this page, or it does not allow this site to request tokens (CORS).');
    }
    const json = await response.json().catch(() => ({}));
    if (!response.ok || !json.access_token) {
      throw new AuthError('rejected', json.error_description || json.error || `GitLab answered HTTP ${response.status}`);
    }
    return json;
  }

  function toRecord(json, verifier) {
    const created = json.created_at ? json.created_at * 1000 : Date.now();
    return {
      access: json.access_token,
      refresh: json.refresh_token || '',
      expiresAt: json.expires_in ? created + json.expires_in * 1000 : 0,
      verifier,
    };
  }

  /**
   * Leave for GitLab's consent page. The viewer comes back to returnHash, or
   * to another page of this site (returnPage) if it is one of RETURN_PAGES.
   */
  async function login(returnHash, returnPage = '') {
    if (!configured) throw new AuthError('config', 'GitLab sign-in is not configured for this site.');
    const verifier = randomToken(64);
    const state = randomToken(24);
    sessionStorage.setItem(PENDING, JSON.stringify({
      state, verifier, returnHash: returnHash || location.hash || '#/', returnPage,
    }));
    const params = new URLSearchParams({
      client_id: gitlab.oauthAppId,
      redirect_uri: redirectUri,
      response_type: 'code',
      state,
      scope: gitlab.scope,
      code_challenge: await challengeFor(verifier),
      code_challenge_method: 'S256',
    });
    location.assign(`${gitlab.url}/oauth/authorize?${params}`);
  }

  /** Finish a sign-in if this page load is GitLab sending the viewer back. */
  async function handleCallback() {
    const params = new URLSearchParams(location.search);
    if (!params.has('code') && !params.has('error')) return { handled: false };
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem(PENDING) || 'null'); } catch (error) { pending = null; }
    sessionStorage.removeItem(PENDING);
    const returnHash = pending && typeof pending.returnHash === 'string' && pending.returnHash.startsWith('#/') ? pending.returnHash : '#/';
    const returnPage = pending && RETURN_PAGES.includes(pending.returnPage) ? pending.returnPage : '';
    // Drop the one-time code from the address bar straight away.
    history.replaceState(null, '', location.pathname + returnHash);
    if (params.has('error')) {
      return { handled: true, returnPage, error: params.get('error_description') || params.get('error') };
    }
    if (!pending || !pending.state || pending.state !== params.get('state')) {
      return { handled: true, returnPage, error: 'The sign-in response did not match a request from this tab. Please try again.' };
    }
    try {
      const json = await tokenRequest({
        grant_type: 'authorization_code',
        client_id: gitlab.oauthAppId,
        code: params.get('code'),
        redirect_uri: redirectUri,
        code_verifier: pending.verifier,
      });
      save(toRecord(json, pending.verifier));
      return { handled: true, returnPage };
    } catch (error) {
      return { handled: true, returnPage, error: error.message };
    }
  }

  async function doRefresh(force) {
    const run = async () => {
      const record = load();
      if (!record) return null;
      // Another tab may have refreshed while this one waited for the lock.
      if (!force && (!record.expiresAt || record.expiresAt - Date.now() > REFRESH_MARGIN_MS)) return record.access;
      if (!record.refresh) { save(null); return null; }
      try {
        const json = await tokenRequest({
          grant_type: 'refresh_token',
          refresh_token: record.refresh,
          client_id: gitlab.oauthAppId,
          redirect_uri: redirectUri,
          code_verifier: record.verifier || '',
        });
        const next = toRecord(json, record.verifier);
        if (!next.refresh) next.refresh = record.refresh;
        save(next);
        return next.access;
      } catch (error) {
        if (error.kind === 'rejected') save(null);
        return null;
      }
    };
    return navigator.locks ? navigator.locks.request(PREFIX + 'auth-refresh', run) : run();
  }

  /** Ask GitLab for a fresh token. Returns it, or null if the viewer must sign in again. */
  function refresh(force = false) {
    if (!refreshing) refreshing = doRefresh(force).finally(() => { refreshing = null; });
    return refreshing;
  }

  /** A usable access token, or null when the viewer is not signed in. */
  async function getToken() {
    const record = load();
    if (!record || !record.access) return null;
    if (!record.expiresAt || record.expiresAt - Date.now() > REFRESH_MARGIN_MS) return record.access;
    return refresh();
  }

  async function signOut() {
    const record = load();
    save(null);
    if (!record || !record.access) return;
    try {
      await fetch(`${gitlab.url}/oauth/revoke`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: gitlab.oauthAppId, token: record.access }).toString(),
        credentials: 'omit',
        cache: 'no-store',
      });
    } catch (error) { /* best effort: the token also expires on its own */ }
  }

  return {
    configured,
    redirectUri,
    login,
    handleCallback,
    getToken,
    refresh,
    signOut,
    isSignedIn: () => Boolean((load() || {}).access),
    onChange: (fn) => { listeners.add(fn); return () => listeners.delete(fn); },
  };
}
