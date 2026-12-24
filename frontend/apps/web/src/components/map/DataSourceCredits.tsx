import { useTranslation } from 'react-i18next';

/** The three sources of the car park data, with the page of the licence that each one is published under. */
const LICENCES = [
  ['izmir', 'https://acikveri.bizizmir.com/tr/license'],
  ['istanbul', 'https://data.ibb.gov.tr/license'],
  ['openStreetMap', 'https://www.openstreetmap.org/copyright'],
] as const;

/** The credits that these licences ask for, behind the source line of a car park. */
export function DataSourceCredits() {
  const { t } = useTranslation('map');
  return (
    <details className="text-label-sm text-on-surface-variant">
      <summary className="cursor-pointer py-1.5 font-semibold text-primary">{t('municipal.credits.title')}</summary>
      <ul className="m-0 list-none p-0">
        {LICENCES.map(([source, href]) => (
          <li key={source}>
            <a
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block py-1.5 font-semibold text-primary hover:underline"
            >
              {t(`municipal.credits.${source}`)}
            </a>
          </li>
        ))}
      </ul>
      <p className="m-0">{t('municipal.credits.note')}</p>
    </details>
  );
}
