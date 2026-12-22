import type { ParkingSessionResponse } from '@parkio/types';
import { Icon } from '@parkio/ui';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router-dom';
import { formatElapsedFromStartedAt } from '@/lib/parkingSessionElapsed';
import { useNowTicker } from './useNowTicker';

/** The running parking record on every page but the map: how long, and the way back to the car (D-P18). */
export function ActiveParkingBar({ session }: { session: ParkingSessionResponse }) {
  const { t } = useTranslation('map');
  const now = useNowTicker(true);
  return (
    <Link
      to="/map"
      data-testid="active-parking-bar"
      className="mx-md mt-md flex shrink-0 items-center gap-sm rounded-2xl bg-primary/10 px-md py-sm text-label-md text-on-surface no-underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
    >
      <Icon name="directions_car" className="text-[20px] leading-none text-primary" filled />
      <span className="min-w-0 flex-1 tabular-nums">
        {t('parkingSession.elapsed', { duration: formatElapsedFromStartedAt(session.startedAt, now) })}
      </span>{' '}
      <span className="shrink-0 font-semibold text-primary">{t('parkingSession.findMyCar')}</span>
    </Link>
  );
}
