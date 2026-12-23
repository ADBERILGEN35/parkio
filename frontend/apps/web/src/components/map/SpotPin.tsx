import { useTranslation } from 'react-i18next';

/** The one place a small map shows, with the look of a community spot on the big map. */
export function SpotPin() {
  const { t } = useTranslation('map');
  return (
    <div
      role="img"
      aria-label={t('maplibre.markerTitle')}
      className="flex h-10 w-10 items-center justify-center rounded-full border-2 border-white bg-surface-container-lowest shadow-lg"
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-[0.75rem] font-black text-on-primary shadow-sm">
        P
      </span>
    </div>
  );
}
