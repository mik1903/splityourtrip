import {
  clampLatitude,
  clampZoom,
  coordsEqualApprox,
  DEFAULT_MAP_ZOOM,
  getOsmFallbackTileUrl,
  getTileUrl,
  getVisibleTiles,
  latLngToWorldPixel,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  normalizeLongitude,
  offsetCoordsByPixels,
  TILE_SIZE,
  worldPixelToLatLng,
} from '../src/services/mapTiles';

describe('mapTiles Web Mercator helpers', () => {
  test('clamps zoom within supported bounds', () => {
    expect(clampZoom(1)).toBe(MIN_MAP_ZOOM);
    expect(clampZoom(25)).toBe(MAX_MAP_ZOOM);
    expect(clampZoom(15.6)).toBe(16);
    expect(clampZoom(NaN)).toBe(DEFAULT_MAP_ZOOM);
  });

  test('clamps latitude and wraps longitude safely', () => {
    expect(clampLatitude(95)).toBeCloseTo(85.05112878, 6);
    expect(clampLatitude(-95)).toBeCloseTo(-85.05112878, 6);
    expect(normalizeLongitude(190)).toBeCloseTo(-170, 6);
    expect(normalizeLongitude(-190)).toBeCloseTo(170, 6);
    expect(normalizeLongitude(72.8295)).toBeCloseTo(72.8295, 6);
  });

  test('round-trips lat/lng to world pixel and back accurately', () => {
    const sampleCoords = [
      { latitude: 21.1954, longitude: 72.8295 }, // Surat
      { latitude: 28.6139, longitude: 77.209 },  // Delhi
      { latitude: 40.7128, longitude: -74.006 }, // New York
      { latitude: -33.8688, longitude: 151.2093 }, // Sydney
      { latitude: 0, longitude: 0 },
    ];

    for (const z of [5, 12, 16, 18]) {
      for (const c of sampleCoords) {
        const px = latLngToWorldPixel(c.latitude, c.longitude, z);
        const back = worldPixelToLatLng(px.x, px.y, z);
        expect(back.latitude).toBeCloseTo(c.latitude, 4);
        expect(back.longitude).toBeCloseTo(c.longitude, 4);
      }
    }
  });

  test('offsets coordinates by pixels consistently with zoom scale', () => {
    const start = { latitude: 21.1954, longitude: 72.8295 };
    const right = offsetCoordsByPixels(start.latitude, start.longitude, 15, 100, 0);
    const down = offsetCoordsByPixels(start.latitude, start.longitude, 15, 0, 100);
    const back = offsetCoordsByPixels(right.latitude, right.longitude, 15, -100, 0);

    expect(right.longitude).toBeGreaterThan(start.longitude);
    expect(right.latitude).toBeCloseTo(start.latitude, 6);
    expect(down.latitude).toBeLessThan(start.latitude);
    expect(down.longitude).toBeCloseTo(start.longitude, 6);
    expect(coordsEqualApprox(start, back, 0.00001)).toBe(true);
  });

  test('computes visible tiles covering viewport dimensions', () => {
    const tiles = getVisibleTiles(21.1954, 72.8295, 15, 360, 200);
    expect(tiles.length).toBeGreaterThanOrEqual(2);
    expect(tiles.length).toBeLessThanOrEqual(9);

    for (const t of tiles) {
      expect(t.z).toBe(15);
      expect(t.x).toBeGreaterThanOrEqual(0);
      expect(t.x).toBeLessThan(Math.pow(2, 15));
      expect(t.y).toBeGreaterThanOrEqual(0);
      expect(t.y).toBeLessThan(Math.pow(2, 15));
      // Each tile overlaps the viewport [0, width] x [0, height]
      expect(t.left + TILE_SIZE).toBeGreaterThan(0);
      expect(t.left).toBeLessThan(360);
      expect(t.top + TILE_SIZE).toBeGreaterThan(0);
      expect(t.top).toBeLessThan(200);
    }
  });

  test('wraps tile x indices across the antimeridian', () => {
    const z = 4;
    const tileCount = Math.pow(2, z);
    const tiles = getVisibleTiles(0, 179.9, z, 600, 256);
    const xs = tiles.map(t => t.x);
    expect(xs).toContain(tileCount - 1);
    expect(xs).toContain(0);
  });

  test('returns dark/light CartoDB URLs and OSM fallback URL', () => {
    expect(getTileUrl(15, 23012, 14394, true, true)).toBe(
      'https://basemaps.cartocdn.com/dark_all/15/23012/14394@2x.png'
    );
    expect(getTileUrl(15, 23012, 14394, false, true)).toBe(
      'https://basemaps.cartocdn.com/rastertiles/voyager/15/23012/14394@2x.png'
    );
    expect(getTileUrl(15, 23012, 14394, false, false)).toBe(
      'https://basemaps.cartocdn.com/rastertiles/voyager/15/23012/14394.png'
    );
    expect(getOsmFallbackTileUrl(15, 23012, 14394)).toBe(
      'https://tile.openstreetmap.org/15/23012/14394.png'
    );
  });

  test('handles empty viewport dimensions gracefully', () => {
    expect(getVisibleTiles(21.1954, 72.8295, 15, 0, 100)).toEqual([]);
    expect(getVisibleTiles(21.1954, 72.8295, 15, 300, 0)).toEqual([]);
  });
});
