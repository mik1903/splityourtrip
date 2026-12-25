import { Linking, Platform } from 'react-native';
import { AppStorage } from '../lib/storage';
import { computeDistanceMeters, formatDistanceMeters } from './locationService';
import { clampZoom, latLngToWorldPixel, MapCoords } from './mapTiles';
import type { Expense, TripRouteStop } from '../types/database';

export interface SavedLocationMeta {
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
}

export interface TripRouteMeta {
  destination_location?: string | null;
  destination_latitude?: number | null;
  destination_longitude?: number | null;
  route_stops?: TripRouteStop[];
}

const TRIP_ROUTE_KEY_PREFIX = '@splityourtrip_route_meta_v1_';
const POLL_LOCATION_KEY_PREFIX = '@splityourtrip_poll_loc_v1_';

export function createRouteStopId(): string {
  return `stop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function getTripRouteMeta(tripId: string): Promise<TripRouteMeta | null> {
  if (!tripId) return null;
  try {
    const raw = await AppStorage.getItem(`${TRIP_ROUTE_KEY_PREFIX}${tripId}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return {
      destination_location: typeof parsed.destination_location === 'string' ? parsed.destination_location : null,
      destination_latitude: Number.isFinite(Number(parsed.destination_latitude)) ? Number(parsed.destination_latitude) : null,
      destination_longitude: Number.isFinite(Number(parsed.destination_longitude)) ? Number(parsed.destination_longitude) : null,
      route_stops: Array.isArray(parsed.route_stops) ? normalizeRouteStops(parsed.route_stops) : [],
    };
  } catch {
    return null;
  }
}

export async function saveTripRouteMeta(tripId: string, meta: TripRouteMeta): Promise<void> {
  if (!tripId) return;
  try {
    const clean: TripRouteMeta = {
      destination_location: meta.destination_location ?? null,
      destination_latitude: meta.destination_latitude ?? null,
      destination_longitude: meta.destination_longitude ?? null,
      route_stops: meta.route_stops ? normalizeRouteStops(meta.route_stops) : [],
    };
    await AppStorage.setItem(`${TRIP_ROUTE_KEY_PREFIX}${tripId}`, JSON.stringify(clean));
  } catch {}
}

export async function addStopToTripRouteLocal(
  tripId: string,
  stop: Omit<TripRouteStop, 'id' | 'order'>
): Promise<TripRouteStop[]> {
  const existing = (await getTripRouteMeta(tripId)) || { route_stops: [] };
  const stops = Array.isArray(existing.route_stops) ? [...existing.route_stops] : [];
  const newStop: TripRouteStop = {
    ...stop,
    id: createRouteStopId(),
    order: stops.length,
  };
  const updated = normalizeRouteStops([...stops, newStop]);
  await saveTripRouteMeta(tripId, {
    ...existing,
    route_stops: updated,
  });
  return updated;
}

export async function savePollLocationMeta(pollKey: string, location: SavedLocationMeta): Promise<void> {
  if (!pollKey || !location?.name) return;
  try {
    await AppStorage.setItem(`${POLL_LOCATION_KEY_PREFIX}${pollKey}`, JSON.stringify(location));
  } catch {}
}

export async function getPollLocationMeta(pollKey: string): Promise<SavedLocationMeta | null> {
  if (!pollKey) return null;
  try {
    const raw = await AppStorage.getItem(`${POLL_LOCATION_KEY_PREFIX}${pollKey}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (
      !parsed ||
      typeof parsed.name !== 'string' ||
      !Number.isFinite(Number(parsed.latitude)) ||
      !Number.isFinite(Number(parsed.longitude))
    ) {
      return null;
    }
    return {
      name: parsed.name,
      address: typeof parsed.address === 'string' ? parsed.address : null,
      latitude: Number(parsed.latitude),
      longitude: Number(parsed.longitude),
    };
  } catch {
    return null;
  }
}

export function normalizeRouteStops(stops: TripRouteStop[]): TripRouteStop[] {
  return stops
    .filter(
      s =>
        s &&
        typeof s.name === 'string' &&
        s.name.trim().length > 0 &&
        Number.isFinite(Number(s.latitude)) &&
        Number.isFinite(Number(s.longitude))
    )
    .map((s, idx) => ({
      ...s,
      id: s.id || createRouteStopId(),
      name: s.name.trim(),
      latitude: Number(s.latitude),
      longitude: Number(s.longitude),
      order: idx,
    }));
}

export function computeTotalRouteDistanceMeters(stops: TripRouteStop[]): number {
  if (!Array.isArray(stops) || stops.length < 2) return 0;
  let total = 0;
  for (let i = 1; i < stops.length; i++) {
    total += computeDistanceMeters(
      stops[i - 1].latitude,
      stops[i - 1].longitude,
      stops[i].latitude,
      stops[i].longitude
    );
  }
  return total;
}

export function formatRouteDistance(meters: number): string {
  return formatDistanceMeters(meters) || '0 m';
}

export function computeBoundsCenterAndZoom(
  coordsList: MapCoords[],
  viewWidth: number,
  viewHeight: number,
  paddingPx = 56
): { center: MapCoords; zoom: number } {
  const valid = coordsList.filter(
    c => c && Number.isFinite(c.latitude) && Number.isFinite(c.longitude)
  );
  if (valid.length === 0) {
    return { center: { latitude: 20.5937, longitude: 78.9629 }, zoom: 5 };
  }
  if (valid.length === 1) {
    return { center: valid[0], zoom: 14 };
  }

  let minLat = valid[0].latitude;
  let maxLat = valid[0].latitude;
  let minLng = valid[0].longitude;
  let maxLng = valid[0].longitude;

  for (const c of valid) {
    if (c.latitude < minLat) minLat = c.latitude;
    if (c.latitude > maxLat) maxLat = c.latitude;
    if (c.longitude < minLng) minLng = c.longitude;
    if (c.longitude > maxLng) maxLng = c.longitude;
  }

  const center: MapCoords = {
    latitude: (minLat + maxLat) / 2,
    longitude: (minLng + maxLng) / 2,
  };

  const usableW = Math.max(80, viewWidth - paddingPx * 2);
  const usableH = Math.max(80, viewHeight - paddingPx * 2);

  let chosenZoom = 4;
  for (let z = 16; z >= 3; z--) {
    const p1 = latLngToWorldPixel(maxLat, minLng, z);
    const p2 = latLngToWorldPixel(minLat, maxLng, z);
    const spanX = Math.abs(p2.x - p1.x);
    const spanY = Math.abs(p2.y - p1.y);
    if (spanX <= usableW && spanY <= usableH) {
      chosenZoom = z;
      break;
    }
  }

  return { center, zoom: clampZoom(chosenZoom) };
}

export function formatStopDateLabel(dateStr?: string | null): string | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (!match) return trimmed;
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const monthIdx = Math.max(0, Math.min(11, Number(match[2]) - 1));
  return `${Number(match[3])} ${months[monthIdx]}`;
}

export function formatStopTimeLabel(timeStr?: string | null): string | null {
  if (!timeStr) return null;
  const trimmed = timeStr.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return trimmed;
  let hour = Number(match[1]);
  const minute = match[2];
  if (!Number.isFinite(hour) || hour < 0 || hour > 23) return trimmed;
  const ampm = hour >= 12 ? 'PM' : 'AM';
  hour = hour % 12 || 12;
  return `${hour}:${minute} ${ampm}`;
}

export function formatStopDateTime(dateStr?: string | null, timeStr?: string | null): string {
  const parts = [formatStopDateLabel(dateStr), formatStopTimeLabel(timeStr)].filter(Boolean);
  return parts.join(' · ');
}

export function getExpenseImageUri(exp: Expense): string | null {
  const isImageType =
    exp.attachment_type === 'image' ||
    (!exp.attachment_type &&
      Boolean(exp.attachment_url || exp.screenshot_path) &&
      !/\.(pdf|doc|docx|txt|csv)(\?|$)/i.test(exp.attachment_url || exp.screenshot_path || ''));

  if (!isImageType) return null;
  const candidate = exp.attachment_url || exp.screenshot_path || null;
  if (!candidate || !candidate.trim()) return null;
  return candidate.trim();
}

export interface StopSpendSummary {
  id: string;
  name: string;
  address?: string | null;
  latitude: number;
  longitude: number;
  date?: string | null;
  time?: string | null;
  isPlannedStop: boolean;
  stopOrder?: number;
  expenses: Expense[];
  totalPaise: number;
  photoUris: string[];
}

export function analyzeRouteExpenses(
  stops: TripRouteStop[],
  expenses: Expense[]
): {
  stopSummaries: StopSpendSummary[];
  mappedExpenses: Array<Expense & { latitude: number; longitude: number }>;
  unmappedExpenses: Expense[];
  totalMappedPaise: number;
} {
  const activeExpenses = expenses.filter(
    e => !e.is_paused && e.status !== 'paused' && !e.is_disputed
  );

  const normalizedStops = normalizeRouteStops(stops);
  const stopMatches = new Map<string, Expense[]>();
  normalizedStops.forEach(s => stopMatches.set(s.id, []));

  const mappedExpenses: Array<Expense & { latitude: number; longitude: number }> = [];
  const unmappedExpenses: Expense[] = [];
  const unmatchedMapped: Array<Expense & { latitude: number; longitude: number }> = [];

  for (const exp of activeExpenses) {
    const lat = Number(exp.latitude);
    const lng = Number(exp.longitude);
    const hasCoords =
      exp.latitude !== null &&
      exp.latitude !== undefined &&
      exp.longitude !== null &&
      exp.longitude !== undefined &&
      Number.isFinite(lat) &&
      Number.isFinite(lng) &&
      !(lat === 0 && lng === 0);

    if (hasCoords) {
      const enriched = { ...exp, latitude: lat, longitude: lng };
      mappedExpenses.push(enriched);

      // Find nearest planned stop within 2.5 km
      let bestStop: TripRouteStop | null = null;
      let bestDist = Infinity;
      for (const stop of normalizedStops) {
        const dist = computeDistanceMeters(lat, lng, stop.latitude, stop.longitude);
        if (dist <= 2500 && dist < bestDist) {
          bestDist = dist;
          bestStop = stop;
        }
      }

      if (bestStop) {
        stopMatches.get(bestStop.id)!.push(exp);
      } else {
        unmatchedMapped.push(enriched);
      }
    } else if (exp.location && exp.location.trim().length > 0 && normalizedStops.length > 0) {
      const locLower = exp.location.trim().toLowerCase();
      const nameMatched = normalizedStops.find(s => {
        const sLower = s.name.toLowerCase();
        return locLower.includes(sLower) || sLower.includes(locLower.split(',')[0].trim());
      });
      if (nameMatched) {
        stopMatches.get(nameMatched.id)!.push(exp);
        mappedExpenses.push({
          ...exp,
          latitude: nameMatched.latitude,
          longitude: nameMatched.longitude,
        });
      } else {
        unmappedExpenses.push(exp);
      }
    } else {
      unmappedExpenses.push(exp);
    }
  }

  const stopSummaries: StopSpendSummary[] = normalizedStops.map((s, idx) => {
    const exps = stopMatches.get(s.id) || [];
    const totalPaise = exps.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
    const photoUris = exps
      .map(getExpenseImageUri)
      .filter((u): u is string => Boolean(u));
    return {
      id: s.id,
      name: s.name,
      address: s.address,
      latitude: s.latitude,
      longitude: s.longitude,
      date: s.date,
      time: s.time,
      isPlannedStop: true,
      stopOrder: idx + 1,
      expenses: exps,
      totalPaise,
      photoUris,
    };
  });

  // Group unmatched mapped expenses by ~1 km proximity or location label
  const clusters: StopSpendSummary[] = [];
  for (const exp of unmatchedMapped) {
    const existing = clusters.find(
      c => computeDistanceMeters(exp.latitude, exp.longitude, c.latitude, c.longitude) <= 1000
    );
    const imgUri = getExpenseImageUri(exp);
    if (existing) {
      existing.expenses.push(exp);
      existing.totalPaise += Number(exp.amount) || 0;
      if (imgUri) existing.photoUris.push(imgUri);
    } else {
      const label = (exp.location || exp.description || 'Pinned location').split(',')[0].trim();
      clusters.push({
        id: `cluster_${exp.id}`,
        name: label,
        address: exp.location || null,
        latitude: exp.latitude,
        longitude: exp.longitude,
        isPlannedStop: false,
        expenses: [exp],
        totalPaise: Number(exp.amount) || 0,
        photoUris: imgUri ? [imgUri] : [],
      });
    }
  }

  const allSummaries = [...stopSummaries, ...clusters];
  const totalMappedPaise = mappedExpenses.reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

  return {
    stopSummaries: allSummaries,
    mappedExpenses,
    unmappedExpenses,
    totalMappedPaise,
  };
}

export async function openInExternalMaps(latitude: number, longitude: number, label?: string): Promise<void> {
  const safeLabel = encodeURIComponent(label || 'Pinned location');
  const url =
    Platform.OS === 'ios'
      ? `https://maps.apple.com/?ll=${latitude},${longitude}&q=${safeLabel}`
      : Platform.OS === 'android'
      ? `geo:${latitude},${longitude}?q=${latitude},${longitude}(${safeLabel})`
      : `https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`;
  try {
    const canOpen = await Linking.canOpenURL(url);
    if (canOpen) {
      await Linking.openURL(url);
      return;
    }
  } catch {}
  await Linking.openURL(`https://www.google.com/maps/search/?api=1&query=${latitude},${longitude}`);
}
