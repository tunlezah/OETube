// "Edit details": a viewer's own title, categories, tags and models for a
// video. Saved in this browser only. The dialog can also write the result
// as a sidecar file, ready to commit next to the video so everyone gets it.

import { h, copyText, fold, setChildren, toast } from '../util.js';
import { icon } from '../icons.js';
import * as store from '../store.js';
import { serialize, splitList } from '../frontmatter.js';

const sameList = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
const strings = (value) => (Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []);

function dedupe(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = fold(item);
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** Free-text list field with one-click suggestions taken from the catalogue. */
function listField(id, label, hint, values, suggestions, normalise) {
  const input = h('input', { type: 'text', id, class: 'input', value: values.join(', '), autocomplete: 'off', spellcheck: 'false' });
  const read = () => dedupe(splitList(input.value).map(normalise).filter(Boolean));
  const row = h('div', { class: 'suggest-row' });
  const paint = () => {
    const have = new Set(read().map(fold));
    const offered = suggestions.filter((value) => !have.has(fold(value))).slice(0, 8);
    setChildren(row, offered.map((value) => h('button', {
      type: 'button',
      class: 'chip chip-small',
      title: `Add ${value}`,
      onclick: () => { input.value = [...read(), value].join(', '); paint(); },
    }, `+ ${value}`)));
  };
  input.addEventListener('input', paint);
  paint();
  return {
    el: h('div', { class: 'field' }, h('label', { for: id }, label), input, h('p', { class: 'field-hint' }, hint), row),
    read,
  };
}

export function openEditDialog(ctx, video, onDone) {
  const shared = video.shared || {};
  const sharedTitle = String(shared.title || video.id);
  const sharedTags = strings(shared.tags);
  const sharedModels = strings(shared.models);
  const sharedCats = strings(shared.categories).filter((id) => id !== 'uncategorised');

  const title = h('input', { type: 'text', id: 'edit-title', class: 'input', value: video.title, maxlength: '200' });
  const selected = new Set(video.categories.filter((id) => id !== 'uncategorised'));
  const categoryBoxes = ctx.catalog.categories.filter((cat) => cat.id !== 'uncategorised').map((cat) => {
    const box = h('input', { type: 'checkbox', value: cat.id });
    box.checked = selected.has(cat.id);
    return h('label', { class: 'check', title: cat.description || cat.name }, box, h('span', null, cat.name));
  });
  const readCategories = () => categoryBoxes.map((label) => label.firstElementChild).filter((box) => box.checked).map((box) => box.value);

  const tags = listField('edit-tags', 'Tags', 'Separate with commas.', video.tags,
    ctx.catalog.facet('tags').map(([value]) => value), (value) => value.replace(/^#/, '').trim().toLowerCase());
  const models = listField('edit-models', 'Models', 'The model or models this was done with. Separate with commas.', video.models,
    ctx.catalog.facet('models').map(([value]) => value), (value) => value.trim());

  const sidecar = h('textarea', { class: 'input code', rows: '9', readonly: true, 'aria-label': 'Sidecar file text' });
  const sidecarName = (video.media.path || video.media.filename || 'video').replace(/^.*\//, '').replace(/\.[^.]+$/, '') + '.md';
  const paintSidecar = () => {
    sidecar.value = serialize({
      title: title.value.trim() || sharedTitle,
      categories: readCategories().map((id) => ctx.catalog.categoryName(id)),
      tags: tags.read(),
      models: models.read(),
      date: shared.date || '',
    }, shared.description || '');
  };

  const dialog = h('dialog', { class: 'modal', 'aria-labelledby': 'edit-heading' });
  const close = () => { dialog.close(); dialog.remove(); };

  function save() {
    const next = {};
    const newTitle = title.value.trim();
    if (newTitle && newTitle !== sharedTitle) next.title = newTitle;
    const cats = readCategories();
    if (cats.length && !sameList(cats, sharedCats)) next.categories = cats;
    const newTags = tags.read();
    if (!sameList(newTags, sharedTags)) next.tags = newTags;
    const newModels = models.read();
    if (!sameList(newModels, sharedModels)) next.models = newModels;
    const changed = Object.keys(next).length > 0;
    store.setOverride(video.id, changed ? next : null);
    toast(changed ? 'Saved in this browser' : 'Nothing differs from the shared details');
    close();
    if (onDone) onDone();
  }

  dialog.append(
    h('div', { class: 'modal-head' },
      h('h2', { id: 'edit-heading' }, 'Edit details'),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: close }, icon('close', 22))),
    h('div', { class: 'modal-body' },
      h('p', { class: 'note' }, icon('info', 18), ' Changes are saved in this browser only. Nobody else sees them.'),
      h('div', { class: 'field' }, h('label', { for: 'edit-title' }, 'Title'), title),
      h('fieldset', { class: 'field' }, h('legend', null, 'Categories'), h('div', { class: 'check-grid' }, categoryBoxes)),
      tags.el,
      models.el,
      h('details', { class: 'disclosure', ontoggle: paintSidecar },
        h('summary', null, 'Share these details with everyone'),
        h('p', { class: 'field-hint' },
          video.source === 'confluence'
            ? 'For a Confluence video, put these values in the page’s video table, or save this text in the OETube project under content/metadata/.'
            : `Save this text as ${sidecarName} next to the video in the videos project. The next catalogue build picks it up.`),
        sidecar,
        h('button', {
          type: 'button', class: 'btn',
          onclick: () => { paintSidecar(); copyText(sidecar.value).then((ok) => toast(ok ? 'Sidecar text copied' : 'Could not copy')); },
        }, icon('link', 18), h('span', null, 'Copy text')))),
    h('div', { class: 'modal-foot' },
      video.edited ? h('button', {
        type: 'button', class: 'btn',
        onclick: () => { store.setOverride(video.id, null); toast('Your changes were removed'); close(); if (onDone) onDone(); },
      }, 'Reset to shared') : null,
      h('span', { class: 'pc-space' }),
      h('button', { type: 'button', class: 'btn', onclick: close }, 'Cancel'),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: save }, 'Save')));

  dialog.addEventListener('cancel', (event) => { event.preventDefault(); close(); });
  dialog.addEventListener('input', () => { if (dialog.querySelector('details.disclosure').open) paintSidecar(); });
  document.body.append(dialog);
  if (dialog.showModal) dialog.showModal(); else dialog.setAttribute('open', '');
  title.focus();
}
