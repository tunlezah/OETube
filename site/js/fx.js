// Hand-drawn effects for the Crayon and Hand-drawn themes.
//
// These are SVG filters that push pixels around with a little noise, so a
// straight CSS border looks as if it was drawn by an unsteady hand. They are
// added to the page once; crayon.css and sketch.css refer to them by id, and
// the other themes never use them. Nothing is loaded from anywhere.

const NS = 'http://www.w3.org/2000/svg';

function node(name, attrs, ...children) {
  const el = document.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, String(value));
  el.append(...children);
  return el;
}

const noise = (frequency, octaves, seed, result) => node('feTurbulence', {
  type: 'fractalNoise', baseFrequency: frequency, numOctaves: octaves, seed, result,
});
const wobble = (source, scale) => node('feDisplacementMap', {
  in: source, in2: 'wobble', scale, xChannelSelector: 'R', yChannelSelector: 'G',
});
const region = { x: '-10%', y: '-10%', width: '120%', height: '120%', 'color-interpolation-filters': 'sRGB' };

export function installEffects() {
  if (document.getElementById('fx-defs')) return;
  const svg = node('svg', { id: 'fx-defs', class: 'fx-defs', width: 0, height: 0, 'aria-hidden': 'true', focusable: 'false' },
    // A pencil line: gentle, slow wobble. For outlines and frames.
    node('filter', { id: 'fx-pencil', ...region },
      noise(0.022, 3, 4, 'wobble'),
      wobble('SourceGraphic', 5)),
    // The same for small things with text or icons in them: tighter and lighter.
    node('filter', { id: 'fx-pencil-fine', ...region },
      noise(0.05, 2, 11, 'wobble'),
      wobble('SourceGraphic', 2.4)),
    // A crayon stroke: wobble, plus the paper showing through the wax.
    node('filter', { id: 'fx-crayon', ...region },
      noise(0.75, 2, 7, 'grain'),
      node('feColorMatrix', { in: 'grain', type: 'matrix', values: '0 0 0 0 0  0 0 0 0 0  0 0 0 0 0  0 0 0 -5.9 4.3', result: 'holes' }),
      node('feComposite', { in: 'SourceGraphic', in2: 'holes', operator: 'in', result: 'waxy' }),
      noise(0.035, 2, 3, 'wobble'),
      wobble('waxy', 4)),
    // Pencil hatching, for shading a shape in (the logo in the Hand-drawn theme).
    node('pattern', { id: 'fx-hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(-42)' },
      node('path', { d: 'M0 1.2H4', stroke: '#cf4630', 'stroke-width': 1.3, 'stroke-linecap': 'round' })));
  document.body.append(svg);
}
