import { searchAreaThresholdMeters, visibleWidthMeters } from '../searchAreaThreshold';

describe('search this area threshold', () => {
  it('measures the visible width from latitude, zoom and pixels', () => {
    // Equator, zoom 0, 512 px: the whole world.
    expect(visibleWidthMeters(0, 0, 512)).toBeCloseTo(40_075_016.686, 0);
    // Half as wide one zoom step in.
    expect(visibleWidthMeters(38.42, 13, 400)).toBeCloseTo(visibleWidthMeters(38.42, 12, 400) / 2, 6);
  });

  it('keeps 250 m at street zoom and grows with the view at city zoom', () => {
    expect(searchAreaThresholdMeters(38.42, 16, 393)).toBe(250);
    const cityZoom = searchAreaThresholdMeters(38.42, 12, 393);
    expect(cityZoom).toBeCloseTo(0.15 * visibleWidthMeters(38.42, 12, 393), 6);
    expect(cityZoom).toBeGreaterThan(800);
  });

  it('uses 250 m while the zoom is unknown', () => {
    expect(searchAreaThresholdMeters(38.42, null, 393)).toBe(250);
  });
});
