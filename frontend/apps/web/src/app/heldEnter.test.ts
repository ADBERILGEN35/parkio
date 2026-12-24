import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { pressEnterOnce } from './heldEnter';

/** Sends the key as a browser does; the answer says whether the page and the browser still get it. */
function keyDown(target: Element, init: KeyboardEventInit) {
  const reached = vi.fn();
  document.body.addEventListener('keydown', reached, { once: true });
  const goesOn = target.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, cancelable: true, ...init }));
  document.body.removeEventListener('keydown', reached);
  // Both or neither: a control that acts on the key itself does not ask whether it was prevented.
  expect(reached.mock.calls.length === 1).toBe(goesOn);
  return goesOn;
}
const press = (target: Element, key = 'Enter') => keyDown(target, { key });
const hold = (target: Element, key = 'Enter') => keyDown(target, { key, repeat: true });

function control(html: string) {
  document.body.insertAdjacentHTML('beforeend', html);
  return document.body.lastElementChild!;
}

describe('a held Enter', () => {
  beforeAll(() => pressEnterOnce());
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it.each([
    ['a button', '<button>Save</button>'],
    ['a link', '<a href="/map">Map</a>'],
    ['a field, which sends its form', '<input />'],
    ['a list of choices', '<select><option>One</option></select>'],
    ['a control with a key handler of its own', '<div role="button" tabindex="0">Photo</div>'],
  ])('presses %s once', (_name, html) => {
    const target = control(html);

    expect(press(target)).toBe(true);
    expect(hold(target)).toBe(false);
    expect(hold(target)).toBe(false);
    // Released and pressed again.
    expect(press(target)).toBe(true);
  });

  it.each([
    ['a text area', '<textarea></textarea>'],
    ['a control that says so', '<button data-hold-enter>Zoom in</button>'],
  ])('goes on in %s, but not when it was pressed somewhere else', (_name, html) => {
    const target = control(html);
    press(target);
    expect(hold(target)).toBe(true);

    press(control('<button>Continue</button>'));
    expect(hold(target)).toBe(false);
  });

  it.each(['ArrowDown', 'Backspace', 'Tab', ' ', 'a'])('leaves the held key "%s" alone', (key) => {
    const target = control('<button>Save</button>');
    press(target, key);
    expect(hold(target, key)).toBe(true);
  });
});
