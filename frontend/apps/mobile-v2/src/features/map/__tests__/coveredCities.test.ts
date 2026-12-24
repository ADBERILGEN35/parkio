import type { LatLng } from '@parkio/geo';
import { isFarFromCoveredCities } from '../coveredCities';

describe('isFarFromCoveredCities', () => {
  it.each<[string, LatLng]>([
    ['Ankara', { lat: 39.9334, lng: 32.8597 }],
    ['Antalya', { lat: 36.8969, lng: 30.7133 }],
    ['Bursa', { lat: 40.1885, lng: 29.061 }],
    ['Trabzon', { lat: 41.0027, lng: 39.7168 }],
  ])('%s has no car park data near', (_name, place) => {
    expect(isFarFromCoveredCities(place)).toBe(true);
  });

  it.each<[string, LatLng]>([
    ['Konak', { lat: 38.4192, lng: 27.1287 }],
    ['Bergama', { lat: 39.1214, lng: 27.1799 }],
    ['Çeşme', { lat: 38.3226, lng: 26.3064 }],
    ['Kiraz', { lat: 38.2306, lng: 28.2064 }],
    ['Kadıköy', { lat: 40.9917, lng: 29.027 }],
    ['Silivri', { lat: 41.0735, lng: 28.2464 }],
  ])('%s lies in a covered city', (_name, place) => {
    expect(isFarFromCoveredCities(place)).toBe(false);
  });
});
