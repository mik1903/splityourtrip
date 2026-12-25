export const TILE_SIZE = 256;
export const MIN_MAP_ZOOM = 3;
export const MAX_MAP_ZOOM = 18;
export const DEFAULT_MAP_ZOOM = 15;
export const PICKER_MAP_ZOOM = 16;

const MAX_MERCATOR_LAT = 85.05112878;

export interface MapCoords {
  latitude: number;
  longitude: number;
}

export interface WorldPixel {
  x: number;
  y: number;
}

export interface MapTileDescriptor {
  key: string;
  z: number;
  x: number;
  y: number;
  left: number;
  top: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) return DEFAULT_MAP_ZOOM;
  return Math.max(MIN_MAP_ZOOM, Math.min(MAX_MAP_ZOOM, Math.round(zoom)));
}

export function clampLatitude(lat: number): number {
  if (!Number.isFinite(lat)) return 0;
  return Math.max(-MAX_MERCATOR_LAT, Math.min(MAX_MERCATOR_LAT, lat));
}

export function normalizeLongitude(lng: number): number {
  if (!Number.isFinite(lng)) return 0;
  let wrapped = ((lng + 180) % 360 + 360) % 360 - 180;
  if (wrapped === -180 && lng > 0) wrapped = 180;
  return wrapped;
}

export function latLngToWorldPixel(lat: number, lng: number, zoom: number): WorldPixel {
  const z = clampZoom(zoom);
  const scale = TILE_SIZE * Math.pow(2, z);
  const safeLat = clampLatitude(lat);
  const safeLng = normalizeLongitude(lng);

  const sinLat = Math.sin((safeLat * Math.PI) / 180);
  const x = ((safeLng + 180) / 360) * scale;
  const y = (0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI)) * scale;

  return { x, y };
}

export function worldPixelToLatLng(worldX: number, worldY: number, zoom: number): MapCoords {
  const z = clampZoom(zoom);
  const scale = TILE_SIZE * Math.pow(2, z);

  const wrappedX = ((worldX % scale) + scale) % scale;
  const clampedY = Math.max(0, Math.min(scale, worldY));

  const lng = (wrappedX / scale) * 360 - 180;
  const n = Math.PI - (2 * Math.PI * clampedY) / scale;
  const lat = (180 / Math.PI) * Math.atan(0.5 * (Math.exp(n) - Math.exp(-n)));

  return {
    latitude: clampLatitude(lat),
    longitude: normalizeLongitude(lng),
  };
}

/**
 * Computes new center coordinates after shifting the viewport center by pixel offsets.
 * Passing positive dx moves the center RIGHT (equivalent to dragging the map LEFT).
 * Passing positive dy moves the center DOWN (equivalent to dragging the map UP).
 */
export function offsetCoordsByPixels(
  lat: number,
  lng: number,
  zoom: number,
  dx: number,
  dy: number
): MapCoords {
  const center = latLngToWorldPixel(lat, lng, zoom);
  return worldPixelToLatLng(center.x + dx, center.y + dy, zoom);
}

export function getVisibleTiles(
  centerLat: number,
  centerLng: number,
  zoom: number,
  width: number,
  height: number,
  extraPadTiles = 0
): MapTileDescriptor[] {
  if (width <= 0 || height <= 0) return [];

  const z = clampZoom(zoom);
  const maxTileIndex = Math.pow(2, z) - 1;
  const tileCount = maxTileIndex + 1;
  const center = latLngToWorldPixel(centerLat, centerLng, z);

  const topLeftWorldX = center.x - width / 2;
  const topLeftWorldY = center.y - height / 2;

  const minTileX = Math.floor(topLeftWorldX / TILE_SIZE) - extraPadTiles;
  const maxTileX = Math.floor((topLeftWorldX + width) / TILE_SIZE) + extraPadTiles;
  const minTileY = Math.max(0, Math.floor(topLeftWorldY / TILE_SIZE) - extraPadTiles);
  const maxTileY = Math.min(maxTileIndex, Math.floor((topLeftWorldY + height) / TILE_SIZE) + extraPadTiles);

  const tiles: MapTileDescriptor[] = [];

  for (let ty = minTileY; ty <= maxTileY; ty++) {
    for (let tx = minTileX; tx <= maxTileX; tx++) {
      const wrappedX = ((tx % tileCount) + tileCount) % tileCount;
      const left = tx * TILE_SIZE - topLeftWorldX;
      const top = ty * TILE_SIZE - topLeftWorldY;

      tiles.push({
        key: `${z}_${tx}_${ty}`,
        z,
        x: wrappedX,
        y: ty,
        left,
        top,
      });
    }
  }

  return tiles;
}

export function getTileUrl(z: number, x: number, y: number, isDark: boolean, retina = true): string {
  const style = isDark ? 'dark_all' : 'rastertiles/voyager';
  const suffix = retina ? '@2x' : '';
  return `https://basemaps.cartocdn.com/${style}/${z}/${x}/${y}${suffix}.png`;
}

export function getOsmFallbackTileUrl(z: number, x: number, y: number): string {
  return `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
}

export function coordsEqualApprox(
  a: MapCoords | null | undefined,
  b: MapCoords | null | undefined,
  epsilon = 0.00001
): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.latitude - b.latitude) < epsilon &&
    Math.abs(a.longitude - b.longitude) < epsilon
  );
}
