import type { ParkioLocale } from '@parkio/types';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '@/auth/store';
import { BrandMark } from '@/components/brand/BrandMark';
import { useLocaleStore } from '@/i18n/localeStore';
import { useLinkLocale } from '@/i18n/useLinkLocale';
import { AuthHeroIllustration } from '@/pages/auth/AuthHeroIllustration';

/**
 * Stitch auth split (`DESIGN_SYSTEM.md` §2.7 "Auth split"): a centered elevated
 * card with a 50/50 hero/form split on desktop. The hero pane carries a bundled
 * illustration, the brand logo (top-left), a gradient scrim and a neutral product
 * statement (bottom-left).
 * On mobile the hero collapses to a short top banner
 * and the form becomes the primary focus. Ambient blurred blobs sit behind the
 * card per the spec's decoration vocabulary.
 */
export function AuthSplitLayout({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: ReactNode;
}) {
  // Signed in, the account's language is the source: a switch here would change only this
  // browser. A link's `?lang=` is stored only for a settled signed-out visitor (`useLinkLocale`).
  const signedIn = useAuthStore((s) => s.isAuthenticated);
  useLinkLocale();
  return (
    <main className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-md py-xl text-on-background">
      <div
        aria-hidden
        className="pointer-events-none absolute -left-32 -top-32 h-96 w-96 rounded-full bg-primary/5 blur-3xl"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute -bottom-40 -right-24 h-[28rem] w-[28rem] rounded-full bg-secondary/5 blur-3xl"
      />

      <div className="relative grid w-full max-w-[68.75rem] overflow-hidden rounded-2xl bg-surface-container-lowest shadow-deep md:min-h-[40rem] md:grid-cols-2">
        <AuthHero />

        <section className="flex min-w-0 items-center justify-center p-lg tight:p-md sm:p-xl">
          <div className="w-full max-w-md">
            {signedIn ? null : <LanguageSwitch />}
            <header className="mb-lg">
              <h1 className="m-0 text-headline-lg-mobile text-on-surface md:text-headline-lg">
                {title}
              </h1>
              <p className="m-0 mt-xs text-body-md text-on-surface-variant">{subtitle}</p>
            </header>
            {children}
          </div>
        </section>
      </div>
    </main>
  );
}

const LANGUAGES: ReadonlyArray<{ locale: ParkioLocale; name: string }> = [
  { locale: 'tr', name: 'Türkçe' },
  { locale: 'en', name: 'English' },
];

/**
 * A signed-out visitor's only way to pick the language. After sign-in the account's language
 * still wins (LocaleBootstrap). Each name is written in its own language.
 */
function LanguageSwitch() {
  const { t } = useTranslation('auth');
  const locale = useLocaleStore((s) => s.locale);
  const setLocale = useLocaleStore((s) => s.setLocale);
  return (
    <div role="group" aria-label={t('auth:layout.language')} className="mb-md flex flex-wrap justify-end gap-xs">
      {LANGUAGES.map((language) => (
        <button
          key={language.locale}
          type="button"
          lang={language.locale}
          aria-pressed={locale === language.locale}
          onClick={() => setLocale(language.locale)}
          className={
            locale === language.locale
              ? 'min-h-11 rounded-full bg-primary-container px-md text-label-md font-semibold text-on-primary-container'
              : 'min-h-11 rounded-full px-md text-label-md font-medium text-on-surface-variant hover:bg-surface-container focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40'
          }
        >
          {language.name}
        </button>
      ))}
    </div>
  );
}

/**
 * Full-height hero panel with brand lockup and a neutral glass information card. The
 * illustration is bundled, so the auth pages request no third-party image (CL-F39.2).
 */
function AuthHero() {
  const { t } = useTranslation(['auth', 'common']);

  return (
    <aside className="relative h-44 overflow-hidden tight:h-24 bg-gradient-to-br from-primary to-secondary md:h-auto">
      <AuthHeroIllustration className="absolute inset-0 h-full w-full text-on-primary" />

      <div
        aria-hidden
        className="absolute inset-0 bg-gradient-to-t from-inverse-surface/95 via-inverse-surface/40 to-primary/20"
      />

      <div className="absolute left-1/2 top-1/2 flex -translate-x-1/2 -translate-y-1/2 items-center gap-xs text-inverse-on-surface md:left-lg md:top-lg md:translate-x-0 md:translate-y-0">
        {/* The mark is as blue as the panel behind it. */}
        <BrandMark size={44} className="rounded-full bg-white p-sm" />
        <span className="text-headline-md font-bold">{t('common:brand', { defaultValue: 'Parkio' })}</span>
      </div>

      <div className="absolute inset-x-lg bottom-lg hidden md:block">
        <div className="glass-panel rounded-3xl p-lg shadow-deep">
          <p className="m-0 text-title-lg font-semibold text-on-surface">{t('auth:layout.tagline')}</p>
          <p className="m-0 mt-xs text-body-md text-on-surface-variant">{t('auth:layout.description')}</p>
        </div>
      </div>
    </aside>
  );
}
