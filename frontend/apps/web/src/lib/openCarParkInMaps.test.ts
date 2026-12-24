import { describe, expect, it, vi } from 'vitest';
import * as openMaps from '@/components/parking/openParkingMaps';
import i18n from '@/i18n';
import * as toast from '@/lib/toast';
import * as telemetry from '@/services/spaTelemetry';
import { openCarParkInMaps } from './openCarParkInMaps';

describe('openCarParkInMaps', () => {
  it.each([
    [true, []],
    [false, [["Couldn't open maps. Try again."]]],
  ])('counts the press, and says so when no map opens: opened %s', (opened, said) => {
    vi.spyOn(openMaps, 'openParkingLocationInMaps').mockReturnValue(opened);
    const count = vi.spyOn(telemetry, 'trackNavigationStarted').mockImplementation(() => undefined);
    const say = vi.spyOn(toast, 'showError').mockImplementation(() => undefined);

    openCarParkInMaps({ latitude: 38.4237, longitude: 27.1428 }, i18n.getFixedT('en', 'map'));

    expect(count).toHaveBeenCalledExactlyOnceWith('MUNICIPAL_FACILITY');
    expect(say.mock.calls).toEqual(said);
  });
});
