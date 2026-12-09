// Icons are drawn here from simple strokes so the site ships no icon font
// and loads nothing from anywhere else.

const NS = 'http://www.w3.org/2000/svg';

// name: [path data, filled?]
const ICONS = {
  menu: ['M3 6h18M3 12h18M3 18h18'],
  search: ['M10.5 4a6.5 6.5 0 1 0 0 13a6.5 6.5 0 0 0 0-13zM15.5 15.5L20 20'],
  home: ['M4 11l8-7l8 7M6 10v9h4v-5h4v5h4v-9'],
  newest: ['M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6'],
  heart: ['M12 20s-7-4.6-7-10.2A4 4 0 0 1 12 7.4A4 4 0 0 1 19 9.8C19 15.4 12 20 12 20z'],
  'heart-on': ['M12 20s-7-4.6-7-10.2A4 4 0 0 1 12 7.4A4 4 0 0 1 19 9.8C19 15.4 12 20 12 20z', true],
  clock: ['M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM12 8v4l3 2'],
  'clock-on': ['M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM8.5 12.5l2.5 2.5l4.5-5'],
  history: ['M4 12a8 8 0 1 0 2.6-5.9M4 5v4h4M12 8v4l3 2'],
  settings: ['M4 7h9M17 7h3M4 17h3M11 17h9M15 5v4M9 15v4'],
  sun: ['M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4'],
  moon: ['M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z'],
  crayon: ['M4 20l1.6-5.2L15.5 4.9a1.6 1.6 0 0 1 2.3 0l1.3 1.3a1.6 1.6 0 0 1 0 2.3L9.2 18.4L4 20zM13.4 7l3.6 3.6M5.6 14.8l3.6 3.6'],
  scribble: ['M3 15c1.8-6 4-9 5.2-7.2c1.3 2-2.4 8.4-.4 8.6c2.2.2 3.6-9.3 6-9c2 .2-1.6 7.6.4 7.8c1.8.2 3-4.8 6.8-5.2'],
  sparkle: ['M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 16l.7 2.3L22 19l-2.3.7L19 22l-.7-2.3L16 19l2.3-.7z'],
  play: ['M8 5.5v13l11-6.5z', true],
  pause: ['M7 5h3.5v14H7zM13.5 5H17v14h-3.5z', true],
  replay: ['M5 12a7 7 0 1 0 2.2-5.1M5 4v4h4'],
  volume: ['M4 10v4h3l5 4V6l-5 4H4zM15.5 9a4 4 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11'],
  muted: ['M4 10v4h3l5 4V6l-5 4H4zM16 9.5l5 5M21 9.5l-5 5'],
  fullscreen: ['M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'],
  'fullscreen-exit': ['M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5'],
  check: ['M5 12.5l4.5 4.5L19 7.5'],
  close: ['M6 6l12 12M18 6L6 18'],
  edit: ['M4 20h4L19 9l-4-4L4 16v4zM13.5 6.5l4 4'],
  link: ['M10 14a4 4 0 0 0 5.7 0l3-3A4 4 0 0 0 13 5.3l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3A4 4 0 0 0 11 18.7l1-1'],
  external: ['M14 5h5v5M19 5l-8 8M11 7H6v11h11v-5'],
  trash: ['M5 7h14M10 7V5h4v2M7 7l1 12h8l1-12M10 11v5M14 11v5'],
  tag: ['M4 4h7l9 9l-7 7l-9-9V4zM8 8h.01'],
  filter: ['M4 6h16M7 12h10M10 18h4'],
  user: ['M12 4a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM4 20a8 8 0 0 1 16 0'],
  download: ['M12 4v11M7 11l5 5l5-5M5 20h14'],
  upload: ['M12 16V5M7 9l5-5l5 5M5 20h14'],
  more: ['M12 5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3zM12 10.5a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3zM12 16a1.5 1.5 0 1 0 0 3a1.5 1.5 0 0 0 0-3z', true],
  info: ['M12 4a8 8 0 1 0 0 16a8 8 0 0 0 0-16zM12 11v5M12 8h.01'],
  lock: ['M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z'],
  folder: ['M3 7h6l2 2h10v10H3z'],
  page: ['M7 3h7l4 4v14H7zM14 3v4h4M9.5 12h5M9.5 16h5'],
  shuffle: ['M4 7h3l10 10h3M4 17h3l3-3M14 10l3-3h3M18 5l2 2l-2 2M18 15l2 2l-2 2'],
  'chevron-left': ['M14 6l-6 6l6 6'],
  'chevron-right': ['M10 6l6 6l-6 6'],
  'chevron-down': ['M6 10l6 6l6-6'],
  warning: ['M12 4l9 16H3zM12 10v4M12 17h.01'],
  eye: ['M2.5 12S6 5.5 12 5.5S21.5 12 21.5 12S18 18.5 12 18.5S2.5 12 2.5 12zM12 9.5a2.5 2.5 0 1 0 0 5a2.5 2.5 0 0 0 0-5z'],
  'eye-off': ['M4 4l16 16M9.5 6A8.5 8.5 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a16 16 0 0 1-3 3.6M6 7.7A16 16 0 0 0 2.5 12S6 18.5 12 18.5a9 9 0 0 0 3.2-.6'],
};

export function icon(name, size = 24) {
  const [d, filled] = ICONS[name] || ICONS.info;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', filled ? 'icon icon-fill' : 'icon');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', d);
  svg.append(path);
  return svg;
}

/** The OETube mark: a rounded tile with a play triangle. */
export function logoMark(height = 22) {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 24');
  svg.setAttribute('width', String(Math.round(height * 32 / 24)));
  svg.setAttribute('height', String(height));
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'logo-mark');
  const tile = document.createElementNS(NS, 'rect');
  tile.setAttribute('x', '1');
  tile.setAttribute('y', '1.5');
  tile.setAttribute('width', '30');
  tile.setAttribute('height', '21');
  tile.setAttribute('rx', '6.5');
  tile.setAttribute('class', 'logo-tile');
  const play = document.createElementNS(NS, 'path');
  play.setAttribute('d', 'M13 7.4v9.2a.8.8 0 0 0 1.2.7l8-4.6a.8.8 0 0 0 0-1.4l-8-4.6a.8.8 0 0 0-1.2.7z');
  play.setAttribute('class', 'logo-play');
  svg.append(tile, play);
  return svg;
}
