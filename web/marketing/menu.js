/**
 * The menu button of small screens. Without this script the button stays hidden; the sections
 * follow one another on the page either way.
 */
(function () {
  const button = document.querySelector('[data-menu-button]');
  const links = button && document.getElementById(button.getAttribute('aria-controls'));
  if (!links) return;

  function setOpen(open) {
    button.setAttribute('aria-expanded', open ? 'true' : 'false');
    links.classList.toggle('is-open', open);
  }

  const isOpen = () => button.getAttribute('aria-expanded') === 'true';

  button.addEventListener('click', () => setOpen(!isOpen()));
  links.addEventListener('click', (event) => {
    if (event.target.closest('a')) setOpen(false);
  });
  document.addEventListener('click', (event) => {
    if (!button.contains(event.target) && !links.contains(event.target)) setOpen(false);
  });
  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !isOpen()) return;
    setOpen(false);
    button.focus();
  });
  button.hidden = false;
})();
