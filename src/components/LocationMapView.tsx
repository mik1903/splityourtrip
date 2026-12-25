import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  Image,
  LayoutChangeEvent,
  PanResponder,
  StyleProp,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  ViewStyle,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Polyline } from 'react-native-svg';
import { useTheme } from '../theme/useThemeStore';
import {
  clampZoom,
  DEFAULT_MAP_ZOOM,
  getOsmFallbackTileUrl,
  getTileUrl,
  getVisibleTiles,
  latLngToWorldPixel,
  MapCoords,
  MAX_MAP_ZOOM,
  MIN_MAP_ZOOM,
  offsetCoordsByPixels,
  TILE_SIZE,
} from '../services/mapTiles';

export interface MapPolyline {
  id: string;
  points: MapCoords[];
  color?: string;
  strokeWidth?: number;
  dashed?: boolean;
  opacity?: number;
}

export interface MapOverlayContext {
  width: number;
  height: number;
  zoom: number;
  center: MapCoords;
  project: (coords: MapCoords) => { x: number; y: number } | null;
}

export interface LocationMapViewProps {
  latitude: number;
  longitude: number;
  /** Optional fixed geographic coordinate for a marker that pans with the map (viewer mode). */
  markerCoords?: MapCoords | null;
  /** Optional polylines rendered in geographic lockstep with tiles. */
  polylines?: MapPolyline[];
  /** Optional custom overlay renderer (e.g. numbered route pins, Google-style photo pins). */
  renderOverlay?: (ctx: MapOverlayContext) => React.ReactNode;
  zoom?: number;
  height?: number;
  borderRadius?: number;
  interactive?: boolean;
  showControls?: boolean;
  showPin?: boolean;
  showAttribution?: boolean;
  recentering?: boolean;
  /** Disable tap-to-recenter inside interactive maps (useful when map has tappable markers). */
  disableTapToRecenter?: boolean;
  onPress?: () => void;
  onRegionChange?: (coords: MapCoords) => void;
  onRegionChangeComplete?: (coords: MapCoords) => void;
  onZoomChange?: (zoom: number) => void;
  onRecenterPress?: () => void;
  onInteractionChange?: (dragging: boolean) => void;
  style?: StyleProp<ViewStyle>;
  children?: React.ReactNode;
}

export default function LocationMapView({
  latitude,
  longitude,
  markerCoords,
  polylines,
  renderOverlay,
  zoom = DEFAULT_MAP_ZOOM,
  height = 96,
  borderRadius = 10,
  interactive = false,
  showControls = false,
  showPin = true,
  showAttribution = true,
  recentering = false,
  disableTapToRecenter = false,
  onPress,
  onRegionChange,
  onRegionChangeComplete,
  onZoomChange,
  onRecenterPress,
  onInteractionChange,
  style,
  children,
}: LocationMapViewProps) {
  const { colors, isDark } = useTheme();
  const [size, setSize] = useState({ width: 0, height });
  const [internalZoom, setInternalZoom] = useState(() => clampZoom(zoom));
  const [center, setCenter] = useState<MapCoords>({ latitude, longitude });
  const [panDelta, setPanDelta] = useState({ dx: 0, dy: 0 });
  const [dragging, setDragging] = useState(false);
  const [fallbackTiles, setFallbackTiles] = useState<Record<string, true>>({});

  const centerRef = useRef(center);
  const zoomRef = useRef(internalZoom);
  const dragOriginRef = useRef<MapCoords>(center);
  const pinLiftAnim = useRef(new Animated.Value(0)).current;
  const onRegionChangeRef = useRef(onRegionChange);
  const onRegionChangeCompleteRef = useRef(onRegionChangeComplete);
  const onInteractionChangeRef = useRef(onInteractionChange);
  const sizeRef = useRef(size);

  useEffect(() => {
    onRegionChangeRef.current = onRegionChange;
    onRegionChangeCompleteRef.current = onRegionChangeComplete;
    onInteractionChangeRef.current = onInteractionChange;
  }, [onRegionChange, onRegionChangeComplete, onInteractionChange]);

  useEffect(() => {
    sizeRef.current = size;
  }, [size]);

  useEffect(() => {
    zoomRef.current = internalZoom;
  }, [internalZoom]);

  useEffect(() => {
    centerRef.current = center;
  }, [center]);

  // Sync when external coords change significantly (not during an active drag)
  useEffect(() => {
    if (dragging) return;
    if (
      Math.abs(centerRef.current.latitude - latitude) > 0.000005 ||
      Math.abs(centerRef.current.longitude - longitude) > 0.000005
    ) {
      const next = { latitude, longitude };
      centerRef.current = next;
      setCenter(next);
      setPanDelta({ dx: 0, dy: 0 });
    }
  }, [latitude, longitude, dragging]);

  useEffect(() => {
    const nextZ = clampZoom(zoom);
    if (nextZ !== zoomRef.current) {
      zoomRef.current = nextZ;
      setInternalZoom(nextZ);
    }
  }, [zoom]);

  const animatePinLift = useCallback(
    (lifted: boolean) => {
      Animated.spring(pinLiftAnim, {
        toValue: lifted ? -9 : 0,
        damping: 18,
        mass: 0.7,
        stiffness: 280,
        useNativeDriver: true,
      }).start();
    },
    [pinLiftAnim]
  );

  const commitCoords = useCallback((next: MapCoords) => {
    centerRef.current = next;
    setCenter(next);
    setPanDelta({ dx: 0, dy: 0 });
    onRegionChangeCompleteRef.current?.(next);
  }, []);

  const panResponder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => interactive && !disableTapToRecenter,
        onMoveShouldSetPanResponder: (_, gs) =>
          interactive && (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4),
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => {
          dragOriginRef.current = centerRef.current;
          setDragging(true);
          onInteractionChangeRef.current?.(true);
          animatePinLift(true);
        },
        onPanResponderMove: (_, gs) => {
          setPanDelta({ dx: gs.dx, dy: gs.dy });
          const next = offsetCoordsByPixels(
            dragOriginRef.current.latitude,
            dragOriginRef.current.longitude,
            zoomRef.current,
            -gs.dx,
            -gs.dy
          );
          onRegionChangeRef.current?.(next);
        },
        onPanResponderRelease: (evt, gs) => {
          setDragging(false);
          onInteractionChangeRef.current?.(false);
          animatePinLift(false);

          const moved = Math.hypot(gs.dx, gs.dy);
          if (moved < 6) {
            if (!disableTapToRecenter) {
              // Short tap inside interactive map: recenter pin to tapped spot
              const nativeEvt = evt.nativeEvent as any;
              const locX = nativeEvt.locationX ?? nativeEvt.offsetX;
              const locY = nativeEvt.locationY ?? nativeEvt.offsetY;
              const w = sizeRef.current.width;
              const h = sizeRef.current.height;
              if (w > 0 && h > 0 && Number.isFinite(locX) && Number.isFinite(locY)) {
                const offsetX = locX - w / 2;
                const offsetY = locY - h / 2;
                if (Math.hypot(offsetX, offsetY) > 10) {
                  const tapped = offsetCoordsByPixels(
                    dragOriginRef.current.latitude,
                    dragOriginRef.current.longitude,
                    zoomRef.current,
                    offsetX,
                    offsetY
                  );
                  commitCoords(tapped);
                  return;
                }
              }
            }
            setPanDelta({ dx: 0, dy: 0 });
            return;
          }

          const next = offsetCoordsByPixels(
            dragOriginRef.current.latitude,
            dragOriginRef.current.longitude,
            zoomRef.current,
            -gs.dx,
            -gs.dy
          );
          commitCoords(next);
        },
        onPanResponderTerminate: () => {
          setDragging(false);
          setPanDelta({ dx: 0, dy: 0 });
          onInteractionChangeRef.current?.(false);
          animatePinLift(false);
        },
      }),
    [interactive, disableTapToRecenter, animatePinLift, commitCoords]
  );

  const handleLayout = (e: LayoutChangeEvent) => {
    const { width: w, height: h } = e.nativeEvent.layout;
    if (w > 0 && h > 0 && (Math.abs(w - size.width) > 1 || Math.abs(h - size.height) > 1)) {
      setSize({ width: w, height: h });
    }
  };

  const handleZoom = (delta: number) => {
    const nextZ = clampZoom(zoomRef.current + delta);
    if (nextZ === zoomRef.current) return;
    zoomRef.current = nextZ;
    setInternalZoom(nextZ);
    onZoomChange?.(nextZ);
  };

  const visibleTiles = useMemo(
    () =>
      getVisibleTiles(
        center.latitude,
        center.longitude,
        internalZoom,
        size.width,
        size.height,
        interactive ? 1 : 0
      ),
    [center.latitude, center.longitude, internalZoom, size.width, size.height, interactive]
  );

  const project = useCallback(
    (coords: MapCoords): { x: number; y: number } | null => {
      if (size.width <= 0 || size.height <= 0) return null;
      if (!Number.isFinite(coords.latitude) || !Number.isFinite(coords.longitude)) return null;
      const centerPx = latLngToWorldPixel(center.latitude, center.longitude, internalZoom);
      const targetPx = latLngToWorldPixel(coords.latitude, coords.longitude, internalZoom);
      return {
        x: targetPx.x - centerPx.x + size.width / 2 + panDelta.dx,
        y: targetPx.y - centerPx.y + size.height / 2 + panDelta.dy,
      };
    },
    [center.latitude, center.longitude, internalZoom, size.width, size.height, panDelta.dx, panDelta.dy]
  );

  const markerPosition = useMemo(() => {
    if (!markerCoords) return null;
    const pt = project(markerCoords);
    return pt ? { left: pt.x, top: pt.y } : null;
  }, [markerCoords, project]);

  const mapBg = isDark ? '#1B222C' : '#E8EDF2';
  const controlBg = isDark ? 'rgba(20, 26, 36, 0.88)' : 'rgba(255, 255, 255, 0.92)';
  const controlBorder = isDark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.12)';
  const pinColor = colors.primary || '#4A90E2';

  const mapContent = (
    <View
      style={[
        styles.container,
        {
          height,
          borderRadius,
          backgroundColor: mapBg,
          borderColor: colors.border,
        },
        style,
      ]}
      onLayout={handleLayout}
    >
      {/* Tile Layer */}
      <View
        style={[
          StyleSheet.absoluteFill,
          {
            transform: [{ translateX: panDelta.dx }, { translateY: panDelta.dy }],
          },
        ]}
        pointerEvents="none"
      >
        {visibleTiles.map(tile => {
          const useOsm = Boolean(fallbackTiles[tile.key]);
          const uri = useOsm
            ? getOsmFallbackTileUrl(tile.z, tile.x, tile.y)
            : getTileUrl(tile.z, tile.x, tile.y, isDark, true);
          return (
            <Image
              key={tile.key}
              source={{ uri }}
              style={[
                styles.tile,
                {
                  left: Math.floor(tile.left),
                  top: Math.floor(tile.top),
                },
              ]}
              resizeMode="cover"
              fadeDuration={0}
              onError={() => {
                if (!useOsm) {
                  setFallbackTiles(prev => (prev[tile.key] ? prev : { ...prev, [tile.key]: true }));
                }
              }}
            />
          );
        })}
      </View>

      {/* SVG Polylines Layer (renders routes in geographic lockstep) */}
      {polylines && polylines.length > 0 && size.width > 0 && size.height > 0 && (
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <Svg width={size.width} height={size.height}>
            {polylines.map(pl => {
              const pts = pl.points
                .map(p => project(p))
                .filter((p): p is { x: number; y: number } => p !== null);
              if (pts.length < 2) return null;
              const pointsAttr = pts.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
              return (
                <React.Fragment key={pl.id}>
                  {/* Subtle halo behind route line for crisp contrast on dark/light tiles */}
                  <Polyline
                    points={pointsAttr}
                    fill="none"
                    stroke={isDark ? 'rgba(15,23,42,0.75)' : 'rgba(255,255,255,0.85)'}
                    strokeWidth={(pl.strokeWidth ?? 3.5) + 3}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    opacity={pl.opacity ?? 0.92}
                  />
                  <Polyline
                    points={pointsAttr}
                    fill="none"
                    stroke={pl.color || pinColor}
                    strokeWidth={pl.strokeWidth ?? 3.5}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeDasharray={pl.dashed ? '8 6' : undefined}
                    opacity={pl.opacity ?? 0.95}
                  />
                </React.Fragment>
              );
            })}
          </Svg>
        </View>
      )}

      {/* Gesture Capture Layer (interactive mode only) */}
      {interactive && (
        <View style={StyleSheet.absoluteFill} {...panResponder.panHandlers} />
      )}

      {/* Custom Geographic Overlay Layer (route stops, photo pins, etc.) */}
      {renderOverlay && size.width > 0 && size.height > 0 && (
        <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
          {renderOverlay({
            width: size.width,
            height: size.height,
            zoom: internalZoom,
            center,
            project,
          })}
        </View>
      )}

      {/* Pin Marker: fixed-center picker pin OR anchored geographic marker */}
      {showPin && markerCoords && markerPosition ? (
        <View
          style={[
            styles.anchoredMarker,
            {
              left: markerPosition.left - 14,
              top: markerPosition.top - 35,
            },
          ]}
          pointerEvents="none"
        >
          <View style={styles.anchoredShadow} />
          <View style={styles.pinWrap}>
            <View
              style={[
                styles.pinHead,
                {
                  backgroundColor: pinColor,
                  borderColor: isDark ? '#0F172A' : '#FFFFFF',
                },
              ]}
            >
              <Ionicons
                name="location"
                size={16}
                color={isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF'}
              />
            </View>
            <View style={[styles.pinStem, { backgroundColor: pinColor }]} />
          </View>
        </View>
      ) : showPin ? (
        <View style={styles.pinOverlay} pointerEvents="none">
          <View
            style={[
              styles.pinShadow,
              {
                opacity: dragging ? 0.22 : 0.34,
                transform: [{ scaleX: dragging ? 0.72 : 1 }],
              },
            ]}
          />
          <Animated.View
            style={[
              styles.pinWrap,
              { transform: [{ translateY: pinLiftAnim }] },
            ]}
          >
            <View
              style={[
                styles.pinHead,
                {
                  backgroundColor: pinColor,
                  borderColor: isDark ? '#0F172A' : '#FFFFFF',
                },
              ]}
            >
              <Ionicons
                name="location"
                size={interactive ? 17 : 14}
                color={isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF'}
              />
            </View>
            <View style={[styles.pinStem, { backgroundColor: pinColor }]} />
          </Animated.View>
        </View>
      ) : null}

      {/* Zoom & Recenter Controls */}
      {showControls && (
        <View style={styles.controlsStack} pointerEvents="box-none">
          <View style={[styles.zoomGroup, { backgroundColor: controlBg, borderColor: controlBorder }]}>
            <TouchableOpacity
              style={[styles.controlBtn, { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: controlBorder }]}
              onPress={() => handleZoom(1)}
              disabled={internalZoom >= MAX_MAP_ZOOM}
              activeOpacity={0.75}
              hitSlop={{ top: 4, bottom: 2, left: 4, right: 4 }}
            >
              <Ionicons
                name="add"
                size={16}
                color={internalZoom >= MAX_MAP_ZOOM ? colors.textMuted : colors.text}
              />
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.controlBtn}
              onPress={() => handleZoom(-1)}
              disabled={internalZoom <= MIN_MAP_ZOOM}
              activeOpacity={0.75}
              hitSlop={{ top: 2, bottom: 4, left: 4, right: 4 }}
            >
              <Ionicons
                name="remove"
                size={16}
                color={internalZoom <= MIN_MAP_ZOOM ? colors.textMuted : colors.text}
              />
            </TouchableOpacity>
          </View>

          {onRecenterPress && (
            <TouchableOpacity
              style={[
                styles.recenterBtn,
                { backgroundColor: controlBg, borderColor: controlBorder },
              ]}
              onPress={onRecenterPress}
              disabled={recentering}
              activeOpacity={0.75}
            >
              {recentering ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="locate" size={16} color={colors.primary} />
              )}
            </TouchableOpacity>
          )}
        </View>
      )}

      {/* Subtle OSM Attribution */}
      {showAttribution && (
        <View
          style={[
            styles.attributionPill,
            { backgroundColor: isDark ? 'rgba(15,23,42,0.58)' : 'rgba(255,255,255,0.72)' },
          ]}
          pointerEvents="none"
        >
          <Text
            style={[
              styles.attributionText,
              { color: isDark ? 'rgba(255,255,255,0.62)' : 'rgba(15,23,42,0.55)' },
            ]}
          >
            © OSM
          </Text>
        </View>
      )}

      {children}
    </View>
  );

  if (!interactive && onPress) {
    return (
      <TouchableOpacity onPress={onPress} activeOpacity={0.86}>
        {mapContent}
      </TouchableOpacity>
    );
  }

  return mapContent;
}

const styles = StyleSheet.create({
  container: {
    width: '100%',
    overflow: 'hidden',
    borderWidth: 1,
    position: 'relative',
  },
  tile: {
    position: 'absolute',
    width: TILE_SIZE + 0.5,
    height: TILE_SIZE + 0.5,
  },
  pinOverlay: {
    ...StyleSheet.absoluteFillObject,
    alignItems: 'center',
    justifyContent: 'center',
    paddingBottom: 35,
  },
  pinWrap: {
    alignItems: 'center',
  },
  pinHead: {
    width: 28,
    height: 28,
    borderRadius: 14,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 4,
    elevation: 6,
  },
  pinStem: {
    width: 3,
    height: 8,
    borderBottomLeftRadius: 2,
    borderBottomRightRadius: 2,
    marginTop: -1,
  },
  pinShadow: {
    position: 'absolute',
    top: '50%',
    width: 12,
    height: 5,
    borderRadius: 6,
    backgroundColor: '#000000',
    transform: [{ translateY: -2.5 }],
  },
  anchoredMarker: {
    position: 'absolute',
    width: 28,
    height: 35,
    alignItems: 'center',
  },
  anchoredShadow: {
    position: 'absolute',
    bottom: -2,
    width: 12,
    height: 5,
    borderRadius: 6,
    backgroundColor: '#000000',
    opacity: 0.34,
  },
  controlsStack: {
    position: 'absolute',
    right: 8,
    top: 8,
    alignItems: 'center',
    gap: 6,
  },
  zoomGroup: {
    borderRadius: 9,
    borderWidth: 1,
    overflow: 'hidden',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.16,
    shadowRadius: 3,
    elevation: 3,
  },
  controlBtn: {
    width: 30,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  recenterBtn: {
    width: 30,
    height: 30,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.16,
    shadowRadius: 3,
    elevation: 3,
  },
  attributionPill: {
    position: 'absolute',
    left: 6,
    bottom: 5,
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderRadius: 4,
  },
  attributionText: {
    fontSize: 8.5,
    fontWeight: '600',
  },
});
