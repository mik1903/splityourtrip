import { Platform } from 'react-native';
import * as Location from 'expo-location';
import { AppStorage } from '../lib/storage';
import type { Expense } from '../types/database';

export type LocationSource = 'gps' | 'nearby' | 'search' | 'recent' | 'manual' | 'map';

export interface LocationSelection {
  /** Clean concise display label persisted to expense.location */
  label: string;
  /** Primary venue, landmark, street, or area name */
  title: string;
  /** Secondary area, city, state/region, or country */
  subtitle: string;
  latitude: number | null;
  longitude: number | null;
  city?: string | null;
  region?: string | null;
  country?: string | null;
  postalCode?: string | null;
  placeType?: string | null;
  distanceMeters?: number | null;
  source: LocationSource;
}

export type LocationPermissionState = 'granted' | 'denied' | 'undetermined' | 'services_off';

export interface CurrentLocationResult {
  permission: LocationPermissionState;
  primary: LocationSelection | null;
  candidates: LocationSelection[];
  coords: { latitude: number; longitude: number } | null;
  error?: string;
}

const RECENT_LOCATIONS_KEY = '@splityourtrip_recent_locations_v1';
const MAX_RECENT_LOCATIONS = 12;

const PLUS_CODE_REGEX = /^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,4}(?:\s|$)/i;
const PURE_COORDS_REGEX = /^-?\d+(?:\.\d+)?\s*,\s*-?\d+(?:\.\d+)?$/;

export function isPlusCodeOrNoise(value?: string | null): boolean {
  if (!value) return true;
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (PLUS_CODE_REGEX.test(trimmed)) return true;
  if (/^(unnamed road|unnamed|unknown|null|undefined)$/i.test(trimmed)) return true;
  // Pure numeric house/plot number alone is not helpful as a primary title
  if (/^\d+[a-z]?$/i.test(trimmed)) return true;
  return false;
}

export function cleanLocationParts(parts: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];

  for (const raw of parts) {
    if (!raw) continue;
    const trimmed = raw.trim().replace(/\s+/g, ' ');
    if (!trimmed || isPlusCodeOrNoise(trimmed)) continue;

    // Strip any embedded leading plus code like "7J4V+8XQ, MG Road"
    const withoutPlus = trimmed.replace(/^[23456789CFGHJMPQRVWX]{4,8}\+[23456789CFGHJMPQRVWX]{2,4}[,\s]*/i, '').trim();
    if (!withoutPlus || isPlusCodeOrNoise(withoutPlus)) continue;

    const key = withoutPlus.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(withoutPlus);
  }

  return cleaned;
}

export function computeDistanceMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return Math.round(R * c);
}

export function formatDistanceMeters(meters?: number | null): string | null {
  if (meters === null || meters === undefined || !Number.isFinite(meters) || meters < 0) {
    return null;
  }
  if (meters < 1000) {
    return `${Math.max(10, Math.round(meters / 10) * 10)} m`;
  }
  if (meters < 10000) {
    return `${(Math.round((meters / 1000) * 10) / 10).toFixed(1)} km`;
  }
  return `${Math.round(meters / 1000)} km`;
}

function withTimeout<T>(promise: Promise<T>, ms: number, fallbackMessage = 'Timed out'): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(fallbackMessage)), ms);
    promise
      .then(val => {
        clearTimeout(timer);
        resolve(val);
      })
      .catch(err => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

async function fetchJsonWithTimeout(url: string, ms = 4500, headers?: Record<string, string>): Promise<any> {
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = setTimeout(() => {
    try {
      controller?.abort();
    } catch {}
  }, ms);

  try {
    const res = await fetch(url, {
      signal: controller?.signal,
      headers: {
        Accept: 'application/json',
        ...(headers || {}),
      },
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export function formatExpoAddress(
  item: Partial<Location.LocationGeocodedAddress>,
  lat: number,
  lng: number
): LocationSelection {
  const streetLine =
    item.streetNumber && item.street && !isPlusCodeOrNoise(item.street)
      ? `${item.streetNumber} ${item.street}`.trim()
      : item.street;

  const formattedSegments =
    typeof item.formattedAddress === 'string'
      ? cleanLocationParts(item.formattedAddress.split(','))
      : [];

  const primaryParts = cleanLocationParts([
    item.name && !isPlusCodeOrNoise(item.name) ? item.name : null,
    streetLine,
    item.district,
    item.subregion,
    item.city,
  ]);

  const fallbackParts = primaryParts.length > 0 ? primaryParts : formattedSegments;
  const areaParts = cleanLocationParts([
    item.district,
    item.city || item.subregion,
    item.region,
    item.country,
  ]);

  const title = fallbackParts[0] || areaParts[0] || `${lat.toFixed(4)}, ${lng.toFixed(4)}`;
  const subtitleParts = cleanLocationParts([
    ...fallbackParts.slice(1),
    ...areaParts,
  ]).filter(p => p.toLowerCase() !== title.toLowerCase());

  const subtitle = subtitleParts.slice(0, 3).join(', ');
  const labelParts = cleanLocationParts([title, subtitleParts[0], subtitleParts[1]]);
  const label = labelParts.slice(0, 3).join(', ') || title;

  return {
    label,
    title,
    subtitle,
    latitude: lat,
    longitude: lng,
    city: item.city || item.subregion || null,
    region: item.region || null,
    country: item.country || null,
    postalCode: item.postalCode || null,
    placeType: 'locality',
    distanceMeters: 0,
    source: 'gps',
  };
}

export function parseNominatimItem(
  item: any,
  biasCoords?: { latitude: number; longitude: number } | null,
  source: LocationSource = 'search'
): LocationSelection | null {
  if (!item) return null;
  const lat = Number(item.lat);
  const lng = Number(item.lon);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  const addr = item.address || {};
  const specificVenue =
    item.name ||
    addr.amenity ||
    addr.shop ||
    addr.tourism ||
    addr.restaurant ||
    addr.cafe ||
    addr.hotel ||
    addr.building ||
    addr.leisure ||
    addr.road;

  const neighbourhood =
    addr.neighbourhood ||
    addr.suburb ||
    addr.residential ||
    addr.quarter ||
    addr.city_district ||
    addr.town ||
    addr.village;

  const city = addr.city || addr.town || addr.village || addr.municipality || addr.state_district;
  const region = addr.state || addr.region;
  const country = addr.country;

  const displaySegments =
    typeof item.display_name === 'string'
      ? cleanLocationParts(item.display_name.split(','))
      : [];

  const titleCandidates = cleanLocationParts([
    specificVenue,
    neighbourhood,
    city,
    displaySegments[0],
  ]);

  const title = titleCandidates[0] || displaySegments[0] || null;
  if (!title || PURE_COORDS_REGEX.test(title)) return null;

  const subParts = cleanLocationParts([
    neighbourhood,
    city,
    region,
    country,
    ...displaySegments.slice(1),
  ]).filter(p => p.toLowerCase() !== title.toLowerCase());

  const subtitle = subParts.slice(0, 3).join(', ');
  const label = cleanLocationParts([title, subParts[0], subParts[1]]).join(', ') || title;

  const distanceMeters =
    hasCoords && biasCoords
      ? computeDistanceMeters(biasCoords.latitude, biasCoords.longitude, lat, lng)
      : null;

  return {
    label,
    title,
    subtitle,
    latitude: hasCoords ? lat : null,
    longitude: hasCoords ? lng : null,
    city: city || null,
    region: region || null,
    country: country || null,
    postalCode: addr.postcode || null,
    placeType: item.type || item.category || item.class || null,
    distanceMeters,
    source,
  };
}

export function parsePhotonFeature(
  feature: any,
  biasCoords?: { latitude: number; longitude: number } | null,
  source: LocationSource = 'search'
): LocationSelection | null {
  const props = feature?.properties;
  const coords = feature?.geometry?.coordinates;
  if (!props) return null;

  const lng = Array.isArray(coords) ? Number(coords[0]) : NaN;
  const lat = Array.isArray(coords) ? Number(coords[1]) : NaN;
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);

  const streetFull =
    props.housenumber && props.street
      ? `${props.housenumber} ${props.street}`
      : props.street;

  const titleParts = cleanLocationParts([
    props.name,
    streetFull,
    props.district || props.locality,
    props.city,
  ]);
  const title = titleParts[0];
  if (!title || PURE_COORDS_REGEX.test(title)) return null;

  const subParts = cleanLocationParts([
    props.name && streetFull && props.name !== streetFull ? streetFull : null,
    props.district || props.locality,
    props.city || props.county,
    props.state,
    props.country,
  ]).filter(p => p.toLowerCase() !== title.toLowerCase());

  const subtitle = subParts.slice(0, 3).join(', ');
  const label = cleanLocationParts([title, subParts[0], subParts[1]]).join(', ') || title;

  const distanceMeters =
    hasCoords && biasCoords
      ? computeDistanceMeters(biasCoords.latitude, biasCoords.longitude, lat, lng)
      : null;

  return {
    label,
    title,
    subtitle,
    latitude: hasCoords ? lat : null,
    longitude: hasCoords ? lng : null,
    city: props.city || props.locality || null,
    region: props.state || null,
    country: props.country || null,
    postalCode: props.postcode || null,
    placeType: props.osm_value || props.osm_key || props.type || null,
    distanceMeters,
    source,
  };
}

function buildGranularityCandidates(
  base: LocationSelection | null,
  lat: number,
  lng: number
): LocationSelection[] {
  if (!base) return [];
  const results: LocationSelection[] = [base];
  const seen = new Set<string>([base.label.toLowerCase()]);

  if (base.city && base.region) {
    const cityLabel = cleanLocationParts([base.city, base.region]).join(', ');
    if (cityLabel && !seen.has(cityLabel.toLowerCase())) {
      seen.add(cityLabel.toLowerCase());
      results.push({
        label: cityLabel,
        title: base.city,
        subtitle: base.region,
        latitude: lat,
        longitude: lng,
        city: base.city,
        region: base.region,
        country: base.country,
        placeType: 'city',
        distanceMeters: 0,
        source: 'nearby',
      });
    }
  }

  return results;
}

export async function reverseGeocodeBest(
  lat: number,
  lng: number
): Promise<{ primary: LocationSelection; candidates: LocationSelection[] }> {
  const candidates: LocationSelection[] = [];
  const seenLabels = new Set<string>();

  const pushCandidate = (sel: LocationSelection | null) => {
    if (!sel || !sel.label || PURE_COORDS_REGEX.test(sel.label)) return;
    const key = sel.label.toLowerCase();
    if (seenLabels.has(key)) return;
    seenLabels.add(key);
    candidates.push(sel);
  };

  // 1. Native Expo reverse geocode (fast on iOS/Android when Play Services present)
  if (Platform.OS !== 'web') {
    try {
      const nativeRes = await withTimeout(
        Location.reverseGeocodeAsync({ latitude: lat, longitude: lng }),
        3500
      );
      if (Array.isArray(nativeRes)) {
        for (const item of nativeRes.slice(0, 3)) {
          pushCandidate(formatExpoAddress(item, lat, lng));
        }
      }
    } catch {
      // Fallback gracefully to OSM / Photon below
    }
  }

  // 2. Query OSM Nominatim reverse & Photon reverse in parallel if native failed or was generic
  const needsRichLookup =
    candidates.length === 0 ||
    isPlusCodeOrNoise(candidates[0]?.title) ||
    candidates[0]?.title === candidates[0]?.city;

  if (needsRichLookup || candidates.length < 2) {
    const [nominatimData, photonData] = await Promise.all([
      fetchJsonWithTimeout(
        `https://nominatim.openstreetmap.org/reverse?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}&format=jsonv2&addressdetails=1&zoom=18`,
        4200,
        { 'User-Agent': 'SplitYourTrip/1.0 (expense-location-picker)' }
      ),
      fetchJsonWithTimeout(
        `https://photon.komoot.io/reverse?lat=${encodeURIComponent(String(lat))}&lon=${encodeURIComponent(String(lng))}&limit=4`,
        4000
      ),
    ]);

    if (nominatimData) {
      const parsed = parseNominatimItem(nominatimData, { latitude: lat, longitude: lng }, 'gps');
      pushCandidate(parsed);
      if (parsed) {
        for (const gran of buildGranularityCandidates(parsed, lat, lng)) {
          pushCandidate(gran);
        }
      }
    }

    if (photonData && Array.isArray(photonData.features)) {
      for (const feat of photonData.features) {
        pushCandidate(
          parsePhotonFeature(feat, { latitude: lat, longitude: lng }, 'nearby')
        );
      }
    }
  }

  // Prefer the richest non-coordinate candidate
  const primary =
    candidates[0] || {
      label: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      title: 'Current GPS Location',
      subtitle: `${lat.toFixed(4)}, ${lng.toFixed(4)}`,
      latitude: lat,
      longitude: lng,
      placeType: 'gps',
      distanceMeters: 0,
      source: 'gps' as const,
    };

  if (candidates.length > 0) {
    for (const gran of buildGranularityCandidates(primary, lat, lng)) {
      pushCandidate(gran);
    }
  }

  return { primary, candidates };
}

export async function fetchNearbyPlaces(
  latitude: number,
  longitude: number,
  limit = 10
): Promise<LocationSelection[]> {
  const query = `[out:json][timeout:4];(node(around:400,${latitude},${longitude})["name"]["amenity"];node(around:400,${latitude},${longitude})["name"]["shop"];node(around:400,${latitude},${longitude})["name"]["tourism"];way(around:400,${latitude},${longitude})["name"]["amenity"];way(around:400,${latitude},${longitude})["name"]["tourism"];);out center ${limit};`;
  const url = `https://overpass-api.de/api/interpreter?data=${encodeURIComponent(query)}`;

  const data = await fetchJsonWithTimeout(url, 4200);
  if (!data || !Array.isArray(data.elements)) return [];

  const results: LocationSelection[] = [];
  const seen = new Set<string>();

  for (const el of data.elements) {
    const tags = el?.tags || {};
    const name = typeof tags.name === 'string' ? tags.name.trim() : '';
    if (!name || isPlusCodeOrNoise(name)) continue;

    const elLat = Number(el.lat ?? el.center?.lat);
    const elLng = Number(el.lon ?? el.center?.lon);
    if (!Number.isFinite(elLat) || !Number.isFinite(elLng)) continue;

    const areaParts = cleanLocationParts([
      tags['addr:street'],
      tags['addr:suburb'] || tags['addr:neighbourhood'],
      tags['addr:city'],
    ]).filter(p => p.toLowerCase() !== name.toLowerCase());

    const subtitle = areaParts.slice(0, 2).join(', ');
    const label = cleanLocationParts([name, areaParts[0], areaParts[1]]).join(', ') || name;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    results.push({
      label,
      title: name,
      subtitle,
      latitude: elLat,
      longitude: elLng,
      city: tags['addr:city'] || null,
      placeType: tags.amenity || tags.shop || tags.tourism || 'place',
      distanceMeters: computeDistanceMeters(latitude, longitude, elLat, elLng),
      source: 'nearby',
    });
  }

  results.sort((a, b) => (a.distanceMeters ?? 999999) - (b.distanceMeters ?? 999999));
  return results.slice(0, limit);
}

export async function searchPlaces(
  query: string,
  biasCoords?: { latitude: number; longitude: number } | null,
  limit = 8
): Promise<LocationSelection[]> {
  const trimmed = query.trim();
  if (trimmed.length < 2) return [];

  const results: LocationSelection[] = [];
  const seen = new Set<string>();

  const addResult = (sel: LocationSelection | null) => {
    if (!sel || !sel.label) return;
    const key = sel.label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    results.push(sel);
  };

  // 1. Photon autocomplete (fast, supports lat/lon bias without API key)
  const biasParams = biasCoords
    ? `&lat=${encodeURIComponent(String(biasCoords.latitude))}&lon=${encodeURIComponent(String(biasCoords.longitude))}`
    : '';
  const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(trimmed)}&limit=${limit}${biasParams}`;
  const photonData = await fetchJsonWithTimeout(photonUrl, 4500);

  if (photonData && Array.isArray(photonData.features)) {
    for (const feat of photonData.features) {
      addResult(parsePhotonFeature(feat, biasCoords, 'search'));
    }
  }

  // 2. Fallback / supplement with Nominatim if Photon returned fewer than 3 matches
  if (results.length < 3) {
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(trimmed)}&format=jsonv2&addressdetails=1&limit=${limit}`;
    const nominatimData = await fetchJsonWithTimeout(nominatimUrl, 4500, {
      'User-Agent': 'SplitYourTrip/1.0 (expense-location-picker)',
    });
    if (Array.isArray(nominatimData)) {
      for (const item of nominatimData) {
        addResult(parseNominatimItem(item, biasCoords, 'search'));
      }
    }
  }

  return results.slice(0, limit);
}

export async function detectCurrentLocation(options?: {
  requestPermission?: boolean;
}): Promise<CurrentLocationResult> {
  const shouldRequest = options?.requestPermission ?? true;

  try {
    let perm = await Location.getForegroundPermissionsAsync();
    if (perm.status !== 'granted' && shouldRequest) {
      perm = await Location.requestForegroundPermissionsAsync();
    }

    if (perm.status !== 'granted') {
      return {
        permission: perm.status === 'denied' ? 'denied' : 'undetermined',
        primary: null,
        candidates: [],
        coords: null,
        error: 'Location permission is required to auto-detect your place.',
      };
    }

    if (Platform.OS !== 'web') {
      try {
        const servicesOn = await Location.hasServicesEnabledAsync();
        if (!servicesOn) {
          return {
            permission: 'services_off',
            primary: null,
            candidates: [],
            coords: null,
            error: 'Device GPS / Location services are turned off.',
          };
        }
      } catch {}
    }

    let coords: { latitude: number; longitude: number } | null = null;

    // Fast path: check recent cached position first while trying fresh fix
    if (Platform.OS !== 'web') {
      try {
        const lastKnown = await Location.getLastKnownPositionAsync({
          maxAge: 180000,
          requiredAccuracy: 500,
        });
        if (lastKnown?.coords) {
          coords = {
            latitude: lastKnown.coords.latitude,
            longitude: lastKnown.coords.longitude,
          };
        }
      } catch {}
    }

    // Attempt accurate live GPS position with a safe timeout so UI never hangs
    try {
      const livePos = await withTimeout(
        Location.getCurrentPositionAsync({
          accuracy: Location.Accuracy.Balanced,
        }),
        8500,
        'Location lookup timed out'
      );
      if (livePos?.coords) {
        coords = {
          latitude: livePos.coords.latitude,
          longitude: livePos.coords.longitude,
        };
      }
    } catch (err: any) {
      if (!coords) {
        return {
          permission: 'granted',
          primary: null,
          candidates: [],
          coords: null,
          error: err?.message || 'Could not acquire GPS signal. Try searching your place.',
        };
      }
    }

    if (!coords) {
      return {
        permission: 'granted',
        primary: null,
        candidates: [],
        coords: null,
        error: 'Could not determine coordinates.',
      };
    }

    const { primary, candidates } = await reverseGeocodeBest(coords.latitude, coords.longitude);
    return {
      permission: 'granted',
      primary,
      candidates,
      coords,
    };
  } catch (err: any) {
    return {
      permission: 'undetermined',
      primary: null,
      candidates: [],
      coords: null,
      error: err?.message || 'Unable to detect location.',
    };
  }
}

export async function getRecentLocations(): Promise<LocationSelection[]> {
  try {
    const raw = await AppStorage.getItem(RECENT_LOCATIONS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item: any) => item && typeof item.label === 'string' && item.label.trim().length > 0)
      .map((item: any) => ({
        ...item,
        source: 'recent' as const,
      }));
  } catch {
    return [];
  }
}

export async function saveRecentLocation(selection: LocationSelection | null | undefined): Promise<void> {
  if (!selection || !selection.label || PURE_COORDS_REGEX.test(selection.label)) return;
  try {
    const existing = await getRecentLocations();
    const key = selection.label.trim().toLowerCase();
    const filtered = existing.filter(item => item.label.trim().toLowerCase() !== key);
    const entry: LocationSelection = { ...selection, source: 'recent', distanceMeters: null };
    const updated: LocationSelection[] = [
      entry,
      ...filtered,
    ].slice(0, MAX_RECENT_LOCATIONS);
    await AppStorage.setItem(RECENT_LOCATIONS_KEY, JSON.stringify(updated));
  } catch {}
}

export function buildTripUsedLocations(expenses: Array<Pick<Expense, 'location' | 'latitude' | 'longitude'>>): LocationSelection[] {
  const seen = new Set<string>();
  const results: LocationSelection[] = [];

  for (const exp of expenses) {
    const label = typeof exp?.location === 'string' ? exp.location.trim() : '';
    if (!label || PURE_COORDS_REGEX.test(label) || isPlusCodeOrNoise(label)) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const parts = label.split(',').map(p => p.trim()).filter(Boolean);
    const title = parts[0] || label;
    const subtitle = parts.slice(1).join(', ');

    results.push({
      label,
      title,
      subtitle,
      latitude: exp.latitude ?? null,
      longitude: exp.longitude ?? null,
      placeType: 'trip_history',
      source: 'recent',
    });
    if (results.length >= 8) break;
  }

  return results;
}

export function getPlaceIconName(placeType?: string | null): string {
  const t = (placeType || '').toLowerCase();
  if (/(restaurant|food|fast_food|dining|bistro|eatery|dhaba)/.test(t)) return 'restaurant';
  if (/(cafe|coffee|bakery|tea|bar|pub)/.test(t)) return 'cafe';
  if (/(hotel|hostel|motel|guest_house|resort|lodging|stay)/.test(t)) return 'bed';
  if (/(fuel|gas|petrol|charging)/.test(t)) return 'car';
  if (/(supermarket|grocery|mall|shop|market|store|convenience)/.test(t)) return 'bag-handle';
  if (/(station|airport|bus|rail|metro|ferry|transit)/.test(t)) return 'train';
  if (/(beach|park|attraction|museum|viewpoint|temple|tourism)/.test(t)) return 'compass';
  if (/(city|town|village|locality|suburb|district)/.test(t)) return 'business';
  return 'location';
}
