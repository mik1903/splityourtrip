import { readFileSync } from 'fs';
import { resolve } from 'path';
import { beforeEach, describe, expect, jest, test } from '@jest/globals';

const storageMap = new Map<string, string>();
const mockReverseGeocodeAsync = jest.fn<any>();
const mockGetForegroundPermissionsAsync = jest.fn<any>();
const mockRequestForegroundPermissionsAsync = jest.fn<any>();
const mockHasServicesEnabledAsync = jest.fn<any>();
const mockGetLastKnownPositionAsync = jest.fn<any>();
const mockGetCurrentPositionAsync = jest.fn<any>();

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('../src/lib/storage', () => ({
  AppStorage: {
    getItem: jest.fn(async (k: string) => storageMap.get(k) ?? null),
    setItem: jest.fn(async (k: string, v: string) => {
      storageMap.set(k, v);
    }),
  },
}));
jest.mock('expo-location', () => ({
  Accuracy: { Balanced: 3 },
  reverseGeocodeAsync: (...args: any[]) => mockReverseGeocodeAsync(...args),
  getForegroundPermissionsAsync: (...args: any[]) => mockGetForegroundPermissionsAsync(...args),
  requestForegroundPermissionsAsync: (...args: any[]) => mockRequestForegroundPermissionsAsync(...args),
  hasServicesEnabledAsync: (...args: any[]) => mockHasServicesEnabledAsync(...args),
  getLastKnownPositionAsync: (...args: any[]) => mockGetLastKnownPositionAsync(...args),
  getCurrentPositionAsync: (...args: any[]) => mockGetCurrentPositionAsync(...args),
}));

import {
  buildTripUsedLocations,
  cleanLocationParts,
  computeDistanceMeters,
  detectCurrentLocation,
  fetchNearbyPlaces,
  formatDistanceMeters,
  formatExpoAddress,
  getPlaceIconName,
  getRecentLocations,
  isPlusCodeOrNoise,
  parseNominatimItem,
  parsePhotonFeature,
  reverseGeocodeBest,
  saveRecentLocation,
  searchPlaces,
} from '../src/services/locationService';

describe('locationService formatting and filtering', () => {
  beforeEach(() => {
    storageMap.clear();
    jest.clearAllMocks();
  });

  test('filters Google Plus Codes, unnamed roads, and numeric plot noise', () => {
    expect(isPlusCodeOrNoise('7J4V+8XQ')).toBe(true);
    expect(isPlusCodeOrNoise('8FWH+X9 Mumbai')).toBe(true);
    expect(isPlusCodeOrNoise('Unnamed Road')).toBe(true);
    expect(isPlusCodeOrNoise('42')).toBe(true);
    expect(isPlusCodeOrNoise('Baga Beach')).toBe(false);

    expect(
      cleanLocationParts([
        '7J4V+8XQ',
        'Baga Beach',
        'Calangute',
        'calangute',
        'Unnamed Road',
        'Goa',
      ])
    ).toEqual(['Baga Beach', 'Calangute', 'Goa']);
  });

  test('formats Expo reverse geocoded addresses without duplicates or plus codes', () => {
    const formatted = formatExpoAddress(
      {
        name: '7J4V+8XQ',
        street: 'Linking Road',
        district: 'Bandra West',
        city: 'Mumbai',
        region: 'Maharashtra',
        country: 'India',
        formattedAddress: 'Linking Road, Bandra West, Mumbai, Maharashtra',
      },
      19.0607,
      72.8362
    );

    expect(formatted.title).toBe('Linking Road');
    expect(formatted.label).toBe('Linking Road, Bandra West, Mumbai');
    expect(formatted.subtitle).toBe('Bandra West, Mumbai, Maharashtra');
    expect(formatted.latitude).toBe(19.0607);
    expect(formatted.longitude).toBe(72.8362);
  });

  test('computes and formats distances accurately', () => {
    const meters = computeDistanceMeters(19.076, 72.8777, 19.077, 72.8777);
    expect(meters).toBeGreaterThan(90);
    expect(meters).toBeLessThan(130);
    expect(formatDistanceMeters(145)).toBe('150 m');
    expect(formatDistanceMeters(1450)).toBe('1.5 km');
    expect(formatDistanceMeters(null)).toBeNull();
  });

  test('parses Photon and Nominatim place results with distance bias', () => {
    const bias = { latitude: 19.06, longitude: 72.83 };
    const photon = parsePhotonFeature(
      {
        geometry: { coordinates: [72.831, 19.061] },
        properties: {
          name: 'Third Wave Coffee',
          street: '16th Road',
          district: 'Bandra West',
          city: 'Mumbai',
          state: 'Maharashtra',
          country: 'India',
          osm_value: 'cafe',
        },
      },
      bias
    );
    expect(photon).toMatchObject({
      title: 'Third Wave Coffee',
      label: 'Third Wave Coffee, 16th Road, Bandra West',
      placeType: 'cafe',
      source: 'search',
    });
    expect(photon?.distanceMeters).toBeGreaterThan(50);

    const nominatim = parseNominatimItem(
      {
        lat: '19.0615',
        lon: '72.832',
        name: 'Candies',
        type: 'restaurant',
        address: {
          amenity: 'Candies',
          suburb: 'Bandra West',
          city: 'Mumbai',
          state: 'Maharashtra',
          country: 'India',
        },
        display_name: 'Candies, Bandra West, Mumbai, Maharashtra, India',
      },
      bias
    );
    expect(nominatim).toMatchObject({
      title: 'Candies',
      label: 'Candies, Bandra West, Mumbai',
      placeType: 'restaurant',
    });
  });

  test('maps place types to semantic Ionicons names', () => {
    expect(getPlaceIconName('restaurant')).toBe('restaurant');
    expect(getPlaceIconName('cafe')).toBe('cafe');
    expect(getPlaceIconName('hotel')).toBe('bed');
    expect(getPlaceIconName('fuel')).toBe('car');
    expect(getPlaceIconName('supermarket')).toBe('bag-handle');
    expect(getPlaceIconName('unknown')).toBe('location');
  });
});

describe('locationService geocoding, search, and offline persistence', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    storageMap.clear();
    jest.clearAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  test('falls back to Nominatim/Photon when native reverse geocode fails or returns noise', async () => {
    mockReverseGeocodeAsync.mockRejectedValueOnce(new Error('Geocoder unavailable'));
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('nominatim.openstreetmap.org/reverse')) {
        return {
          ok: true,
          json: async () => ({
            lat: '15.5553',
            lon: '73.7517',
            name: "Britto's",
            type: 'restaurant',
            address: {
              amenity: "Britto's",
              suburb: 'Baga',
              city: 'Calangute',
              state: 'Goa',
              country: 'India',
            },
          }),
        } as any;
      }
      return { ok: true, json: async () => ({ features: [] }) } as any;
    }) as any;

    const result = await reverseGeocodeBest(15.5553, 73.7517);
    expect(result.primary.title).toBe("Britto's");
    expect(result.primary.label).toBe("Britto's, Baga, Calangute");
    expect(result.candidates.length).toBeGreaterThanOrEqual(2);
  });

  test('detectCurrentLocation requests permission and uses fast GPS + geocoding', async () => {
    mockGetForegroundPermissionsAsync.mockResolvedValueOnce({ status: 'undetermined' });
    mockRequestForegroundPermissionsAsync.mockResolvedValueOnce({ status: 'granted' });
    mockHasServicesEnabledAsync.mockResolvedValueOnce(true);
    mockGetLastKnownPositionAsync.mockResolvedValueOnce(null);
    mockGetCurrentPositionAsync.mockResolvedValueOnce({
      coords: { latitude: 18.5204, longitude: 73.8567 },
    });
    mockReverseGeocodeAsync.mockResolvedValueOnce([
      {
        name: 'FC Road',
        district: 'Shivajinagar',
        city: 'Pune',
        region: 'Maharashtra',
        country: 'India',
      },
    ]);
    global.fetch = jest.fn(async () => ({ ok: false })) as any;

    const res = await detectCurrentLocation({ requestPermission: true });
    expect(res.permission).toBe('granted');
    expect(res.primary?.title).toBe('FC Road');
    expect(res.coords).toEqual({ latitude: 18.5204, longitude: 73.8567 });
  });

  test('fetchNearbyPlaces and searchPlaces handle results and network errors safely', async () => {
    global.fetch = jest.fn(async (url: any) => {
      const u = String(url);
      if (u.includes('overpass-api.de')) {
        return {
          ok: true,
          json: async () => ({
            elements: [
              {
                lat: 19.0608,
                lon: 72.8364,
                tags: { name: 'Blue Tokai Coffee', amenity: 'cafe', 'addr:suburb': 'Bandra West' },
              },
              {
                lat: 19.062,
                lon: 72.838,
                tags: { name: 'Pali Bhavan', amenity: 'restaurant', 'addr:suburb': 'Bandra West' },
              },
            ],
          }),
        } as any;
      }
      if (u.includes('photon.komoot.io/api')) {
        return {
          ok: true,
          json: async () => ({
            features: [
              {
                geometry: { coordinates: [72.835, 19.06] },
                properties: { name: 'Taj Lands End', city: 'Mumbai', state: 'Maharashtra', osm_value: 'hotel' },
              },
            ],
          }),
        } as any;
      }
      return { ok: true, json: async () => [] } as any;
    }) as any;

    const nearby = await fetchNearbyPlaces(19.0607, 72.8362, 5);
    expect(nearby[0].title).toBe('Blue Tokai Coffee');
    expect(nearby[1].title).toBe('Pali Bhavan');

    const searched = await searchPlaces('Taj', { latitude: 19.0607, longitude: 72.8362 });
    expect(searched[0].title).toBe('Taj Lands End');

    // Offline resilience: never throws
    global.fetch = jest.fn(async () => {
      throw new Error('Network request failed');
    }) as any;
    expect(await fetchNearbyPlaces(19.06, 72.83)).toEqual([]);
    expect(await searchPlaces('Taj')).toEqual([]);
  });

  test('persists deduplicated recent locations and builds trip-used locations', async () => {
    await saveRecentLocation({
      label: 'Starbucks, Bandra West',
      title: 'Starbucks',
      subtitle: 'Bandra West',
      latitude: 19.06,
      longitude: 72.83,
      source: 'search',
    });
    await saveRecentLocation({
      label: 'Baga Beach, Goa',
      title: 'Baga Beach',
      subtitle: 'Goa',
      latitude: 15.55,
      longitude: 73.75,
      source: 'gps',
    });
    await saveRecentLocation({
      label: 'Starbucks, Bandra West',
      title: 'Starbucks',
      subtitle: 'Bandra West',
      latitude: 19.06,
      longitude: 72.83,
      source: 'search',
    });

    const recents = await getRecentLocations();
    expect(recents.map(r => r.label)).toEqual(['Starbucks, Bandra West', 'Baga Beach, Goa']);

    const tripPlaces = buildTripUsedLocations([
      { location: '19.0760, 72.8777', latitude: 19.076, longitude: 72.8777 },
      { location: 'Hotel Paradise, Manali', latitude: 32.24, longitude: 77.18 },
      { location: 'Hotel Paradise, Manali', latitude: 32.24, longitude: 77.18 },
    ]);
    expect(tripPlaces).toHaveLength(1);
    expect(tripPlaces[0].title).toBe('Hotel Paradise');
  });
});

describe('Personal (You) priority and always-on location UI invariants', () => {
  test('AddExpenseChoiceModal places Personal Expense (You) first above Group/Trip and Friend options', () => {
    const src = readFileSync(
      resolve(__dirname, '..', 'src/components/AddExpenseChoiceModal.tsx'),
      'utf8'
    );
    const personalIdx = src.indexOf('Personal Expense (You)');
    const tripIdx = src.indexOf('Add to a Group or Trip');
    const friendIdx = src.indexOf('Split with a Friend / Single User');
    expect(personalIdx).toBeGreaterThan(-1);
    expect(personalIdx).toBeLessThan(tripIdx);
    expect(tripIdx).toBeLessThan(friendIdx);
  });

  test('app/add-expense.tsx shows Personal Expense (You) on top above tabs', () => {
    const src = readFileSync(resolve(__dirname, '..', 'app/add-expense.tsx'), 'utf8');
    const personalIdx = src.indexOf('Personal Expense (You)');
    const tabsIdx = src.indexOf('Groups & trips');
    expect(personalIdx).toBeGreaterThan(-1);
    expect(personalIdx).toBeLessThan(tabsIdx);
  });

  test('app/trip/[id]/add.tsx enables location by default for new expenses and uses ExpenseLocationPicker', () => {
    const src = readFileSync(resolve(__dirname, '..', 'app/trip/[id]/add.tsx'), 'utf8');
    expect(src).toContain('useState(!expenseId || Boolean(existingExpense?.location))');
    expect(src).toContain('<ExpenseLocationPicker');
    expect(src).toContain('autoDetectOnMount={!expenseId}');
  });
});
