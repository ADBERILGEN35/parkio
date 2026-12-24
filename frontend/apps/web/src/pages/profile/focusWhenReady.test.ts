import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { focusWhenReady } from './focusWhenReady';

let waiting: FrameRequestCallback[];

/** Runs the callbacks asked for up to now, as one animation frame does. */
function frame() {
  for (const callback of waiting.splice(0)) callback(0);
}

function addButton(id: string, { disabled = false } = {}) {
  const button = document.body.appendChild(document.createElement('button'));
  button.id = id;
  button.disabled = disabled;
  return button;
}

const target = () => document.getElementById('target');

beforeEach(() => {
  waiting = [];
  vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => waiting.push(callback));
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('focusWhenReady', () => {
  it('waits for an element that is not on the page yet, and for one that is disabled', () => {
    focusWhenReady(target);
    frame();
    const button = addButton('target', { disabled: true });
    frame();
    expect(document.body).toHaveFocus();

    button.disabled = false;
    frame();
    expect(button).toHaveFocus();
  });

  it('goes on to the element of the view that replaces the first one', () => {
    const before = addButton('target');
    focusWhenReady(target, { onlyIfLost: true });
    frame();
    expect(before).toHaveFocus();

    before.remove();
    const after = addButton('target');
    frame();
    expect(after).toHaveFocus();
  });

  it('focuses a heading, which is not focusable itself', () => {
    const heading = document.body.appendChild(document.createElement('h3'));
    focusWhenReady(() => heading, { onlyIfLost: true });
    frame();
    expect(heading).toHaveFocus();
  });

  it('stops once the element has kept the focus for a frame', () => {
    const button = addButton('target');
    focusWhenReady(target);
    frame();
    frame();
    expect(button).toHaveFocus();
    expect(waiting).toHaveLength(0);
  });

  it('leaves the focus where the user has moved it', () => {
    const elsewhere = addButton('elsewhere');
    const button = addButton('target', { disabled: true });
    focusWhenReady(target, { onlyIfLost: true });
    frame();
    elsewhere.focus();
    button.disabled = false;
    frame();
    expect(elsewhere).toHaveFocus();
    expect(waiting).toHaveLength(0);
  });

  // A busy button keeps the focus until the view it is in goes away.
  it.each(['pressed', 'target'])('waits for the pressed control to go, with id %s', (id) => {
    const pressed = addButton(id);
    pressed.focus();
    focusWhenReady(target, { onlyIfLost: true });
    if (id !== 'target') addButton('target');
    frame();
    frame();
    expect(pressed).toHaveFocus();

    pressed.remove();
    if (id === 'target') addButton('target');
    frame();
    expect(target()).toHaveFocus();
    frame();
    expect(waiting).toHaveLength(0);
  });

  it('takes the focus from another element once at most', () => {
    const elsewhere = addButton('elsewhere');
    const button = addButton('target');
    elsewhere.focus();
    focusWhenReady(target);
    frame();
    expect(button).toHaveFocus();

    elsewhere.focus();
    frame();
    expect(elsewhere).toHaveFocus();
    expect(waiting).toHaveLength(0);
  });

  it('leaves the rest to a later call', () => {
    const first = addButton('first');
    focusWhenReady(() => first, { onlyIfLost: true });
    frame();
    expect(first).toHaveFocus();

    // Pressed at once: its view goes before the first call has seen that its own element keeps the focus.
    const pressed = addButton('pressed');
    pressed.focus();
    focusWhenReady(target, { onlyIfLost: true });
    pressed.remove();
    const next = addButton('target');
    frame();
    expect(next).toHaveFocus();
    frame();
    expect(waiting).toHaveLength(0);
  });

  it('gives up when the element does not come', () => {
    focusWhenReady(target);
    let frames = 0;
    while (waiting.length > 0 && frames < 100) {
      frame();
      frames += 1;
    }
    expect(frames).toBe(30);
  });
});
