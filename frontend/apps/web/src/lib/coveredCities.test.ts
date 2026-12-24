import { describe, expect, it } from 'vitest';
import { outsideCoveredCities } from './coveredCities';

describe('outsideCoveredCities', () => {
  it.each([
    ['the middle of İzmir', 38.4237, 27.1428],
    ['Çeşme, at the edge of the province', 38.3228, 26.3064],
    ['Bergama', 39.1206, 27.1772],
    ['Beydağ, the town of the province that lies farthest out', 38.085, 28.2086],
    ['Kadıköy', 40.9903, 29.0275],
    ['Silivri', 41.0736, 28.2468],
  ])('is false in %s', (_, lat, lng) => {
    expect(outsideCoveredCities({ lat, lng })).toBe(false);
  });

  it.each([
    ['Ankara', 39.9334, 32.8597],
    ['Bursa', 40.1885, 29.061],
    ['Antalya', 36.8969, 30.7133],
    ['Bodrum', 37.0344, 27.4305],
    ['Ayvalık, beyond the northern end of the province', 39.3191, 26.6954],
  ])('is true in %s', (_, lat, lng) => {
    expect(outsideCoveredCities({ lat, lng })).toBe(true);
  });
});
