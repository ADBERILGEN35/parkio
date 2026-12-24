import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { doubleClickOneControl } from './doubleClick';

/** The time of the last press, in milliseconds. */
let now = 0;
/** What lies at the place of the first press by now. */
let there: Element | null = null;

/** A press `after` the last one, as a browser tells it; the answer says whether the page and the browser still get it. */
function press(target: Element, { after = 0, detail = 1, x = 100, lyingThere = target } = {}) {
  now += after;
  there = lyingThere;
  const goesOn = ['mousedown', 'click'].map((type) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, detail, clientX: x, clientY: 200 });
    Object.defineProperty(event, 'timeStamp', { value: now });
    const reached = vi.fn();
    document.body.addEventListener(type, reached, { once: true });
    const notPrevented = target.dispatchEvent(event);
    document.body.removeEventListener(type, reached);
    expect(reached.mock.calls.length === 1).toBe(notPrevented);
    return notPrevented;
  });
  // The first of the two moves the focus.
  expect(goesOn[0]).toBe(goesOn[1]);
  return goesOn[1];
}

/** The pointer that the next presses come from. */
function use(pointerType: 'mouse' | 'pen' | 'touch') {
  document.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType }));
}

function control(html: string) {
  document.body.insertAdjacentHTML('beforeend', html);
  return document.body.lastElementChild!;
}

beforeAll(() => {
  // jsdom has no layout.
  document.elementFromPoint = () => there;
  doubleClickOneControl();
});
beforeEach(() => {
  // Long after the last press of the test before.
  now += 10_000;
});
afterEach(() => {
  document.body.innerHTML = '';
});

describe('a double click', () => {
  beforeEach(() => use('mouse'));

  it.each([
    ['a button', '<button>Yes, cancel</button>'],
    ['a link', '<a href="/map">Map</a>'],
    ['a control of another kind', '<div role="button" tabindex="0">Photo</div>'],
    ['a choice card', '<label><input type="checkbox" /> All vehicles</label>'],
    ['the line that opens an explanation', '<summary>Details</summary>'],
  ])('does not press %s that has come to the place of the first control', (_name, html) => {
    expect(press(control('<button>Cancel</button>'))).toBe(true);
    const next = control(html);
    expect(press(next, { after: 120, detail: 2 })).toBe(false);
    expect(press(next, { after: 120, detail: 3 })).toBe(false);
    // Pressed by itself.
    expect(press(next, { after: 600 })).toBe(true);
  });

  it('does not press the inside of such a control either', () => {
    press(control('<button>Cancel</button>'));
    expect(press(control('<button><span>Yes</span></button>').firstElementChild!, { after: 120, detail: 2 })).toBe(false);
  });

  it('does not press a control that comes up where there was none', () => {
    press(control('<div>The map</div>'));
    expect(press(control('<button>Directions</button>'), { after: 120, detail: 2 })).toBe(false);
  });

  it('counts twice on one control, also when its inside is drawn again', () => {
    const zoom = control('<button><span>+</span></button>');
    press(zoom.firstElementChild!);
    zoom.innerHTML = '<i>+</i>';
    expect(press(zoom.firstElementChild!, { after: 120, detail: 2 })).toBe(true);
  });

  it('counts twice on one control that has moved a little', () => {
    const more = control('<button>One more</button>');
    press(more);
    expect(press(more, { after: 120, detail: 2, lyingThere: document.body })).toBe(true);
  });

  it.each([
    ['is a click by itself, however soon', { after: 120, detail: 1 }],
    ['comes later than half a second, where the mouse is set to slow double clicks', { after: 600, detail: 2 }],
  ])('leaves alone what %s', (_what, init) => {
    press(control('<button>Cancel</button>'));
    expect(press(control('<button>Yes</button>'), init)).toBe(true);
  });

  it('of a pen is what the browser counts as one, as with a mouse', () => {
    use('pen');
    press(control('<button>Cancel</button>'));
    expect(press(control('<button>Yes</button>'), { after: 120, detail: 2 })).toBe(false);

    press(control('<button>Cancel</button>'), { after: 1_000 });
    expect(press(control('<button>Yes</button>'), { after: 120 })).toBe(true);
  });
});

describe('a double tap', () => {
  beforeEach(() => use('touch'));

  // Most browsers count every tap as a first one.
  it('does not press another control that has come to about the same place', () => {
    press(control('<button>Cancel</button>'));
    expect(press(control('<button>Yes</button>'), { after: 200, x: 120 })).toBe(false);
  });

  it('presses again half a second after the first tap, for one who goes on tapping', () => {
    press(control('<button>Delete the first</button>'));
    const second = control('<button>Delete the second</button>');
    expect(press(second, { after: 300 })).toBe(false);
    expect(press(second, { after: 300 })).toBe(true);
    // And that one is a first tap again.
    expect(press(control('<button>Delete the third</button>'), { after: 300 })).toBe(false);
  });

  it('presses a control beside the first one, also when the first tap has only missed it', () => {
    const zoomIn = control('<button>+</button>');
    press(zoomIn);
    expect(press(control('<button>−</button>'), { after: 200, x: 120, lyingThere: zoomIn })).toBe(true);

    const text = control('<p>Text</p>');
    press(text, { after: 1_000 });
    expect(press(control('<button>More</button>'), { after: 200, x: 120, lyingThere: text })).toBe(true);
  });

  it.each([
    ['a control at another place', '<button>Close</button>', { after: 200, x: 180 }],
    ['a field', '<input type="checkbox" />', { after: 200 }],
    ['what the keyboard or the page itself presses', '<button>Yes</button>', { after: 200, detail: 0 }],
  ])('leaves alone %s', (_what, html, init) => {
    press(control('<button>First</button>'));
    expect(press(control(html), init)).toBe(true);
  });
});
