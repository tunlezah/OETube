// A small, safe Markdown renderer for video descriptions.
//
// It builds DOM nodes directly and never sets innerHTML, so whatever is in
// a description is shown as text. Images are not loaded (that would make
// the page fetch from wherever the description points); they become links.

import { h } from './util.js';

const SAFE_LINK = /^(https?:\/\/|mailto:|#\/)/i;
const TIMESTAMP = /^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/;

// Order matters: code first so nothing inside it is interpreted.
const INLINE = new RegExp([
  '(`[^`\\n]+`)',                                   // 1 code
  '(!?\\[[^\\]\\n]+\\]\\([^)\\s]+\\))',             // 2 link or image
  '(\\*\\*[^*\\n]+\\*\\*)',                         // 3 bold
  '(\\*[^*\\s][^*\\n]*\\*)',                        // 4 italic
  '(https?:\\/\\/[^\\s<>()]*[^\\s<>().,;:!?\'"])',  // 5 bare URL
  '(\\b(?:\\d{1,2}:)?\\d{1,2}:\\d{2}\\b)',          // 6 timestamp
].join('|'), 'g');

function link(url, children) {
  if (!SAFE_LINK.test(url)) return h('span', null, children);
  if (url.startsWith('#/')) return h('a', { href: url }, children);
  return h('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, children);
}

function inline(text, options, depth = 0) {
  const out = [];
  let last = 0;
  // matchAll works on its own copy of the pattern, so the nested calls
  // below (bold inside a link, say) cannot disturb this loop's position.
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) out.push(text.slice(last, match.index));
    const token = match[0];
    if (match[1]) {
      out.push(h('code', null, token.slice(1, -1)));
    } else if (match[2]) {
      const parts = /^!?\[([^\]]+)\]\(([^)\s]+)\)$/.exec(token);
      out.push(link(parts[2], depth < 3 ? inline(parts[1], options, depth + 1) : parts[1]));
    } else if (match[3]) {
      out.push(h('strong', null, depth < 3 ? inline(token.slice(2, -2), options, depth + 1) : token.slice(2, -2)));
    } else if (match[4]) {
      out.push(h('em', null, depth < 3 ? inline(token.slice(1, -1), options, depth + 1) : token.slice(1, -1)));
    } else if (match[5]) {
      out.push(link(token, token));
    } else if (match[6]) {
      const parts = TIMESTAMP.exec(token);
      const seconds = (Number(parts[1] || 0) * 3600) + (Number(parts[2]) * 60) + Number(parts[3]);
      if (options.onTimestamp && Number(parts[3]) < 60) {
        out.push(h('button', {
          type: 'button',
          class: 'timestamp',
          'data-seconds': String(seconds),
          title: `Jump to ${token}`,
          onclick: () => options.onTimestamp(seconds),
        }, token));
      } else {
        out.push(token);
      }
    }
    last = match.index + token.length;
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const blockStart = (line) => /^(#{1,6}\s|```|>\s?|\s*([-*+]|\d+[.)])\s+)/.test(line) || /^\s*([-*_])(\s*\1){2,}\s*$/.test(line);

/** Render Markdown text to a DocumentFragment. options.onTimestamp(seconds) makes 1:23 clickable. */
export function renderMarkdown(text, options = {}) {
  const fragment = document.createDocumentFragment();
  const lines = String(text || '').replace(/\r\n?/g, '\n').split('\n');
  let index = 0;

  while (index < lines.length) {
    const line = lines[index];
    if (!line.trim()) { index += 1; continue; }

    if (line.startsWith('```')) {
      const code = [];
      index += 1;
      while (index < lines.length && !lines[index].startsWith('```')) { code.push(lines[index]); index += 1; }
      index += 1;
      fragment.append(h('pre', null, h('code', null, code.join('\n'))));
      continue;
    }

    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      // Page headings own h1 and h2; description headings start at h3.
      const level = Math.min(6, heading[1].length + 2);
      fragment.append(h(`h${level}`, null, inline(heading[2], options)));
      index += 1;
      continue;
    }

    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      fragment.append(h('hr'));
      index += 1;
      continue;
    }

    if (/^>\s?/.test(line)) {
      const quote = [];
      while (index < lines.length && /^>\s?/.test(lines[index])) { quote.push(lines[index].replace(/^>\s?/, '')); index += 1; }
      fragment.append(h('blockquote', null, inline(quote.join(' '), options)));
      continue;
    }

    const first = LIST_ITEM.exec(line);
    if (first) {
      const ordered = /\d/.test(first[2]);
      const list = h(ordered ? 'ol' : 'ul');
      while (index < lines.length) {
        const item = LIST_ITEM.exec(lines[index]);
        if (!item) break;
        let content = item[3];
        index += 1;
        // Indented lines continue the item.
        while (index < lines.length && /^\s{2,}\S/.test(lines[index]) && !LIST_ITEM.test(lines[index])) {
          content += ' ' + lines[index].trim();
          index += 1;
        }
        list.append(h('li', null, inline(content, options)));
      }
      fragment.append(list);
      continue;
    }

    // Wrapped lines flow together as in ordinary Markdown; a line that ends
    // with two spaces or a backslash forces a break.
    const hardBreak = (raw) => /( {2,}|\\)$/.test(raw);
    const clean = (raw) => raw.replace(/\\$/, '').trim();
    const para = h('p');
    let buffer = clean(line);
    let breakNext = hardBreak(line);
    index += 1;
    while (index < lines.length && lines[index].trim() && !blockStart(lines[index])) {
      const raw = lines[index];
      if (breakNext) {
        para.append(...inline(buffer, options), h('br'));
        buffer = clean(raw);
      } else {
        buffer += ' ' + clean(raw);
      }
      breakNext = hardBreak(raw);
      index += 1;
    }
    para.append(...inline(buffer, options));
    fragment.append(para);
  }
  return fragment;
}
