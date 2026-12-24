import { ActiveParkingSessionCard } from '@/components/parking/ActiveParkingSessionCard';
import { ParkHereStartControl } from '@/components/parking/ParkHereStartControl';
import { useActiveParkingSessionQuery } from '@/data/hooks/useParkingSessionQueries';
import { SessionQueryCacheSync } from '@/data/SessionQueryCacheSync';

/** The part of the map's card stack that a record and its end change, as MapPage shows it. */
export function ParkingCards({ placeOpen }: { placeOpen?: boolean }) {
  const { data: record } = useActiveParkingSessionQuery();
  return (
    <>
      <SessionQueryCacheSync />
      {record === undefined ? null : record?.status === 'ACTIVE' ? (
        <ActiveParkingSessionCard session={record} onFocusCar={() => undefined} />
      ) : (
        <ParkHereStartControl placeOpen={placeOpen} />
      )}
    </>
  );
}
