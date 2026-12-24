/**
 * Waitlist client for parkio.dev marketing.
 * Modes (meta parkio-waitlist-mode):
 *   api         — POST to gateway (production launch). Ignores ?waitlistMock=1.
 *   unavailable — signup closed; no simulated success (production staged).
 *   mock        — local/test only; in-memory. Must be set explicitly via meta.
 */
(function (global) {
  const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const FULL_NAME_MAX = 100;
  // Letters (any script), marks, spaces, apostrophe, typographic apostrophe, hyphen, period.
  const FULL_NAME_RE = /^[\p{L}\p{M}][\p{L}\p{M} .'\-’]*$/u;

  function normalizeEmail(value) {
    return String(value || '')
      .trim()
      .toLowerCase();
  }

  function normalizeFullName(value) {
    const trimmed = String(value || '').trim();
    return trimmed.length === 0 ? '' : trimmed;
  }

  function isValidEmail(value) {
    const email = normalizeEmail(value);
    return email.length > 3 && email.length <= 254 && EMAIL_RE.test(email);
  }

  function isValidFullName(value) {
    const name = normalizeFullName(value);
    if (!name || name.length > FULL_NAME_MAX) return false;
    return FULL_NAME_RE.test(name);
  }

  function metaContent(name) {
    const meta = document.querySelector(`meta[name="${name}"]`);
    return meta && meta.content ? String(meta.content).trim() : '';
  }

  function detectMode() {
    const mode = metaContent('parkio-waitlist-mode') || 'api';
    if (mode === 'unavailable' || mode === 'hidden') return 'unavailable';
    if (mode === 'mock') return 'mock';
    // Production/api bundles must never honor ?waitlistMock=1.
    return 'api';
  }

  function apiBase() {
    return metaContent('parkio-waitlist-api') || 'https://api.parkio.dev/api/v1';
  }

  function currentLocale() {
    const docLang = document.documentElement && document.documentElement.lang;
    if (docLang === 'en' || docLang === 'tr') return docLang;
    if (global.ParkioI18n) return global.ParkioI18n.resolveLocale();
    return 'tr';
  }

  function tr(key) {
    if (global.ParkioI18n) return global.ParkioI18n.t(currentLocale(), key);
    return key;
  }

  const mockStore = new Set();

  // CL-F18: the id of the consent text the checkbox shows. The gateway records it with the row and
  // accepts only registered ids. A new wording gets a new id here and in the gateway's registry.
  const CONSENT_TEXT_VERSION = 'waitlist-consent-v1';

  function buildSubmitPayload({ fullName, email, locale }) {
    return {
      fullName,
      email,
      consentTimestamp: new Date().toISOString(),
      consent: true,
      consentTextVersion: CONSENT_TEXT_VERSION,
      source: 'parkio.dev-landing',
      locale,
    };
  }

  async function submitApi(payload) {
    const response = await fetch(`${apiBase()}/waitlist`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    if (response.status === 202) {
      return { ok: true, status: 'accepted' };
    }
    if (response.status === 429) {
      return { ok: false, code: 'RATE_LIMITED' };
    }
    if (response.status === 503) {
      const body = await response.json().catch(() => ({}));
      if (body && body.code === 'WAITLIST_ADMISSIONS_DISABLED') {
        return { ok: false, code: 'ADMISSIONS_DISABLED' };
      }
      // Only this code means the signup was saved and just the e-mail failed. Any other 503,
      // such as an outage in front of the API, saved nothing (CL-F19).
      if (body && body.code === 'WAITLIST_EMAIL_DELIVERY_FAILED') {
        return { ok: false, code: 'EMAIL_DELIVERY_FAILED' };
      }
      return { ok: false, code: 'SERVER_ERROR' };
    }
    if (response.status >= 400 && response.status < 500) {
      const body = await response.json().catch(() => ({}));
      if (body && body.code === 'WAITLIST_CONSENT_TIMESTAMP_INVALID') {
        return { ok: false, code: 'CONSENT_TIMESTAMP_INVALID' };
      }
      if (body && (body.code === 'WAITLIST_CONSENT_REQUIRED' || body.code === 'WAITLIST_CONSENT_VERSION_INVALID')) {
        return { ok: false, code: 'CONSENT_REQUIRED' };
      }
      if (body && body.code === 'WAITLIST_FULL_NAME_REQUIRED') {
        return { ok: false, code: 'FULL_NAME_REQUIRED' };
      }
      if (body && body.code === 'WAITLIST_FULL_NAME_INVALID') {
        return { ok: false, code: 'FULL_NAME_INVALID' };
      }
      return { ok: false, code: 'VALIDATION_ERROR' };
    }
    if (response.status >= 500) {
      return { ok: false, code: 'SERVER_ERROR' };
    }
    return { ok: false, code: 'NETWORK_ERROR' };
  }

  async function submitMock(payload) {
    // Isolated mock — session memory only. Local/test meta=mock only.
    mockStore.add(payload.email);
    await new Promise((r) => setTimeout(r, 120));
    return { ok: true, status: 'accepted', mock: true };
  }

  /**
   * Token pages: 400 means the link itself is invalid or expired (WAITLIST_TOKEN_INVALID, or a
   * malformed token), so retrying cannot help. A rate limit and anything else are distinct.
   */
  function tokenFailure(response) {
    if (response.status === 400) return { ok: false, code: 'WAITLIST_TOKEN_INVALID' };
    if (response.status === 429) return { ok: false, code: 'RATE_LIMITED' };
    return { ok: false, code: 'SERVER_ERROR' };
  }

  async function confirmApi(token) {
    const response = await fetch(`${apiBase()}/waitlist/confirm`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (response.status === 202) return { ok: true, status: 'confirmed' };
    return tokenFailure(response);
  }

  async function withdrawApi(token) {
    const response = await fetch(`${apiBase()}/waitlist/withdraw`, {
      method: 'POST',
      credentials: 'omit',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ token }),
    });
    if (response.status === 202) return { ok: true, status: 'withdrawn' };
    return tokenFailure(response);
  }

  async function confirmMock(token) {
    if (!token) return { ok: false, code: 'WAITLIST_TOKEN_INVALID' };
    return { ok: true, status: 'confirmed', mock: true };
  }

  async function withdrawMock(token) {
    if (!token) return { ok: false, code: 'WAITLIST_TOKEN_INVALID' };
    return { ok: true, status: 'withdrawn', mock: true };
  }

  /**
   * Store a semantic i18n key on the feedback node and render with the
   * currently active locale. Re-rendered on parkio:locale without refetch.
   * The node is a live region, so it stays in the page while it is empty.
   */
  function setFeedbackKey(el, key, kind) {
    if (!el) return;
    if (!key) {
      delete el.dataset.feedbackKey;
      el.textContent = '';
      el.dataset.kind = '';
      return;
    }
    el.dataset.feedbackKey = key;
    el.dataset.kind = kind || '';
    // Pages of an earlier upload, which a browser may have stored, start with a hidden line.
    el.hidden = false;
    el.textContent = tr(key);
  }

  function refreshFeedback(el) {
    if (!el || !el.dataset.feedbackKey) return;
    el.textContent = tr(el.dataset.feedbackKey);
  }

  function refreshFieldError(el) {
    if (!el.dataset.errorKey) return;
    el.textContent = tr(el.dataset.errorKey);
  }

  /**
   * A button that is really disabled drops the keyboard focus, so a busy one only says that it is
   * unavailable; the submit handlers ignore a second press.
   */
  function setBusy(button, busy, idleKey) {
    if (busy) {
      button.dataset.waitlistBusy = '1';
      button.setAttribute('aria-disabled', 'true');
      button.textContent = tr('waitlist.submitting');
      return;
    }
    delete button.dataset.waitlistBusy;
    button.removeAttribute('aria-disabled');
    button.textContent = tr(idleKey);
  }

  function refreshBusyButtons() {
    document.querySelectorAll('[data-waitlist-busy="1"]').forEach((btn) => {
      btn.textContent = tr('waitlist.submitting');
    });
  }

  function refreshLocalizedUi() {
    document.querySelectorAll('[data-waitlist-feedback]').forEach(refreshFeedback);
    document.querySelectorAll('[data-error-key]').forEach(refreshFieldError);
    const unavailable = document.querySelector('[data-waitlist-unavailable-note]');
    if (unavailable && !unavailable.hidden) {
      unavailable.textContent = tr('waitlist.unavailable');
    }
    refreshBusyButtons();
  }

  function submitFeedbackKey(result) {
    if (result && result.ok) return 'waitlist.success';
    switch (result && result.code) {
      case 'RATE_LIMITED':
        return 'waitlist.error.rate';
      case 'ADMISSIONS_DISABLED':
        return 'waitlist.unavailable';
      case 'EMAIL_DELIVERY_FAILED':
        return 'waitlist.error.delivery';
      case 'CONSENT_TIMESTAMP_INVALID':
        return 'waitlist.error.consentTime';
      case 'CONSENT_REQUIRED':
        return 'waitlist.error.consent';
      case 'FULL_NAME_REQUIRED':
        return 'waitlist.error.fullNameRequired';
      case 'FULL_NAME_INVALID':
        return 'waitlist.error.fullNameInvalid';
      case 'VALIDATION_ERROR':
        return 'waitlist.error.invalid';
      case 'SERVER_ERROR':
        return 'waitlist.error.generic';
      default:
        return 'waitlist.error.network';
    }
  }

  function tokenFeedbackKey(kind, result) {
    if (result && result.ok) {
      return kind === 'confirm' ? 'waitlist.page.confirm.success' : 'waitlist.page.withdraw.success';
    }
    switch (result && result.code) {
      case 'WAITLIST_TOKEN_INVALID':
        // No retry suggestion: the same link fails the same way every time.
        return kind === 'confirm' ? 'waitlist.page.confirm.invalid' : 'waitlist.page.withdraw.invalid';
      case 'RATE_LIMITED':
        return 'waitlist.error.rate';
      case 'SERVER_ERROR':
        return 'waitlist.page.token.serverError';
      default:
        return 'waitlist.error.network';
    }
  }

  function applyUnavailableUi(form) {
    if (!form) return;
    form.setAttribute('aria-disabled', 'true');
    form.dataset.waitlistUnavailable = '1';
    const inputs = form.querySelectorAll('input, button');
    inputs.forEach((el) => {
      el.disabled = true;
    });
    form.hidden = true;
    let notice = document.querySelector('[data-waitlist-unavailable-note]');
    if (!notice) {
      notice = document.createElement('p');
      notice.className = 'waitlist-unavailable';
      notice.setAttribute('data-waitlist-unavailable-note', '');
      notice.setAttribute('role', 'status');
      form.parentNode && form.parentNode.insertBefore(notice, form.nextSibling);
    }
    notice.hidden = false;
    notice.textContent = tr('waitlist.unavailable');
  }

  function clearFieldErrors(form) {
    form.querySelectorAll('[data-waitlist-full-name-error], [data-waitlist-email-error]').forEach((el) => {
      el.hidden = true;
      el.textContent = '';
      delete el.dataset.errorKey;
    });
    if (form.querySelector('#waitlist-full-name')) {
      form.querySelector('#waitlist-full-name').removeAttribute('aria-invalid');
    }
    if (form.querySelector('#waitlist-email')) {
      form.querySelector('#waitlist-email').removeAttribute('aria-invalid');
    }
  }

  function setFieldError(input, errorEl, key) {
    if (!errorEl) return;
    errorEl.dataset.errorKey = key;
    errorEl.textContent = tr(key);
    errorEl.hidden = false;
    if (input) {
      input.setAttribute('aria-invalid', 'true');
      input.focus();
    }
  }

  function bindForm(form) {
    if (!form) return;
    const fullNameInput = form.querySelector('#waitlist-full-name');
    const emailInput = form.querySelector('#waitlist-email');
    const consentInput = form.querySelector('#waitlist-consent');
    const submitBtn = form.querySelector('[type="submit"]');
    const feedback = form.querySelector('[data-waitlist-feedback]');
    const fullNameError = form.querySelector('[data-waitlist-full-name-error]');
    const emailError = form.querySelector('[data-waitlist-email-error]');
    const mockNote = form.querySelector('[data-waitlist-isolated-note]');
    const mode = detectMode();
    if (mockNote) {
      mockNote.hidden = mode !== 'mock';
    }
    if (mode === 'unavailable') {
      applyUnavailableUi(form);
      return;
    }

    // A field that is wrong says so itself; every other result stands in the feedback line.
    const fieldErrors = {
      'waitlist.error.fullNameRequired': [fullNameInput, fullNameError],
      'waitlist.error.fullNameInvalid': [fullNameInput, fullNameError],
      'waitlist.error.invalid': [emailInput, emailError],
    };

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (submitBtn.dataset.waitlistBusy === '1') return;
      setFeedbackKey(feedback, '', '');
      clearFieldErrors(form);
      const fullName = normalizeFullName(fullNameInput && fullNameInput.value);
      const email = normalizeEmail(emailInput && emailInput.value);
      if (!fullName) {
        setFieldError(fullNameInput, fullNameError, 'waitlist.error.fullNameRequired');
        return;
      }
      if (!isValidFullName(fullName)) {
        setFieldError(fullNameInput, fullNameError, 'waitlist.error.fullNameInvalid');
        return;
      }
      if (!isValidEmail(email)) {
        setFieldError(emailInput, emailError, 'waitlist.error.invalid');
        return;
      }
      if (!consentInput || !consentInput.checked) {
        setFeedbackKey(feedback, 'waitlist.error.consent', 'error');
        consentInput && consentInput.focus();
        return;
      }

      const payload = buildSubmitPayload({ fullName, email, locale: currentLocale() });

      setBusy(submitBtn, true);
      try {
        const result = mode === 'mock' ? await submitMock(payload) : await submitApi(payload);
        const key = submitFeedbackKey(result);
        if (fieldErrors[key]) {
          setFieldError(...fieldErrors[key], key);
        } else {
          setFeedbackKey(feedback, key, result.ok ? 'success' : 'error');
        }
        if (result.ok) form.reset();
      } catch (_) {
        setFeedbackKey(feedback, 'waitlist.error.network', 'error');
      } finally {
        setBusy(submitBtn, false, 'waitlist.submit');
      }
    });
    // The page starts with the button switched off: nobody would answer a press before this point.
    submitBtn.disabled = false;
  }

  function bindTokenAction(form, kind) {
    if (!form) return;
    const feedback = form.querySelector('[data-waitlist-feedback]');
    const button = form.querySelector('[type="submit"]');
    const params = new URLSearchParams(global.location.search);
    const token = params.get('token') || '';
    const mode = detectMode();
    const idleKey = kind === 'confirm' ? 'waitlist.page.confirm.cta' : 'waitlist.page.withdraw.cta';
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (button.dataset.waitlistBusy === '1') return;
      if (!token) {
        setFeedbackKey(feedback, tokenFeedbackKey(kind, { ok: false, code: 'WAITLIST_TOKEN_INVALID' }), 'error');
        return;
      }
      setBusy(button, true);
      try {
        let result;
        if (kind === 'confirm') {
          result = mode === 'mock' ? await confirmMock(token) : await confirmApi(token);
        } else {
          result = mode === 'mock' ? await withdrawMock(token) : await withdrawApi(token);
        }
        const key = tokenFeedbackKey(kind, result);
        setFeedbackKey(feedback, key, result.ok ? 'success' : 'error');
      } catch (_) {
        setFeedbackKey(feedback, 'waitlist.error.network', 'error');
      } finally {
        setBusy(button, false, idleKey);
      }
    });
    button.disabled = false;
  }

  function init() {
    bindForm(document.getElementById('waitlist-form'));
    bindTokenAction(document.getElementById('waitlist-confirm-form'), 'confirm');
    bindTokenAction(document.getElementById('waitlist-withdraw-form'), 'withdraw');
    if (!global.__parkioWaitlistLocaleBound) {
      global.__parkioWaitlistLocaleBound = true;
      document.addEventListener('parkio:locale', refreshLocalizedUi);
    }
  }

  global.ParkioWaitlist = {
    isValidEmail,
    normalizeEmail,
    detectMode,
    currentLocale,
    buildSubmitPayload,
    CONSENT_TEXT_VERSION,
    submitApi,
    submitMock,
    confirmApi,
    withdrawApi,
    init,
    setFeedbackKey,
    refreshLocalizedUi,
    submitFeedbackKey,
    tokenFeedbackKey,
    _mockStore: mockStore,
  };
})(typeof window !== 'undefined' ? window : globalThis);

if (typeof document !== 'undefined') {
  document.addEventListener('DOMContentLoaded', () => {
    if (window.ParkioI18n) window.ParkioI18n.init();
    if (window.ParkioWaitlist) window.ParkioWaitlist.init();
  });
}
