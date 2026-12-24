import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const root = dirname(fileURLToPath(import.meta.url));
const scripts = ['i18n.js', 'waitlist.js'].map((file) => readFileSync(resolve(root, file), 'utf8')).join('\n');

/** The waiting-list form of the landing page (or another form by its id), as far as waitlist.js touches it. */
function openForm({ id = 'waitlist-form', fullName = '', email = '', consent = true, answer = { status: 202 }, hiddenLine = false } = {}) {
  const page = { requests: 0, focused: null, everDisabled: false };
  const element = (extra = {}) => {
    const attributes = {};
    // With the descriptors: a spread would read a getter once and lose the setter.
    return Object.defineProperties({
      textContent: '',
      hidden: true,
      dataset: {},
      attributes,
      setAttribute: (name, value) => { attributes[name] = value; },
      removeAttribute: (name) => { delete attributes[name]; },
      focus() { page.focused = this; },
    }, Object.getOwnPropertyDescriptors(extra));
  };
  const parts = {
    '#waitlist-full-name': element({ value: fullName }),
    '#waitlist-email': element({ value: email }),
    '#waitlist-consent': element({ checked: consent }),
    '[data-waitlist-feedback]': element({ hidden: hiddenLine }),
    '[data-waitlist-full-name-error]': element(),
    '[data-waitlist-email-error]': element(),
    // Switched off, as in the pages.
    '[type="submit"]': element({
      off: true,
      get disabled() { return this.off; },
      set disabled(value) { this.off = value; page.everDisabled ||= value; },
    }),
  };
  const all = {
    '[data-waitlist-feedback]': () => [parts['[data-waitlist-feedback]']],
    '[data-waitlist-full-name-error], [data-waitlist-email-error]': () =>
      [parts['[data-waitlist-full-name-error]'], parts['[data-waitlist-email-error]']],
    '[data-error-key]': () => Object.values(parts).filter((part) => part.dataset.errorKey),
    '[data-waitlist-busy="1"]': () => Object.values(parts).filter((part) => part.dataset.waitlistBusy === '1'),
  };
  const listeners = {};
  const form = {
    querySelector: (selector) => parts[selector] ?? null,
    querySelectorAll: (selector) => all[selector]?.() ?? [],
    addEventListener: (type, listener) => { listeners[type] = listener; },
    reset() {},
  };
  const documentListeners = {};
  const sandbox = {
    document: {
      documentElement: { lang: 'tr', dataset: {} },
      querySelector: (selector) => (selector.includes('parkio-waitlist-mode') ? { content: 'api' } : null),
      querySelectorAll: (selector) => all[selector]?.() ?? [],
      getElementById: (wanted) => (wanted === id ? form : null),
      addEventListener: (type, listener) => { (documentListeners[type] ??= []).push(listener); },
      dispatchEvent: (event) => { (documentListeners[event.type] ?? []).forEach((listener) => listener(event)); },
    },
    location: { search: '' },
    URLSearchParams,
    setTimeout,
    fetch: async () => {
      page.requests += 1;
      await page.held;
      return { status: answer.status, json: async () => ({ code: answer.code }) };
    },
    CustomEvent: class { constructor(type, init = {}) { this.type = type; this.detail = init.detail; } },
    localStorage: { getItem: () => null, setItem() {} },
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.runInNewContext(scripts, sandbox);
  sandbox.ParkioI18n.applyLocale('tr');
  sandbox.ParkioWaitlist.init();
  return Object.assign(page, {
    parts,
    texts: sandbox.ParkioI18n.DICT,
    speak: (locale) => sandbox.ParkioI18n.applyLocale(locale),
    send: () => listeners.submit({ preventDefault() {} }),
    /** Everything the form tells the reader at this moment. */
    said: () => Object.values(parts).filter((part) => part !== parts['[type="submit"]']).map((part) => part.textContent).filter(Boolean),
  });
}

for (const id of ['waitlist-form', 'waitlist-confirm-form', 'waitlist-withdraw-form']) {
  test(`the script switches the button of ${id} on`, () => {
    assert.equal(openForm({ id }).parts['[type="submit"]'].disabled, false);
  });
}

const MISTAKES = [
  ['an empty name', {}, 'waitlist.error.fullNameRequired', '#waitlist-full-name'],
  ['a name with a digit', { fullName: 'Ayşe 1' }, 'waitlist.error.fullNameInvalid', '#waitlist-full-name'],
  ['no e-mail address', { fullName: 'Ayşe Yılmaz' }, 'waitlist.error.invalid', '#waitlist-email'],
  ['an address the server refuses', { fullName: 'Ayşe Yılmaz', email: 'a@example.com', answer: { status: 400, code: 'VALIDATION_ERROR' } },
    'waitlist.error.invalid', '#waitlist-email'],
  ['a name the server refuses', { fullName: 'Ayşe Yılmaz', email: 'a@example.com', answer: { status: 400, code: 'WAITLIST_FULL_NAME_INVALID' } },
    'waitlist.error.fullNameInvalid', '#waitlist-full-name'],
];

for (const [name, input, key, field] of MISTAKES) {
  test(`${name} is told once, at its field, and follows the language`, async () => {
    const form = openForm(input);
    await form.send();
    assert.deepEqual(form.said(), [form.texts.tr[key]]);
    assert.equal(form.focused, form.parts[field]);
    assert.equal(form.parts[field].attributes['aria-invalid'], 'true');

    form.speak('en');
    assert.deepEqual(form.said(), [form.texts.en[key]]);
  });
}

test('a corrected field says nothing any more, in no language', async () => {
  const form = openForm();
  await form.send();
  form.parts['#waitlist-full-name'].value = 'Ayşe Yılmaz';
  form.parts['#waitlist-email'].value = 'a@example.com';
  await form.send();
  assert.deepEqual(form.said(), [form.texts.tr['waitlist.success']]);
  assert.equal(form.parts['#waitlist-full-name'].attributes['aria-invalid'], undefined);
  form.speak('en');
  assert.deepEqual(form.said(), [form.texts.en['waitlist.success']]);
});

test('the status line of a page from an earlier upload shows its message too', async () => {
  const form = openForm({ fullName: 'Ayşe Yılmaz', email: 'a@example.com', hiddenLine: true });
  await form.send();
  assert.deepEqual(form.said(), [form.texts.tr['waitlist.success']]);
  assert.equal(form.parts['[data-waitlist-feedback]'].hidden, false);
});

for (const [name, answer] of [['success', { status: 202 }], ['refusal', { status: 503 }]]) {
  test(`the button keeps the keyboard focus while it sends, and one press sends once (${name})`, async () => {
    const form = openForm({ fullName: 'Ayşe Yılmaz', email: 'a@example.com', answer });
    let release;
    form.held = new Promise((done) => { release = done; });
    const button = form.parts['[type="submit"]'];

    const first = form.send();
    assert.equal(button.attributes['aria-disabled'], 'true');
    await form.send();
    release();
    await first;

    assert.equal(form.requests, 1);
    assert.equal(form.everDisabled, false, 'a disabled button drops the focus');
    assert.equal(button.attributes['aria-disabled'], undefined);
    assert.equal(button.textContent, form.texts.tr['waitlist.submit']);
  });
}
