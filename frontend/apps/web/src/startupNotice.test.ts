import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * The static start-up notice of the two HTML pages (WAUTH-06). When a script that the page names
 * does not arrive, no code of the app runs: the page's own markup and style block are all there
 * is. What a browser does with them is in acceptance/startup-notice.cxf11.ts; these tests hold the
 * parts of the markup that the style block relies on.
 */
const appDir = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoDir = resolve(appDir, '../../..');

function readPage(path: string): Document {
  return new DOMParser().parseFromString(readFileSync(resolve(appDir, path), 'utf8'), 'text/html');
}

/** The selector of the rule that shows the notice: the one rule of the page's style block with the delay. */
function revealSelector(page: Document): string {
  const css = (page.querySelector('head style')?.textContent ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, , body]) => /\banimation:/.test(body ?? ''));
  expect(rules).toHaveLength(1);
  return (rules[0]?.[1] ?? '').trim();
}

function noticeOf(page: Document): HTMLElement {
  const notices = page.querySelectorAll<HTMLElement>('.startup-notice');
  expect(notices).toHaveLength(1);
  return notices[0]!;
}

function text(element: Element | null): string {
  return (element?.textContent ?? '').replace(/\s+/g, ' ').trim();
}

describe('static start-up notice', () => {
  it('shows on the app page only while the root is empty', () => {
    const page = readPage('index.html');
    const root = page.getElementById('root')!;
    const notice = noticeOf(page);
    const reveal = revealSelector(page);

    // Outside the root: a root without children still means that the app has not rendered.
    expect(root.contains(notice)).toBe(false);
    expect(page.querySelector(reveal)).toBe(notice);

    // What the first render of the app, or its own start-up failure message, does to the root.
    root.append(page.createElement('div'));
    expect(page.querySelector(reveal)).toBeNull();
  });

  it('is part of the loading state on the Explore page, which the app replaces', () => {
    const page = readPage('explore/index.html');
    const root = page.getElementById('root')!;
    const notice = noticeOf(page);

    expect(root.contains(notice)).toBe(true);
    expect(page.querySelector(revealSelector(page))).toBe(notice);
    // The page is indexed, and the notice is not what it is about.
    expect(notice.hasAttribute('data-nosnippet')).toBe(true);

    root.replaceChildren(page.createElement('div'));
    expect(page.querySelector('.startup-notice')).toBeNull();
  });

  it.each(['index.html', 'explore/index.html'])('stays away in %s when the style block is not applied', (path) => {
    // Without the block nothing would hide the notice or delay it, so the markup hides it itself.
    expect(noticeOf(readPage(path)).hidden).toBe(true);
  });

  it.each(['index.html', 'explore/index.html'])('says it in both languages and reloads without a script in %s', (path) => {
    const notice = noticeOf(readPage(path));

    expect(notice.getAttribute('role')).toBe('alert');
    expect(text(notice.querySelector('p[lang="tr"]'))).toBe(
      'Parkio henüz açılmadı. Bağlantınız yavaşsa biraz daha bekleyin; açılmazsa sayfayı yeniden yükleyin.',
    );
    expect(text(notice.querySelector('p[lang="en"]'))).toBe(
      'Parkio has not started yet. On a slow connection, wait a little longer; if it does not start, reload the page.',
    );
    // The label of the reload button of the app's own start-up failure message.
    const reload = notice.querySelector('a')!;
    expect(text(reload)).toBe('Yeniden yükle / Reload');
    // The link is a flex box, so the label is its one child: the words and the slash between spaces
    // stay one line of text.
    expect(reload.children).toHaveLength(1);
    expect(text(reload.querySelector('[lang="tr"]'))).toBe('Yeniden yükle');
    expect(text(reload.querySelector('[lang="en"]'))).toBe('Reload');
    // An empty address is the address of the page itself.
    expect(reload.getAttribute('href')).toBe('');
  });

  it.each([
    ['index.html', '#root:empty + .startup-notice'],
    ['explore/index.html', '#root .startup-notice'],
  ])('says in both languages, without a script, that Parkio needs JavaScript in %s (WEBX-04)', (path, place) => {
    const page = readPage(path);
    const lines = page.querySelectorAll('body noscript p');

    expect([...lines].map((line) => [line.getAttribute('lang'), text(line)])).toEqual([
      ['tr', "Parkio'nun çalışması için JavaScript gerekir. Tarayıcınızın ayarlarından açın, ardından sayfayı yeniden yükleyin."],
      ['en', "Parkio needs JavaScript. Turn it on in your browser's settings, then reload the page."],
    ]);
    // Without a script the start-up notice would ask to wait or to reload: a rule that only applies
    // then takes it out of the layout. Same selector as the rule that shows it, and later, so it wins.
    const styles = page.querySelectorAll('head style');
    const noScriptStyle = page.querySelector('head noscript style');
    expect(noScriptStyle).not.toBeNull();
    expect(styles[styles.length - 1]).toBe(noScriptStyle);
    const rule = /([^{}]+)\{([^{}]*)\}/.exec(noScriptStyle?.textContent ?? '');
    expect(rule?.[1]?.trim()).toBe(place);
    expect(rule?.[1]?.trim()).toBe(revealSelector(page));
    expect(rule?.[2]?.replace(/\s+/g, '')).toBe('display:none;');
  });

  it('keeps the no-script line of the Explore page out of search snippets', () => {
    const line = readPage('explore/index.html').querySelector('body noscript div');

    expect(line?.hasAttribute('data-nosnippet')).toBe(true);
  });

  // The web image's policy and the edge's.
  it.each(['frontend/apps/web/nginx.conf', 'docker/caddy/Caddyfile'])('has its style block allowed by the policy in %s', (file) => {
    // The notice is styled, shown and delayed by a style block in the page. A policy without
    // inline styles needs these rules moved to a stylesheet file first. `style-src-elem`, where a
    // policy has it, decides for style blocks instead of `style-src`.
    const policies = [...readFileSync(resolve(repoDir, file), 'utf8').matchAll(/style-src(?:-elem)? ([^;"]+)/g)].map(
      (match) => match[1],
    );

    expect(policies.length).toBeGreaterThan(0);
    for (const sources of policies) expect(sources).toContain("'unsafe-inline'");
  });
});
