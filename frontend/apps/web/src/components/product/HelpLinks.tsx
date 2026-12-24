import { SUPPORT_CONTACT_EMAIL } from '@parkio/types';
import { useTranslation } from 'react-i18next';

const LINK_CLASSES = 'font-semibold text-primary hover:underline';

/** Where to write to, and the two documents, which parkio.dev publishes in English only (#811). */
export function HelpLinks() {
  const { t } = useTranslation(['common', 'auth']);
  return (
    <div className="text-body-md text-on-surface-variant">
      <p className="m-0">
        {t('common:help.contact')}{' '}
        <a href={`mailto:${SUPPORT_CONTACT_EMAIL}`} className={`break-words ${LINK_CLASSES}`}>
          {SUPPORT_CONTACT_EMAIL}
        </a>
      </p>
      <p className="m-0 mt-sm flex flex-wrap gap-x-md">
        <a
          href="https://parkio.dev/terms/"
          hrefLang="en"
          target="_blank"
          rel="noopener noreferrer"
          className={`py-1.5 ${LINK_CLASSES}`}
        >
          {t('auth:register.terms')}
        </a>
        <a
          href="https://parkio.dev/privacy/"
          hrefLang="en"
          target="_blank"
          rel="noopener noreferrer"
          className={`py-1.5 ${LINK_CLASSES}`}
        >
          {t('auth:register.privacy')}
        </a>
      </p>
      <p className="m-0 text-label-sm">{t('auth:register.legalEnglishOnly')}</p>
    </div>
  );
}
