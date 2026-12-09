// The Markdown renderer, snippets and transcript tidying, run against a tiny
// stand-in for the DOM (only what h() and renderMarkdown use), so they can be
// tested without a browser. Run with `node --test tests/js/*.test.js`.

import test from 'node:test';
import assert from 'node:assert/strict';

class FakeNode {
  constructor() { this.childNodes = []; }

  append(...items) {
    for (const item of items) this.childNodes.push(item instanceof FakeNode ? item : new FakeText(String(item)));
  }
}
class FakeText extends FakeNode {
  constructor(text) { super(); this.data = text; }
}
class FakeElement extends FakeNode {
  constructor(tag) { super(); this.tagName = tag; this.attributes = {}; this.dataset = {}; this.className = ''; }

  setAttribute(name, value) { this.attributes[name] = String(value); }

  addEventListener() {}
}
class FakeFragment extends FakeNode {}
globalThis.Node = FakeNode;
globalThis.document = {
  createElement: (tag) => new FakeElement(tag),
  createTextNode: (text) => new FakeText(text),
  createDocumentFragment: () => new FakeFragment(),
};

const { renderMarkdown } = await import('../../site/js/markdown.js');
const { plainSnippet } = await import('../../site/js/util.js');
const { prepareTranscript } = await import('../../site/js/transcript.js');

function html(node) {
  if (node instanceof FakeText) return node.data;
  const inner = node.childNodes.map(html).join('');
  if (node instanceof FakeFragment) return inner;
  const attrs = Object.keys(node.attributes).sort().map((name) => ` ${name}="${node.attributes[name]}"`).join('');
  return `<${node.tagName}${attrs}>${inner}</${node.tagName}>`;
}
const render = (text) => html(renderMarkdown(text, { onTimestamp: () => {} }));

test('markdown: the usual formatting', () => {
  assert.equal(render('**bold** and *it* and `code`'), '<p><strong>bold</strong> and <em>it</em> and <code>code</code></p>');
  assert.equal(render('## Title ##'), '<h4>Title</h4>');
  assert.equal(render('# C#'), '<h3>C#</h3>');
  assert.equal(render('# C# #'), '<h3>C#</h3>');
  assert.equal(render('### ###'), '<h5></h5>');
  assert.equal(render('line one  \nline two\\\nthree'), '<p>line one<br></br>line two<br></br>three</p>');
  assert.equal(render('- a\n- b'), '<ul><li>a</li><li>b</li></ul>');
  assert.equal(render('[site](https://a.example/x)'), '<p><a href="https://a.example/x" rel="noopener noreferrer" target="_blank">site</a></p>');
  assert.equal(render('[wiki](https://en.example/wiki/A_(b))'), '<p><a href="https://en.example/wiki/A_(b)" rel="noopener noreferrer" target="_blank">wiki</a></p>');
  assert.equal(render('[here](#/watch/x)'), '<p><a href="#/watch/x">here</a></p>');
  // GitLab filter addresses hold square brackets.
  assert.equal(render('[open bugs](https://gitlab.example/g/p/-/issues?label_name[]=bug&sort[]=asc)'),
    '<p><a href="https://gitlab.example/g/p/-/issues?label_name[]=bug&sort[]=asc" rel="noopener noreferrer" target="_blank">open bugs</a></p>');
  assert.match(render('1:23 intro'), /data-seconds="83"/);
});

test('markdown: only http(s), mailto and in-site links become links', () => {
  for (const text of ['[x](javascript:alert(1))', '[x](data:text/html,hi)', '[x](vbscript:msgbox)', 'javascript:alert(1)']) {
    assert.doesNotMatch(render(text), /<a /, text);
  }
});

// Each of these took time that grew with the square (or worse) of its length
// before the patterns were made linear; at this size that was minutes.
const HOSTILE = {
  'open brackets': '['.repeat(1000000),
  'unclosed links': '[a]('.repeat(250000),
  'parentheses in a link': '[a](b' + '(c'.repeat(500000),
  'addresses': 'http://'.repeat(150000),
  'heading with spaces': '# a' + ' '.repeat(1000000) + 'x',
  'line of spaces': 'a' + ' '.repeat(1000000) + 'x\nb',
  'emphasis': '*a'.repeat(500000),
  'code marks': '`a'.repeat(500000),
  'links inside link addresses': '[a](' + '[a](b)'.repeat(300000),
  'empty link addresses': '[a](' + '[a]()'.repeat(300000),
  // In JavaScript "." stops at these line separators but "\s" does not.
  'list item and a line separator': '-' + ' '.repeat(1000000) + 'x\u2028y',
  'numbered item and a paragraph separator': '1.' + ' '.repeat(1000000) + 'x\u2029y',
  'heading and a carriage return': '##' + ' '.repeat(1000000) + 'x\ry',
};

test('markdown: hostile text renders in linear time', () => {
  for (const [name, text] of Object.entries(HOSTILE)) {
    const start = Date.now();
    renderMarkdown(text, { onTimestamp: () => {} });
    assert.ok(Date.now() - start < 4000, `${name}: ${Date.now() - start} ms`);
  }
});

test('snippets and transcripts: hostile text is handled in linear time', () => {
  for (const [name, text] of Object.entries(HOSTILE)) {
    const start = Date.now();
    plainSnippet(text);
    prepareTranscript(text);
    assert.ok(Date.now() - start < 4000, `${name}: ${Date.now() - start} ms`);
  }
  const start = Date.now();
  prepareTranscript(' '.repeat(2000000) + 'x');
  assert.ok(Date.now() - start < 4000, `line of spaces: ${Date.now() - start} ms`);
  assert.equal(plainSnippet('See [the guide](https://a.example/(x)) for **more**.'), 'See the guide for more.');
  assert.equal(plainSnippet('See [bugs](https://gitlab.example/issues?label_name[]=bug).'), 'See bugs.');
});

test('transcripts: a full-size hostile transcript is tidied and rendered in linear time', () => {
  for (const [name, text] of Object.entries({
    'cue lines and a line separator': ('- ' + ' '.repeat(2000) + 'x\u2028y\n').repeat(500),
    'one long list line': '-' + ' '.repeat(2000000) + 'x\u2028y',
    'spoken words': '00:01 hello there [a](b\n'.repeat(80000),
  })) {
    const start = Date.now();
    renderMarkdown(prepareTranscript(text), { onTimestamp: () => {} });
    assert.ok(Date.now() - start < 4000, `${name}: ${Date.now() - start} ms`);
  }
});
