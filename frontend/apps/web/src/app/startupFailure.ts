const BLOCK_STYLE =
  'display:flex;min-height:100vh;flex-direction:column;align-items:center;justify-content:center;gap:16px;padding:24px;text-align:center;font-family:system-ui,sans-serif';
const BUTTON_STYLE =
  'min-height:44px;padding:0 24px;border:0;border-radius:9999px;background:#0050CB;color:#fff;font:inherit;cursor:pointer';

/**
 * What the visitor sees when the app could not start: a startup file that did not arrive, say.
 * Plain DOM, its own styles and both languages, since the stylesheet, the translations and the
 * app's error screen are among the things that may be missing.
 */
export function renderStartupFailure(container: HTMLElement): void {
  const block = document.createElement('div');
  block.setAttribute('role', 'alert');
  block.style.cssText = BLOCK_STYLE;

  for (const [lang, text] of [
    ['tr', 'Parkio açılamadı. Bağlantınızı kontrol edip sayfayı yeniden yükleyin.'],
    ['en', 'Parkio could not start. Check your connection and reload the page.'],
  ] as const) {
    const line = document.createElement('p');
    line.lang = lang;
    line.textContent = text;
    line.style.margin = '0';
    block.append(line);
  }

  const reload = document.createElement('button');
  reload.type = 'button';
  reload.textContent = 'Yeniden yükle / Reload';
  reload.style.cssText = BUTTON_STYLE;
  reload.addEventListener('click', () => window.location.reload());
  block.append(reload);

  container.replaceChildren(block);
}
