import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const i18nSource = readFileSync(resolve(root, 'i18n.js'), 'utf8');
const confirmHtml = readFileSync(resolve(root, 'waitlist/confirm/index.html'), 'utf8');
const withdrawHtml = readFileSync(resolve(root, 'waitlist/unsubscribe/index.html'), 'utf8');
const waitlistJs = readFileSync(resolve(root, 'waitlist.js'), 'utf8');

function createSandbox(search = '', dataset = {}) {
  const sandbox = {
    window: {},
    document: {
      documentElement: { lang: 'tr', dataset },
      querySelectorAll: () => [],
      querySelector: () => null,
      title: '',
      addEventListener: () => {},
      dispatchEvent: () => true,
    },
    localStorage: {
      store: {},
      getItem(k) {
        return this.store[k] || null;
      },
      setItem(k, v) {
        this.store[k] = String(v);
      },
    },
    location: { search },
    URLSearchParams,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(i18nSource, sandbox);
  return sandbox;
}

function loadI18n(search = '') {
  return createSandbox(search).ParkioI18n;
}

test('confirm and withdraw pages wire all visible copy through i18n keys', () => {
  for (const html of [confirmHtml, withdrawHtml]) {
    assert.match(html, /data-i18n="brand\.tagline"/);
    assert.match(html, /data-i18n="waitlist\.page\.kicker"/);
    assert.match(html, /i18n\.js\?v=w02n2/);
    assert.match(html, /waitlist\.js\?v=w02n2/);
    assert.match(html, /styles\.css\?v=w02n2/);
    assert.doesNotMatch(html, /GET istekleri/);
    assert.doesNotMatch(html, /Alternatif silme talepleri/);
  }
  assert.match(confirmHtml, /data-i18n="waitlist\.page\.confirm\.note"/);
  assert.match(withdrawHtml, /data-i18n="waitlist\.page\.withdraw\.note"/);
});

test('confirm and withdraw pages name their title key and run no inline script (CL-F39.5)', () => {
  assert.match(confirmHtml, /<html[^>]*\sdata-i18n-title="waitlist\.page\.confirm\.title"/);
  assert.match(withdrawHtml, /<html[^>]*\sdata-i18n-title="waitlist\.page\.withdraw\.title"/);
  for (const html of [confirmHtml, withdrawHtml]) {
    assert.doesNotMatch(html, /<script(?![^>]*\ssrc=)[^>]*>/);
  }
});

test('a text that an earlier upload had keeps its words, the others follow the language', () => {
  const element = (key, textContent) => ({ textContent, dataset: {}, getAttribute: () => key });
  const [gone, known] = [element('proof.explore.label', 'Canlı ürün'), element('cta.signin', 'Giriş yap')];
  const page = createSandbox();
  page.document.querySelectorAll = (selector) => (selector === '[data-i18n]' ? [gone, known] : []);
  page.ParkioI18n.applyLocale('en');
  assert.deepEqual([gone.textContent, known.textContent], ['Canlı ürün', 'Sign in']);
});

test('the document title follows data-i18n-title, else meta.title', () => {
  const confirm = createSandbox('', { i18nTitle: 'waitlist.page.confirm.title' });
  confirm.ParkioI18n.applyLocale('en');
  assert.equal(confirm.document.title, 'Parkio | Waitlist confirmation');
  confirm.ParkioI18n.applyLocale('tr');
  assert.equal(confirm.document.title, 'Parkio | Bekleme listesi onayı');

  const home = createSandbox();
  home.ParkioI18n.applyLocale('en');
  assert.equal(home.document.title, home.ParkioI18n.t('en', 'meta.title'));
});

test('EN dictionary localizes confirm/withdraw chrome without HTTP jargon', () => {
  const i18n = loadI18n('?lang=en');
  i18n.applyLocale(i18n.linkLocale() || 'en');
  assert.equal(i18n.resolveLocale(), 'en');
  assert.equal(i18n.t('en', 'brand.tagline'), 'Parking map');
  assert.equal(i18n.t('en', 'waitlist.page.kicker'), 'Waitlist');
  assert.equal(
    i18n.t('en', 'waitlist.page.confirm.note'),
    'If you have a question, write to us: info@parkio.dev',
  );
  assert.equal(
    i18n.t('en', 'waitlist.page.withdraw.note'),
    'If you have a question or want your details deleted, write to us: info@parkio.dev',
  );
  assert.doesNotMatch(i18n.t('en', 'waitlist.page.confirm.note'), /GET/i);
  assert.equal(
    i18n.t('tr', 'waitlist.page.confirm.note'),
    'Bir sorunuz varsa bize yazın: info@parkio.dev',
  );
});

test('TR dictionary keeps confirm/withdraw guidance without implementation terms', () => {
  const i18n = loadI18n('?lang=tr');
  i18n.applyLocale(i18n.linkLocale() || 'tr');
  assert.equal(i18n.resolveLocale(), 'tr');
  assert.equal(i18n.t('tr', 'brand.tagline'), 'Park haritası');
  assert.equal(i18n.t('tr', 'waitlist.page.kicker'), 'Bekleme listesi');
  assert.doesNotMatch(i18n.t('tr', 'waitlist.page.confirm.note'), /GET/i);
  assert.doesNotMatch(i18n.t('tr', 'waitlist.page.withdraw.note'), /Alternatif silme talepleri/);
});

test('token action success copy comes from i18n keys', () => {
  assert.match(waitlistJs, /waitlist\.page\.confirm\.success/);
  assert.match(waitlistJs, /waitlist\.page\.withdraw\.success/);
  assert.doesNotMatch(waitlistJs, /You are on the waitlist/);
});

test('link lang seeds initial locale; switcher can change afterward', () => {
  const i18n = loadI18n('?lang=en');
  // Simulate init seed from link then a user switch.
  i18n.applyLocale(i18n.linkLocale() || 'tr');
  assert.equal(i18n.resolveLocale(), 'en');
  i18n.applyLocale('tr');
  assert.equal(i18n.resolveLocale(), 'tr');
  assert.equal(i18n.linkLocale(), 'en');
});

test('every key a page uses has a text in both languages', () => {
  const { DICT } = loadI18n();
  for (const page of ['index.html', 'waitlist/confirm/index.html', 'waitlist/unsubscribe/index.html']) {
    const html = readFileSync(resolve(root, page), 'utf8');
    for (const [, key] of html.matchAll(/data-i18n="([^"]+)"/g)) {
      assert.ok(DICT.tr[key] && DICT.en[key], `${page} uses ${key}`);
    }
  }
});

test('the landing page names the live address once and its contact line in the page language', () => {
  const { DICT } = loadI18n();
  const html = readFileSync(resolve(root, 'index.html'), 'utf8');
  for (const locale of ['tr', 'en']) assert.doesNotMatch(DICT[locale]['status.note'], /parkio\.dev/, locale);
  assert.equal([...html.replaceAll('<wbr>', '').matchAll(/>app\.parkio\.dev\/explore</g)].length, 1);
  const contact = html.slice(html.indexOf('id="contact"'), html.indexOf('</section>', html.indexOf('id="contact"')));
  assert.ok(contact.includes('data-i18n="about.contact.linkedin">LinkedIn’de Parkio</'));
  assert.equal(DICT.en['about.contact.linkedin'], 'Parkio on LinkedIn');
});

test('the 404 page is Turkish first, with one English line, and needs no script', () => {
  const html = readFileSync(resolve(root, '404.html'), 'utf8');
  assert.match(html, /<html lang="tr">/);
  assert.match(html, /<title>Sayfa bulunamadı \| Parkio<\/title>/);
  assert.match(html, /<h1>Bu sayfa bulunamadı\.<\/h1>/);
  assert.equal([...html.matchAll(/ lang="en"/g)].length, 1);
  const map = html.indexOf('>Haritayı aç<');
  assert.ok(map > 0 && map < html.indexOf('<p lang="en">'));
  assert.doesNotMatch(html, /<script/);
});

test('every page loads the shared assets with one cache-buster, so a changed asset is never served stale', () => {
  const pages = ['index.html', '404.html', 'privacy/index.html', 'terms/index.html',
    'waitlist/confirm/index.html', 'waitlist/unsubscribe/index.html'];
  const tags = new Set();
  for (const page of pages) {
    const html = readFileSync(resolve(root, page), 'utf8');
    const refs = [...html.matchAll(/(?:href|src)="\/(styles\.css|i18n\.js|waitlist\.js)(\?v=([a-z0-9]+))?"/g)];
    assert.ok(refs.length > 0, `${page} loads no shared asset`);
    for (const ref of refs) {
      assert.ok(ref[3], `${page} loads ${ref[1]} without ?v=`);
      tags.add(ref[3]);
    }
  }
  assert.equal(tags.size, 1, `pages use different cache-busters: ${[...tags].join(', ')}`);
});

test('the English legal pages have an English title, description and header', () => {
  for (const page of ['privacy/index.html', 'terms/index.html']) {
    const html = readFileSync(resolve(root, page), 'utf8');
    assert.match(html, /<html lang="en">/, page);
    const top = html.slice(0, html.indexOf('</header>'));
    assert.ok(top.includes('<title>'), page);
    assert.doesNotMatch(top, /lang="tr"|[çğıöşüÇĞİÖŞÜ]/, `${page} starts with Turkish text`);
  }
});
