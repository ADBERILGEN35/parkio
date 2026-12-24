import { Icon } from '@parkio/ui';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { HelpLinks } from './HelpLinks';

/** Help and contact behind one button, for a page whose visitor has no profile to find them in. */
export function HelpMenu() {
  const { t } = useTranslation('common');
  const menuRef = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    // Its panel lies over the page, so it goes as soon as the visitor turns to something else.
    const closeFromOutside = ({ target }: Event) => {
      const menu = menuRef.current;
      if (menu?.open && !menu.contains(target as Node)) menu.open = false;
    };
    document.addEventListener('pointerdown', closeFromOutside, true);
    document.addEventListener('focusin', closeFromOutside);
    return () => {
      document.removeEventListener('pointerdown', closeFromOutside, true);
      document.removeEventListener('focusin', closeFromOutside);
    };
  }, []);

  return (
    <details
      ref={menuRef}
      // On a phone the panel is as wide as the window, so it hangs from the header instead of the button.
      className="md:relative"
      onKeyDown={({ key, currentTarget }) => {
        if (key !== 'Escape' || !currentTarget.open) return;
        currentTarget.open = false;
        currentTarget.querySelector('summary')?.focus();
      }}
    >
      <summary className="flex min-h-11 min-w-11 tight:min-h-touch tight:min-w-touch cursor-pointer list-none items-center justify-center gap-xs rounded-full px-sm tight:px-0 text-label-md font-semibold text-primary marker:content-none hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary">
        <Icon name="help" className="text-[1.25rem] leading-none" />
        <span className="sr-only md:not-sr-only">{t('help.title')}</span>
      </summary>
      <div className="absolute right-md top-full mt-xs w-[min(22rem,calc(100vw-32px))] md:right-0 rounded-2xl border border-outline-variant/25 bg-surface-container-lowest p-md shadow-deep">
        <HelpLinks />
      </div>
    </details>
  );
}
