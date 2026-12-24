import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The mark that turns on the app page while the app has drawn nothing (PF-9): the start scripts of a
 * first visit take seconds on a phone, and the page was white until then. What a browser draws is in
 * acceptance/startup-notice.cxf11.ts; these tests hold what the page's own style blocks say.
 */
const PLACE = '#root:empty::before';

function readPage(path: string): Document {
  return new DOMParser().parseFromString(readFileSync(resolve(__dirname, '..', path), 'utf8'), 'text/html');
}

/** The declarations that a style block of the page gives to `selector`, inside `media` where one is given. */
function rulesFor(page: Document, blocks: string, selector: string, media = ''): string[] {
  const css = [...page.querySelectorAll(blocks)]
    .map((style) => (style.textContent ?? '').replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n');
  const inMedia = [...css.matchAll(/@media ([^{]+)\{((?:[^{}]*\{[^{}]*\})*)[^{}]*\}/g)];
  const text = media
    ? inMedia.filter(([, query]) => query!.trim() === media).map(([, , rules]) => rules).join('\n')
    : inMedia.reduce((rest, [whole]) => rest.replace(whole, ''), css);
  return [...text.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, name]) => name!.trim() === selector)
    .map(([, , body]) => body!.replace(/\s+/g, ' ').trim());
}

describe('the mark while the app has drawn nothing', () => {
  const page = readPage('index.html');
  const [mark = ''] = rulesFor(page, 'head > style', PLACE);

  it('is drawn by the page itself, in the empty root, and takes no room', () => {
    expect(page.querySelector('#root:empty')).not.toBeNull();
    expect(mark).toContain("content: '';");
    expect(mark).toContain('position: fixed;');
    expect(mark).toMatch(/animation: startup-mark 1s linear infinite,/);
    // A script or a picture would have to arrive first.
    expect(mark).not.toContain('url(');
  });

  it('makes way for the start-up notice in the moment that the notice shows', () => {
    const [notice = ''] = rulesFor(page, 'head > style', '#root:empty + .startup-notice');
    const delay = /animation: startup-notice 1ms linear (\d+s) forwards;/.exec(notice)?.[1];

    expect(delay).toBeDefined();
    expect(mark).toContain(`startup-mark-end 1ms step-start ${delay} forwards;`);
  });

  it('stands still for a visitor who asked for less motion, and still makes way', () => {
    const still = rulesFor(page, 'head > style', PLACE, '(prefers-reduced-motion: reduce)');

    expect(still).toHaveLength(1);
    expect(still[0]).toMatch(/^animation: startup-mark-end 1ms step-start \d+s forwards;$/);
  });

  it('stays away without JavaScript: nothing is on its way then', () => {
    expect(rulesFor(page, 'head noscript style', PLACE)).toEqual(['display: none;']);
  });

  it('is not on the Explore page, whose own loading state is there from the start', () => {
    expect(rulesFor(readPage('explore/index.html'), 'head style', PLACE)).toEqual([]);
  });
});
