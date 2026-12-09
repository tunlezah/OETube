// Small helpers shared across the app. No module here touches the network.

/**
 * Build a DOM element. Text is always inserted as text nodes, never parsed
 * as HTML, so catalogue content cannot inject markup.
 */
export function h(tag, attrs, ...children) {
  const el = document.createElement(tag);
  if (attrs) {
    for (const [key, value] of Object.entries(attrs)) {
      if (value == null || value === false) continue;
      if (key === 'class') el.className = value;
      else if (key === 'dataset') Object.assign(el.dataset, value);
      else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
      else if (value === true) el.setAttribute(key, '');
      else el.setAttribute(key, String(value));
    }
  }
  append(el, children);
  return el;
}

export function append(el, children) {
  for (const child of children) {
    if (child == null || child === false) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

/** Replace an element's children; like h(), it skips null/false and flattens arrays. */
export function setChildren(el, ...children) {
  el.replaceChildren();
  return append(el, children);
}

/** Lower-case and strip accents, for matching text typed by people. */
export function fold(text) {
  return String(text == null ? '' : text).normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
}

export function plural(count, word, many) {
  return `${count} ${count === 1 ? word : (many || word + 's')}`;
}

export function fmtDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const total = Math.floor(seconds);
  const hrs = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, '0');
  return hrs ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`;
}

export function fmtBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) { value /= 1024; unit += 1; }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Catalogue dates are deliberately rough: YYYY, YYYY-MM or YYYY-MM-DD. */
export function parseRoughDate(value) {
  const match = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/.exec(value || '');
  if (!match) return null;
  const year = Number(match[1]);
  const month = match[2] ? Number(match[2]) : null;
  const day = match[3] ? Number(match[3]) : null;
  const precision = day ? 'day' : month ? 'month' : 'year';
  // Sort position: a month sorts as its last day, a year as its last day,
  // so "2026-06" lists with June's videos rather than before them all.
  const time = precision === 'day'
    ? new Date(year, month - 1, day, 12).getTime()
    : precision === 'month'
      ? new Date(year, month, 0, 12).getTime()
      : new Date(year, 11, 31, 12).getTime();
  return { year, month, day, precision, time };
}

export function fmtDate(value) {
  const date = parseRoughDate(value);
  if (!date) return '';
  if (date.precision === 'year') return String(date.year);
  if (date.precision === 'month') return `${MONTHS[date.month - 1]} ${date.year}`;
  return `${date.day} ${MONTHS[date.month - 1]} ${date.year}`;
}

/** "3 weeks ago" for exact dates; the month or year itself for rough ones. */
export function fmtAge(value, now = new Date()) {
  const date = parseRoughDate(value);
  if (!date) return '';
  if (date.precision !== 'day') return fmtDate(value);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12).getTime();
  const days = Math.round((today - date.time) / 86400000);
  if (days < 0) return fmtDate(value);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 7) return `${days} days ago`;
  if (days < 35) return plural(Math.floor(days / 7), 'week') + ' ago';
  if (days < 365) return plural(Math.max(1, Math.floor(days / 30.4)), 'month') + ' ago';
  return plural(Math.floor(days / 365), 'year') + ' ago';
}

export function fmtDateTime(iso) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n) => String(n).padStart(2, '0');
  return `${date.getDate()} ${MONTHS[date.getMonth()]} ${date.getFullYear()}, ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

/** Stable small number from a string, used to pick a placeholder colour. */
export function hashHue(text, buckets = 12) {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash % buckets;
}

export function debounce(fn, ms) {
  let timer = 0;
  const wrapped = (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
  wrapped.cancel = () => clearTimeout(timer);
  return wrapped;
}

export function toast(message, options = {}) {
  const host = document.getElementById('toasts');
  if (!host) return;
  const el = h('div', { class: 'toast', role: 'status' }, h('span', null, message));
  if (options.action) {
    el.append(h('button', {
      type: 'button',
      class: 'toast-action',
      onclick: () => { options.onAction && options.onAction(); el.remove(); },
    }, options.action));
  }
  host.append(el);
  while (host.children.length > 3) host.firstElementChild.remove();
  setTimeout(() => el.remove(), options.timeout || 4000);
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (error) { /* fall through to the legacy path */ }
  const area = h('textarea', { class: 'offscreen', readonly: true });
  area.value = text;
  document.body.append(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch (error) { ok = false; }
  area.remove();
  return ok;
}

export function downloadText(filename, text, type = 'text/markdown') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = h('a', { href: url, download: filename, class: 'offscreen' });
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function isTypingTarget(target) {
  if (!target || !target.tagName) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

// Only this much of a description is looked at for a snippet.
const SNIPPET_SOURCE_CHARS = 4000;

/** The opening paragraph of a Markdown description as plain text, for result lists. */
export function plainSnippet(markdown, max = 200) {
  const lines = [];
  let length = 0;
  for (const raw of String(markdown || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) { if (lines.length) break; continue; }
    if (/^(#{1,6}\s|```|>|[-*+]\s|\d+[.)]\s)/.test(line)) { if (lines.length) break; continue; }
    lines.push(line);
    length += line.length + 1;
    if (length >= SNIPPET_SOURCE_CHARS) break;
  }
  // Link text stops at "[" or "]" and the address at an unbalanced parenthesis, so this
  // stays linear however many brackets the text has (see INLINE in markdown.js).
  const text = lines.join(' ').slice(0, SNIPPET_SOURCE_CHARS)
    .replace(/!?\[([^[\]]+)\]\((?:[^()]|\([^()]*\))*\)/g, '$1')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? text.slice(0, max - 1).replace(/\s+\S*$/, '') + '…' : text;
}
