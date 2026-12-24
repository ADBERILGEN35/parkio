import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');
const css = read('styles.css').replace(/\/\*[\s\S]*?\*\//g, '');

/** The declarations of every rule whose selector list holds exactly this selector. */
const rulesOf = (selector) =>
  [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selectors]) => selectors.split(',').map((one) => one.trim()).includes(selector))
    .map(([, , declarations]) => declarations);

function valueOf(selector, property) {
  for (const declarations of rulesOf(selector).reverse()) {
    const found = declarations.split(';').map((one) => one.trim()).findLast((one) => one.startsWith(`${property}:`));
    if (found) return found.slice(property.length + 1).trim();
  }
  return undefined;
}

/** A colour as #rrggbb: follows var(), and takes the colour out of a shorthand such as `1px solid var(--field)`. */
function colour(value, scope = ':root') {
  const variable = /var\((--[\w-]+)\)/.exec(value ?? '');
  if (variable) return colour(valueOf(scope, variable[1]) ?? valueOf(':root', variable[1]));
  const hex = /#([0-9a-f]{6}|[0-9a-f]{3})\b/i.exec(value ?? '')?.[1];
  assert.ok(hex, `no colour in "${value}"`);
  return `#${hex.length === 3 ? [...hex].map((digit) => digit + digit).join('') : hex}`;
}

function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((start) => {
    const part = parseInt(hex.slice(start, start + 2), 16) / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(one, other) {
  const [light, dark] = [luminance(one), luminance(other)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const LIGHT = ['--surface', '--bg'].map((name) => colour(valueOf(':root', name)));

test('the place of the keyboard is visible on every surface', () => {
  const ring = css.match(/:where\(([^)]*)\):focus-visible\{outline:3px solid var\(--focus\)/);
  assert.ok(ring, 'one ring for everything that takes the focus');
  assert.deepEqual(ring[1].split(','), ['a', 'button', 'input', 'summary']);
  assert.equal([...css.matchAll(/outline:/g)].length, 1, 'no other rule changes the ring');
  for (const surface of LIGHT) assert.ok(contrast(colour('var(--focus)'), surface) >= 3, surface);
  const dark = colour(valueOf('.contact-card', 'background'));
  assert.ok(contrast(colour('var(--focus)', '.contact-card'), dark) >= 3, dark);
});

test('the edge of a field is visible', () => {
  const edge = colour(valueOf('.waitlist-panel input.form-field', 'border'));
  assert.ok(contrast(edge, LIGHT[0]) >= 3, `${edge} has ${contrast(edge, LIGHT[0]).toFixed(2)}`);
});

test('messages and quiet text are readable', () => {
  const texts = {
    'an error at a field': valueOf('.field-error', 'color'),
    'a success message': valueOf('.waitlist-feedback[data-kind="success"]', 'color'),
    'an error message': valueOf('.waitlist-feedback[data-kind="error"]', 'color'),
    'grey text': valueOf(':root', '--muted'),
  };
  for (const [name, value] of Object.entries(texts)) {
    for (const surface of LIGHT) {
      assert.ok(contrast(colour(value), surface) >= 4.5, `${name} ${colour(value)} on ${surface}: ${contrast(colour(value), surface).toFixed(2)}`);
    }
  }
  for (const tag of ['.feature-card .card-tag', '.feature-card .card-tag-account']) {
    assert.ok(contrast(colour(valueOf(tag, 'color')), colour(valueOf(tag, 'background'))) >= 4.5, tag);
  }
});

test('a button that is switched off looks like it, and its text is readable', () => {
  const [text, background] = ['color', 'background'].map((property) => colour(valueOf('.btn:disabled', property)));
  assert.ok(contrast(text, background) >= 4.5, `${text} on ${background}: ${contrast(text, background).toFixed(2)}`);
  assert.notEqual(background, colour(valueOf('.btn-primary', 'background')));
  assert.equal(valueOf('.btn:disabled', 'pointer-events'), 'none', 'it must not rise under the pointer');
});

test('an address moves to the next row as a whole', () => {
  for (const selector of ['.status-note a', '.waitlist-panel .notice a']) assert.equal(valueOf(selector, 'display'), 'inline-block', selector);
});

test('letters and breakpoints follow the text size the reader chose in the browser', () => {
  assert.deepEqual(css.match(/font-size:[^;}]*\dpx[^;}]*/g) ?? [], []);
  assert.deepEqual(css.match(/@media[^{]*\dpx[^{]*/g) ?? [], []);
});

test('a rule for small screens or less movement is not undone by a later rule for every screen', () => {
  const rules = [];
  let media = '';
  for (const [, block, selectors, declarations] of css.matchAll(/(@media[^{]*)\{|([^{}]+)\{([^{}]*)\}|\}/g)) {
    if (selectors) {
      const properties = declarations.split(';').map((one) => one.split(':')[0].trim()).filter(Boolean);
      rules.push({ media, selectors: selectors.split(',').map((one) => one.trim()), properties });
    } else {
      media = block?.trim() ?? '';
    }
  }
  const related = (one, other) => one === other || one.startsWith(`${other}-`) || other.startsWith(`${one}-`);
  const undone = rules.flatMap((rule, index) => (rule.media ? rules.slice(index + 1) : []).filter((later) => !later.media)
    .flatMap((later) => rule.selectors.filter((selector) => later.selectors.includes(selector))
      .flatMap((selector) => rule.properties.filter((one) => later.properties.some((other) => related(one, other)))
        .map((property) => `${selector} ${property} in ${rule.media}`))));
  assert.ok(rules.some((rule) => rule.media) && rules.some((rule) => !rule.media));
  assert.deepEqual(undone, []);
});

test('the chosen language is marked in Windows contrast themes', () => {
  const block = css.match(/@media \(forced-colors:active\)\{(\.lang-btn\[aria-pressed="true"\]\{[^}]*\})\}/);
  assert.ok(block);
  assert.match(block[1], /background:Highlight/);
});

test('the sign of a question does not depend on how a browser lays out a summary', () => {
  // Safari before 14.1 has no flex box there: the sign stood right behind the question.
  assert.doesNotMatch(rulesOf('.faq summary').join(), /display:/);
  assert.equal(valueOf('.faq summary', 'position'), 'relative');
  assert.equal(valueOf('.faq summary:after', 'position'), 'absolute');
});

test('without the script there are no language buttons, which would do nothing', () => {
  assert.ok(css.includes('@media (scripting:none){.lang-switch{display:none}}'));
});

test('small screens have a menu where the row of links is hidden', () => {
  const small = css.slice(css.indexOf('@media (max-width:75em)'));
  const hidden = small.slice(0, small.indexOf('\n}'));
  assert.match(hidden, /\.nav-links\{display:none\}/);
  assert.match(hidden, /\.menu-btn:not\(\[hidden\]\)\{display:grid\}/);
  assert.match(hidden, /\.nav-links\.is-open\{display:grid/);
  assert.equal([...css.matchAll(/\.nav-links\{display:none\}/g)].length, 1);
});

test('an empty status line stays in the page', () => {
  for (const page of ['index.html', 'waitlist/confirm/index.html', 'waitlist/unsubscribe/index.html']) {
    const line = read(page).match(/<p[^>]*\sdata-waitlist-feedback[^>]*>/)[0];
    assert.match(line, /role="status"/, page);
    assert.doesNotMatch(line, /\shidden/, page);
  }
  assert.doesNotMatch(rulesOf('.waitlist-feedback:empty').join(), /display:none|visibility:hidden/);
});

test('no rule for something no page has', () => {
  const pages = ['index.html', '404.html', 'privacy/index.html', 'terms/index.html', 'waitlist/confirm/index.html',
    'waitlist/unsubscribe/index.html', 'waitlist.js', 'i18n.js', 'menu.js'].map(read).join('\n');
  const names = new Set([...css.matchAll(/\.([a-z][\w-]*)/gi)].map(([, name]) => name));
  const unused = [...names].filter((name) => !new RegExp(`["'\\s.]${name}["'\\s]`).test(pages));
  assert.deepEqual(unused, []);
});
