// The small front-matter dialect used by sidecar files and the profile
// export. This mirrors builder/oetube/frontmatter.py line for line; both are
// tested against tests/fixtures/frontmatter.

const KEY_RE = /^[A-Za-z][A-Za-z0-9 _-]*$/;
const ITEM_RE = /^\s*-\s+([\s\S]*)$/;

/**
 * "key: value" -> [key, value], or null if the line is not one. The key is
 * everything before the first colon, less trailing whitespace. Done without
 * a backtracking pattern, so a long line costs linear time.
 */
export function splitKey(line) {
  const colon = line.indexOf(':');
  if (colon < 0) return null;
  const key = line.slice(0, colon).trimEnd();
  if (!KEY_RE.test(key)) return null;
  return [key, line.slice(colon + 1)];
}

export function normaliseKey(key) {
  return key.trim().toLowerCase().replace(/[\s_]+/g, '-');
}

/** Trim, and drop one pair of matching surrounding quotes. */
export function unquote(value) {
  const text = String(value).trim();
  if (text.length >= 2 && text[0] === text[text.length - 1] && (text[0] === '"' || text[0] === "'")) {
    return text.slice(1, -1);
  }
  return text;
}

/** Accepts a dash list (array), "[a, b]" or "a, b". Commas inside quotes do not split. */
export function splitList(value) {
  if (Array.isArray(value)) return value.map(unquote).filter(Boolean);
  let text = String(value).trim();
  if (text.length >= 2 && text[0] === '[' && text[text.length - 1] === ']') text = text.slice(1, -1);
  const items = [];
  let current = '';
  let blank = true; // current holds nothing but whitespace (tracked, not re-trimmed per character)
  let quote = '';
  for (const ch of text) {
    if (quote) {
      current += ch;
      if (ch === quote) quote = '';
    } else if ((ch === '"' || ch === "'") && blank) {
      quote = ch;
      current += ch;
      blank = false;
    } else if (ch === ',') {
      items.push(current);
      current = '';
      blank = true;
    } else {
      current += ch;
      if (!/\s/.test(ch)) blank = false;
    }
  }
  items.push(current);
  return items.map(unquote).filter(Boolean);
}

/** Returns { meta, body, warnings }. Values in meta are raw strings or arrays. */
export function parse(input) {
  const warnings = [];
  let text = String(input);
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = text.split('\n');

  let start = 0;
  while (start < lines.length && lines[start].trim() === '') start += 1;
  if (start >= lines.length || lines[start].trim() !== '---') {
    return { meta: {}, body: text.trim(), warnings };
  }

  let end = -1;
  for (let index = start + 1; index < lines.length; index += 1) {
    const marker = lines[index].trim();
    if (marker === '---' || marker === '...') { end = index; break; }
  }
  if (end < 0) {
    warnings.push("front matter is not closed with a '---' line; ignored");
    return { meta: {}, body: text.trim(), warnings };
  }

  const meta = {};
  let listKey = '';
  for (let index = start + 1; index < end; index += 1) {
    const line = lines[index].trimEnd();
    const stripped = line.trim();
    if (!stripped || stripped.startsWith('#')) continue;
    const item = ITEM_RE.exec(line);
    if (item && listKey) {
      if (!Array.isArray(meta[listKey])) meta[listKey] = [];
      meta[listKey].push(unquote(item[1]));
      continue;
    }
    const match = splitKey(line);
    if (match && !/^\s/.test(line)) {
      const key = normaliseKey(match[0]);
      const value = match[1].trim();
      if (Object.prototype.hasOwnProperty.call(meta, key)) {
        warnings.push(`line ${index + 1}: '${key}' is set more than once; the last one wins`);
      }
      meta[key] = value;
      listKey = value === '' ? key : '';
      continue;
    }
    listKey = '';
    warnings.push(`line ${index + 1}: not understood, ignored: ${stripped.slice(0, 60)}`);
  }

  return { meta, body: lines.slice(end + 1).join('\n').trim(), warnings };
}

function listValue(items) {
  return items.map((item) => (/[,"']/.test(item) ? `"${item.replace(/"/g, "'")}"` : item)).join(', ');
}

function scalarValue(value) {
  // Each run of whitespace that holds a line break becomes one space. (Matched
  // run by run: /\s*\n\s*/ would rescan a long run of spaces from every
  // position in it, which is slow enough to freeze the page on a long title.)
  const text = String(value).replace(/\s+/g, (run) => (run.includes('\n') ? ' ' : run)).trim();
  // Quote anything a parser could misread: leading punctuation or quotes.
  return /^[\s"'\[#-]|:\s|^$/.test(text) ? `"${text.replace(/"/g, "'")}"` : text;
}

/** Write a front-matter document from { key: string | string[] } and a body. */
export function serialize(fields, body = '') {
  const lines = ['---'];
  for (const [key, value] of Object.entries(fields)) {
    if (value == null || value === '' || (Array.isArray(value) && !value.length)) continue;
    lines.push(`${key}: ${Array.isArray(value) ? listValue(value) : scalarValue(value)}`);
  }
  lines.push('---');
  const text = String(body || '').trim();
  return lines.join('\n') + '\n' + (text ? `\n${text}\n` : '');
}
