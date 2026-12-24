import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(fileURLToPath(import.meta.url));
const read = (file) => readFileSync(resolve(root, file), 'utf8').replaceAll('\r\n', '\n');

const sandbox = {};
sandbox.window = sandbox;
sandbox.globalThis = sandbox;
vm.runInNewContext(read('i18n.js'), sandbox);
const DICT = sandbox.ParkioI18n.DICT;

const PAGES = ['index.html', 'waitlist/confirm/index.html', 'waitlist/unsubscribe/index.html'];
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);

const attributesOf = (source) =>
  Object.fromEntries([...source.matchAll(/([a-zA-Z][\w-]*)(?:="([^"]*)")?/g)].map(([, name, value]) => [name, value ?? '']));

/** Every element of a page with its attributes, its own text and its parent, read from the first letter to the last. */
function elementsOf(html) {
  const elements = [];
  const open = [];
  let at = 0;
  const upTo = (mark, from = at) => {
    const found = html.indexOf(mark, from);
    assert.ok(found >= 0, `no ${mark} after "${html.slice(from, from + 40)}"`);
    return found;
  };
  while (at < html.length) {
    if (html[at] !== '<') {
      const next = html.indexOf('<', at);
      const end = next < 0 ? html.length : next;
      if (open.length) open.at(-1).text += html.slice(at, end);
      at = end;
    } else if (html.startsWith('<!--', at)) {
      at = upTo('-->') + 3;
    } else {
      const tag = html.slice(at + 1, upTo('>'));
      at += tag.length + 2;
      const closing = tag.startsWith('/');
      const name = tag.slice(closing ? 1 : 0).split(/[\s/]/, 1)[0];
      if (closing) {
        while (open.length && open.pop().name !== name);
      } else if (!name.startsWith('!')) {
        const element = { name, attributes: attributesOf(tag.slice(name.length)), text: '', parent: open.at(-1), children: 0 };
        if (element.parent) element.parent.children += 1;
        elements.push(element);
        if (name === 'script') {
          // What stands in a script is not markup.
          element.text = html.slice(at, upTo('</script>'));
          at += element.text.length + '</script>'.length;
        } else if (!VOID.has(name) && !tag.endsWith('/')) {
          open.push(element);
        }
      }
    }
  }
  return elements;
}

const within = (element, name) => {
  for (let node = element; node; node = node.parent) if (node.name === name) return true;
  return false;
};

/** Text for the time without waitlist.js, which also starts the language buttons: in both languages at once. */
const speaksBoth = (element) => {
  for (let node = element; node; node = node.parent) if (/\bform-late\b/.test(node.attributes?.class ?? '')) return true;
  return within(element, 'noscript');
};

const pages = Object.fromEntries(PAGES.map((page) => [page, { elements: elementsOf(read(page)) }]));
const isData = ({ name, attributes }) => name === 'script' && attributes.type === 'application/ld+json';
const everyText = (locale) => Object.entries(DICT[locale]);
// The consent sentence is a versioned legal text (waitlist.consent-version.test.mjs).
const pageTexts = (locale) => everyText(locale).filter(([key]) => key !== 'waitlist.consent');

test('the page says the same before the script runs as after it', () => {
  for (const [page, { elements }] of Object.entries(pages)) {
    for (const { name, attributes, text, children } of elements) {
      const key = attributes['data-i18n'];
      if (!key) continue;
      const attribute = attributes['data-i18n-attr'];
      if (attribute) {
        assert.equal(attributes[attribute], DICT.tr[key], `${page}: ${attribute} ${key}`);
      } else {
        assert.equal(children, 0, `${page}: the script would delete what stands inside <${name}> ${key}`);
        assert.equal(text.trim(), DICT.tr[key], `${page}: ${key}`);
      }
    }
    const titleKey = elements.find(({ name }) => name === 'html').attributes['data-i18n-title'] ?? 'meta.title';
    assert.equal(elements.find(({ name }) => name === 'title').text, DICT.tr[titleKey], page);
  }
});

test('no text without a use, no use without a text, both languages complete', () => {
  const used = new Set(['meta.title', 'meta.description']);
  for (const { elements } of Object.values(pages)) {
    for (const { attributes } of elements) {
      for (const name of ['data-i18n', 'data-i18n-title']) if (attributes[name]) used.add(attributes[name]);
    }
  }
  for (const [, key] of read('waitlist.js').matchAll(/'(waitlist\.[\w.]+)'/g)) used.add(key);
  const keys = Object.keys(DICT.tr);
  assert.deepEqual(keys.filter((key) => !used.has(key)), [], 'texts nobody shows');
  assert.deepEqual([...used].filter((key) => !DICT.tr[key]), [], 'uses without a text');
  assert.deepEqual(Object.keys(DICT.en), keys, 'both languages have the same texts');
});

test('every visible word follows the language, except names and addresses', () => {
  const names = ['', 'Parkio', 'OT', 'P', '↗', 'TR', 'EN', 'Oğuzhan Taşyaran', 'info@parkio.dev', 'app.parkio.dev/explore',
    'parkio.dev · info@parkio.dev'];
  for (const [page, { elements }] of Object.entries(pages)) {
    for (const element of elements) {
      const { name, attributes, text } = element;
      // <noscript> and the line for a late script speak both languages at once, see the next two tests.
      if (!('data-i18n' in attributes) && name !== 'title' && name !== 'script' && !speaksBoth(element)) {
        assert.ok(names.includes(text.trim()), `${page}: <${name}> "${text.trim()}" stays in one language`);
      }
      for (const attribute of ['aria-label', 'title', 'placeholder', 'alt']) {
        if (!attributes[attribute]) continue;
        assert.equal(attributes['data-i18n-attr'], attribute, `${page}: ${attribute}="${attributes[attribute]}" stays in one language`);
      }
    }
  }
});

test('without the script a form has nothing to send, and says so in both languages', () => {
  for (const [page, { elements }] of Object.entries(pages)) {
    const form = elements.filter((element) => within(element, 'form'));
    // A browser that sends a form itself puts every field with a name into the address of the page.
    assert.deepEqual(form.flatMap(({ attributes }) => attributes.name ?? []), [], page);
    const button = form.find(({ attributes }) => attributes.type === 'submit');
    assert.ok('disabled' in button.attributes, `${page}: a press before the script listens`);
    // After a reload Firefox gives a button the state it had, so the one that the script had switched on would be on too early.
    // It leaves out a form with autocomplete off; on the front page that would also take away the help for name and address.
    const { autocomplete } = elements.find(({ name }) => name === 'form').attributes;
    assert.equal(autocomplete, page === 'index.html' ? undefined : 'off', page);
    const told = form.filter((element) => within(element, 'noscript') && element.text.trim());
    const sentences = told.filter(({ name }) => name !== 'a');
    assert.deepEqual(sentences.map(({ attributes }) => attributes.lang ?? 'tr'), ['tr', 'en'], page);
    assert.match(sentences[0].text, /JavaScript kapalıyken çalışmaz; JavaScript’i açamıyorsanız/, page);
    assert.match(sentences[1].text, /while JavaScript is off; if you cannot turn it on/, page);
    const links = told.filter(({ name }) => name === 'a').map(({ attributes, text }) => `${attributes.href} ${text}`);
    assert.deepEqual(links, Array(2).fill('mailto:info@parkio.dev info@parkio.dev'), page);
  }
});

test('while the script is on its way a line says so below the button, in both languages', () => {
  for (const [page, { elements }] of Object.entries(pages)) {
    const told = elements.filter((element) => speaksBoth(element) && !within(element, 'noscript') && element.text.trim());
    const sentences = told.filter(({ name }) => name !== 'a');
    assert.deepEqual(sentences.map(({ attributes }) => attributes.lang ?? 'tr'), ['tr', 'en'], page);
    assert.match(sentences[0].text, /Düğme henüz hazır değil\. .* sayfayı yenileyin/, page);
    assert.match(sentences[1].text, /The button is not ready yet\. .* reload the page/, page);
    const links = told.filter(({ name }) => name === 'a').map(({ attributes, text }) => `${attributes.href} ${text}`);
    assert.deepEqual(links, Array(2).fill('mailto:info@parkio.dev info@parkio.dev'), page);
  }
});

test('search results and shared links are Turkish and fit', () => {
  const metas = pages['index.html'].elements.filter(({ name }) => name === 'meta').map(({ attributes }) => attributes);
  const content = (name) => metas.find((meta) => meta.name === name || meta.property === name)?.content;
  for (const name of ['og:title', 'twitter:title']) assert.equal(content(name), DICT.tr['meta.title'], name);
  for (const name of ['description', 'og:description', 'twitter:description']) {
    assert.equal(content(name), DICT.tr['meta.description'], name);
  }
  assert.equal(content('og:locale'), 'tr_TR');
  assert.equal(content('og:image:alt'), content('twitter:image:alt'));
  for (const locale of ['tr', 'en']) {
    assert.ok(DICT[locale]['meta.title'].length <= 60, `${locale} title`);
    const { length } = DICT[locale]['meta.description'];
    assert.ok(length >= 70 && length <= 160, `${locale} description has ${length} characters`);
  }
  const graph = JSON.parse(pages['index.html'].elements.find(isData).text)['@graph'];
  const manifest = JSON.parse(read('site.webmanifest'));
  assert.equal(manifest.lang, 'tr');
  for (const text of [content('og:image:alt'), manifest.description, graph.find((node) => node['@type'] === 'WebApplication').description]) {
    assert.match(text, /[çğıöşü]/, text);
    assert.doesNotMatch(text, /\b(the|with|and|parking)\b/i, text);
  }
});

test('the waiting list has one name', () => {
  for (const [key, text] of pageTexts('tr')) {
    assert.doesNotMatch(text, /bildirim list|kayıt bildirim|abonelik|bekleme sırası/i, `tr ${key}`);
  }
  for (const [key, text] of pageTexts('en')) {
    assert.doesNotMatch(text, /notification list|waiting list|subscription|registration notice/i, `en ${key}`);
  }
});

test('no inside words', () => {
  const inside = {
    tr: /explore|salt okunur|anonim|atıf|tazelik|bayat|zek[aâ]|sözleşme|bağlam|kontrollü|sinyal|altyapı|hipotez|doluluk|müsaitlik|toplulaştır|sağlayıcı|kimliği doğrulan|öz sermaye|canlı/i,
    en: /\bexplore\b|read-only|anonymous|attribution|fresh|stale|intelligence|contract|\bcontext\b|controlled|signal|infrastructure|hypothes|occupancy|bounded|provider|NOT_EXECUTED|authenticated|self-funded|\blive\b/i,
  };
  for (const [locale, words] of Object.entries(inside)) {
    for (const [key, text] of everyText(locale)) assert.doesNotMatch(text, words, `${locale} ${key}`);
  }
  for (const { name, attributes, text } of elementsOf(read('404.html'))) {
    const shown = [text, attributes.content, attributes.title, attributes['aria-label']].join(' ');
    assert.doesNotMatch(shown, inside.tr, `404.html <${name}>`);
  }
});

test('no city, no amount of money, no promise of a place', () => {
  // Whether the page names cities is the owner's decision.
  const cities = /istanbul|i̇stanbul|ankara|izmir|i̇zmir|bursa|antalya|adana|konya|kocaeli|gaziantep|eskişehir|İSPARK|İZELMAN/i;
  const money = /₺|\bTL\b|\blira|[$€£]/i;
  for (const locale of ['tr', 'en']) {
    for (const [key, text] of everyText(locale)) {
      assert.doesNotMatch(text, cities, `${locale} ${key}`);
      assert.doesNotMatch(text, money, `${locale} ${key}`);
      if (key !== 'faq.q6') assert.doesNotMatch(text, /garanti|guarantee|rezerv|\breserve\b/i, `${locale} ${key}`);
    }
  }
  assert.match(DICT.tr['faq.a6'], /^Hayır\./);
  assert.match(DICT.en['faq.a6'], /^No\./);
});

test('letters that the stylesheet turns into capitals never hold a foreign name', () => {
  // In Turkish text "Parkio" would become "PARKİO".
  const capitals = [...read('styles.css').matchAll(/([^{}]+)\{[^{}]*text-transform:uppercase/g)].flatMap(([, selector]) =>
    [...selector.matchAll(/\.([\w-]+)/g)].map(([, name]) => name),
  );
  assert.ok(capitals.includes('kicker'));
  for (const [page, { elements }] of Object.entries(pages)) {
    for (const element of elements) {
      for (let node = element; node; node = node.parent) {
        if (!(node.attributes.class ?? '').split(' ').some((name) => capitals.includes(name))) continue;
        assert.doesNotMatch(element.text, /Parkio|LinkedIn/, `${page}: "${element.text.trim()}"`);
      }
    }
  }
});

test('the headings go down one step at a time', () => {
  for (const [page, { elements }] of Object.entries(pages)) {
    const levels = elements.filter(({ name }) => /^h[1-6]$/.test(name)).map(({ name }) => Number(name[1]));
    assert.equal(levels[0], 1, page);
    assert.equal(levels.filter((level) => level === 1).length, 1, page);
    levels.forEach((level, index) => assert.ok(index === 0 || level <= levels[index - 1] + 1, `${page}: heading ${index + 1}`));
  }
});

test('the menu of small screens belongs to the links it opens', () => {
  const { elements } = pages['index.html'];
  const button = elements.find(({ attributes }) => 'data-menu-button' in attributes);
  assert.equal(button.attributes['aria-expanded'], 'false');
  assert.ok('hidden' in button.attributes, 'without the script there is nothing to press');
  const links = elements.find(({ attributes }) => attributes.id === button.attributes['aria-controls']);
  assert.equal(links.name, 'nav');
});
