import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import { DraggableBottomSheet } from './DraggableBottomSheet';
import LocationMapView from './LocationMapView';
import { Expense } from '../types/database';
import { MapCoords, PICKER_MAP_ZOOM } from '../services/mapTiles';
import {
  buildTripUsedLocations,
  detectCurrentLocation,
  fetchNearbyPlaces,
  formatDistanceMeters,
  getPlaceIconName,
  getRecentLocations,
  LocationPermissionState,
  LocationSelection,
  reverseGeocodeBest,
  searchPlaces,
} from '../services/locationService';

export interface ExpenseLocationPickerProps {
  enabled: boolean;
  onToggleEnabled: (enabled: boolean) => void;
  locationName: string | null;
  coords: { latitude: number; longitude: number } | null;
  onSelectLocation: (selection: LocationSelection | null) => void;
  autoDetectOnMount?: boolean;
  tripExpenses?: Array<Pick<Expense, 'location' | 'latitude' | 'longitude'>>;
  compact?: boolean;
}

export default function ExpenseLocationPicker({
  enabled,
  onToggleEnabled,
  locationName,
  coords,
  onSelectLocation,
  autoDetectOnMount = true,
  tripExpenses = [],
  compact = false,
}: ExpenseLocationPickerProps) {
  const { colors, isDark } = useTheme();
  const { isSmall, scaleFont: sf } = useResponsive();
  const insets = useSafeAreaInsets();

  const [detecting, setDetecting] = useState(false);
  const [permissionState, setPermissionState] = useState<LocationPermissionState>('granted');
  const [detectError, setDetectError] = useState<string | null>(null);
  const [gpsPrimary, setGpsPrimary] = useState<LocationSelection | null>(null);
  const [gpsCandidates, setGpsCandidates] = useState<LocationSelection[]>([]);
  const [nearbyPlaces, setNearbyPlaces] = useState<LocationSelection[]>([]);
  const [loadingNearby, setLoadingNearby] = useState(false);
  const [recentLocations, setRecentLocations] = useState<LocationSelection[]>([]);
  const [selectedDetails, setSelectedDetails] = useState<LocationSelection | null>(null);

  // Picker sheet state
  const [pickerVisible, setPickerVisible] = useState(false);
  const [showMapInSheet, setShowMapInSheet] = useState(true);
  const [mapZoom, setMapZoom] = useState(PICKER_MAP_ZOOM);
  const [mapDragging, setMapDragging] = useState(false);
  const [hasMovedPin, setHasMovedPin] = useState(false);
  const [pinCoords, setPinCoords] = useState<MapCoords | null>(null);
  const [pinCandidate, setPinCandidate] = useState<LocationSelection | null>(null);
  const [resolvingPin, setResolvingPin] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<LocationSelection[]>([]);
  const [searching, setSearching] = useState(false);

  const hasAutoDetectedRef = useRef(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSearchReqRef = useRef(0);
  const activeDetectReqRef = useRef(0);
  const activePinReqRef = useRef(0);

  const primaryBtnFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';

  const tripUsedLocations = useMemo(
    () => buildTripUsedLocations(tripExpenses),
    [tripExpenses]
  );

  // Load recent locations once
  useEffect(() => {
    getRecentLocations().then(setRecentLocations).catch(() => {});
  }, []);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (pinDebounceRef.current) clearTimeout(pinDebounceRef.current);
    };
  }, []);

  const loadNearbyForCoords = useCallback(async (lat: number, lng: number) => {
    setLoadingNearby(true);
    try {
      const places = await fetchNearbyPlaces(lat, lng, 10);
      setNearbyPlaces(places);
    } catch {
      // Non-blocking fallback
    } finally {
      setLoadingNearby(false);
    }
  }, []);

  const resolvePinAddress = useCallback((nextCoords: MapCoords) => {
    if (pinDebounceRef.current) {
      clearTimeout(pinDebounceRef.current);
    }
    const reqId = ++activePinReqRef.current;
    setResolvingPin(true);

    pinDebounceRef.current = setTimeout(async () => {
      try {
        const { primary } = await reverseGeocodeBest(nextCoords.latitude, nextCoords.longitude);
        if (reqId !== activePinReqRef.current) return;
        setPinCandidate({
          ...primary,
          latitude: nextCoords.latitude,
          longitude: nextCoords.longitude,
          source: 'map',
        });
      } catch {
        if (reqId !== activePinReqRef.current) return;
        setPinCandidate({
          label: `${nextCoords.latitude.toFixed(4)}, ${nextCoords.longitude.toFixed(4)}`,
          title: 'Pinned Location',
          subtitle: `${nextCoords.latitude.toFixed(4)}, ${nextCoords.longitude.toFixed(4)}`,
          latitude: nextCoords.latitude,
          longitude: nextCoords.longitude,
          placeType: 'map',
          source: 'map',
        });
      } finally {
        if (reqId === activePinReqRef.current) {
          setResolvingPin(false);
        }
      }
    }, 420);
  }, []);

  const runDetection = useCallback(
    async (opts?: {
      applyPrimary?: boolean;
      requestPermission?: boolean;
      recenterPin?: boolean;
    }) => {
      const reqId = ++activeDetectReqRef.current;
      const shouldApply = opts?.applyPrimary ?? true;
      setDetecting(true);
      setDetectError(null);

      try {
        const res = await detectCurrentLocation({
          requestPermission: opts?.requestPermission ?? true,
        });
        if (reqId !== activeDetectReqRef.current) return;

        setPermissionState(res.permission);

        if (res.coords) {
          loadNearbyForCoords(res.coords.latitude, res.coords.longitude);
        }

        if (res.primary) {
          setGpsPrimary(res.primary);
          setGpsCandidates(res.candidates);
          if (opts?.recenterPin && res.coords) {
            setPinCoords(res.coords);
            setPinCandidate({
              ...res.primary,
              latitude: res.coords.latitude,
              longitude: res.coords.longitude,
              source: 'map',
            });
            setHasMovedPin(false);
          }
          if (shouldApply) {
            setSelectedDetails(res.primary);
            onSelectLocation(res.primary);
          }
        } else if (res.error) {
          setDetectError(res.error);
        }
      } catch (err: any) {
        if (reqId !== activeDetectReqRef.current) return;
        setDetectError(err?.message || 'Unable to detect location right now.');
      } finally {
        if (reqId === activeDetectReqRef.current) {
          setDetecting(false);
        }
      }
    },
    [loadNearbyForCoords, onSelectLocation]
  );

  // Auto-detect on mount when enabled and no existing location is already loaded
  useEffect(() => {
    if (enabled && autoDetectOnMount && !hasAutoDetectedRef.current) {
      hasAutoDetectedRef.current = true;
      if (!locationName) {
        runDetection({ applyPrimary: true, requestPermission: true });
      } else if (coords) {
        loadNearbyForCoords(coords.latitude, coords.longitude);
      }
    }
  }, [enabled, autoDetectOnMount, locationName, coords, runDetection, loadNearbyForCoords]);

  const openPicker = useCallback(
    (opts?: { showMap?: boolean }) => {
      const nextShowMap = opts?.showMap ?? true;
      setShowMapInSheet(nextShowMap);
      setHasMovedPin(false);

      const initialCoords =
        coords ||
        (gpsPrimary?.latitude != null && gpsPrimary?.longitude != null
          ? { latitude: gpsPrimary.latitude, longitude: gpsPrimary.longitude }
          : null);

      setPinCoords(initialCoords);
      if (initialCoords) {
        if (locationName && coords && initialCoords.latitude === coords.latitude && initialCoords.longitude === coords.longitude) {
          const parts = locationName.split(',').map(p => p.trim()).filter(Boolean);
          setPinCandidate({
            label: locationName,
            title: selectedDetails?.title || parts[0] || locationName,
            subtitle: selectedDetails?.subtitle || parts.slice(1).join(', '),
            latitude: initialCoords.latitude,
            longitude: initialCoords.longitude,
            placeType: selectedDetails?.placeType || 'map',
            source: selectedDetails?.source || 'map',
          });
        } else if (gpsPrimary) {
          setPinCandidate(gpsPrimary);
        } else {
          setPinCandidate(null);
          resolvePinAddress(initialCoords);
        }
      } else {
        setPinCandidate(null);
      }

      setPickerVisible(true);
    },
    [coords, gpsPrimary, locationName, selectedDetails, resolvePinAddress]
  );

  // Refresh recent places whenever picker opens
  useEffect(() => {
    if (pickerVisible) {
      getRecentLocations().then(setRecentLocations).catch(() => {});
      if (!gpsPrimary && enabled) {
        runDetection({ applyPrimary: !locationName, requestPermission: false, recenterPin: !pinCoords });
      }
    }
  }, [pickerVisible, gpsPrimary, enabled, locationName, runDetection]);

  // Debounced place search
  useEffect(() => {
    if (!pickerVisible) return;
    if (searchDebounceRef.current) {
      clearTimeout(searchDebounceRef.current);
    }

    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }

    setSearching(true);
    const reqId = ++activeSearchReqRef.current;
    const bias = coords
      ? coords
      : gpsPrimary?.latitude != null && gpsPrimary?.longitude != null
      ? { latitude: gpsPrimary.latitude, longitude: gpsPrimary.longitude }
      : null;

    searchDebounceRef.current = setTimeout(async () => {
      try {
        const results = await searchPlaces(q, bias, 10);
        if (reqId === activeSearchReqRef.current) {
          setSearchResults(results);
        }
      } finally {
        if (reqId === activeSearchReqRef.current) {
          setSearching(false);
        }
      }
    }, 350);

    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    };
  }, [searchQuery, pickerVisible, coords, gpsPrimary]);

  const handleChooseLocation = (selection: LocationSelection) => {
    if (!enabled) onToggleEnabled(true);
    setSelectedDetails(selection);
    setDetectError(null);
    onSelectLocation(selection);
    setPickerVisible(false);
    setSearchQuery('');
  };

  const handleMapRegionComplete = useCallback(
    (nextCoords: MapCoords) => {
      setHasMovedPin(true);
      setPinCoords(nextCoords);
      resolvePinAddress(nextCoords);
    },
    [resolvePinAddress]
  );

  const handleConfirmPin = () => {
    if (!pinCoords) return;
    const selection: LocationSelection = pinCandidate
      ? {
          ...pinCandidate,
          latitude: pinCoords.latitude,
          longitude: pinCoords.longitude,
          source: 'map',
        }
      : {
          label: `${pinCoords.latitude.toFixed(4)}, ${pinCoords.longitude.toFixed(4)}`,
          title: 'Pinned Location',
          subtitle: `${pinCoords.latitude.toFixed(4)}, ${pinCoords.longitude.toFixed(4)}`,
          latitude: pinCoords.latitude,
          longitude: pinCoords.longitude,
          placeType: 'map',
          source: 'map',
        };
    handleChooseLocation(selection);
  };

  const handleUseCustomName = (rawText: string, attachGpsCoords: boolean) => {
    const clean = rawText.trim();
    if (!clean) return;
    const activeCoords = attachGpsCoords
      ? coords ||
        pinCoords ||
        (gpsPrimary?.latitude != null && gpsPrimary?.longitude != null
          ? { latitude: gpsPrimary.latitude, longitude: gpsPrimary.longitude }
          : null)
      : null;

    const parts = clean.split(',').map(p => p.trim()).filter(Boolean);
    const selection: LocationSelection = {
      label: clean,
      title: parts[0] || clean,
      subtitle: parts.slice(1).join(', '),
      latitude: activeCoords?.latitude ?? null,
      longitude: activeCoords?.longitude ?? null,
      placeType: 'custom',
      source: 'manual',
    };
    handleChooseLocation(selection);
  };

  const handleSwitchChange = (val: boolean) => {
    onToggleEnabled(val);
    if (!val) {
      setDetectError(null);
      onSelectLocation(null);
      setSelectedDetails(null);
    } else if (!locationName) {
      runDetection({ applyPrimary: true, requestPermission: true });
    }
  };

  // Build quick-tap suggestions shown inline on the compact strip
  const inlineSuggestions = useMemo(() => {
    const seen = new Set<string>();
    if (locationName) seen.add(locationName.trim().toLowerCase());

    const combined: LocationSelection[] = [
      ...nearbyPlaces.slice(0, 4),
      ...gpsCandidates.slice(0, 3),
      ...tripUsedLocations.slice(0, 3),
      ...recentLocations.slice(0, 3),
    ];

    const out: LocationSelection[] = [];
    for (const item of combined) {
      const k = item.label.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(item);
      if (out.length >= 4) break;
    }
    return out;
  }, [locationName, nearbyPlaces, gpsCandidates, tripUsedLocations, recentLocations]);

  // Deduplicated nearby + granularity list for the picker modal
  const mergedNearbyInSheet = useMemo(() => {
    const seen = new Set<string>();
    const list: LocationSelection[] = [];
    for (const item of [...nearbyPlaces, ...gpsCandidates]) {
      const k = item.label.trim().toLowerCase();
      if (!k || seen.has(k)) continue;
      seen.add(k);
      list.push(item);
    }
    return list;
  }, [nearbyPlaces, gpsCandidates]);

  const activeTitle = useMemo(() => {
    if (selectedDetails && selectedDetails.label === locationName) {
      return selectedDetails.title;
    }
    if (!locationName) return null;
    return locationName.split(',')[0]?.trim() || locationName;
  }, [selectedDetails, locationName]);

  const activeSubtitle = useMemo(() => {
    if (selectedDetails && selectedDetails.label === locationName) {
      return selectedDetails.subtitle;
    }
    if (!locationName) return '';
    const rest = locationName.split(',').slice(1).map(s => s.trim()).filter(Boolean);
    return rest.join(', ');
  }, [selectedDetails, locationName]);

  const statusTag = useMemo(() => {
    if (!enabled) return { text: 'Off', bg: colors.inputBackground, fg: colors.textMuted };
    if (detecting && !locationName) return { text: 'Detecting...', bg: colors.warningBg, fg: colors.warning };
    if (selectedDetails?.source === 'map') return { text: 'Pinned', bg: colors.primaryLight, fg: colors.primary };
    if (selectedDetails?.source === 'manual') return { text: 'Custom', bg: colors.primaryLight, fg: colors.primary };
    if (selectedDetails?.source === 'search' || selectedDetails?.source === 'nearby') {
      return { text: 'Selected', bg: colors.successBg, fg: colors.success };
    }
    if (locationName) return { text: 'Auto GPS', bg: colors.successBg, fg: colors.success };
    if (permissionState === 'denied' || permissionState === 'services_off') {
      return { text: 'Manual', bg: colors.warningBg, fg: colors.warning };
    }
    return { text: 'Active', bg: colors.primaryLight, fg: colors.primary };
  }, [enabled, detecting, locationName, selectedDetails, permissionState, colors]);

  const renderSuggestionRow = (item: LocationSelection, idx: number, prefix: string) => {
    const isCurrent = Boolean(
      locationName && locationName.trim().toLowerCase() === item.label.trim().toLowerCase()
    );
    const dist = formatDistanceMeters(item.distanceMeters);
    const iconName = getPlaceIconName(item.placeType) as any;

    return (
      <TouchableOpacity
        key={`${prefix}_${item.label}_${idx}`}
        style={[
          styles.sheetItemRow,
          {
            backgroundColor: isCurrent ? colors.primaryLight : colors.card,
            borderColor: isCurrent ? colors.primary : colors.border,
          },
        ]}
        onPress={() => handleChooseLocation(item)}
        activeOpacity={0.75}
      >
        <View
          style={[
            styles.sheetItemIconBox,
            { backgroundColor: isCurrent ? colors.primary : colors.inputBackground },
          ]}
        >
          <Ionicons
            name={iconName}
            size={17}
            color={isCurrent ? primaryBtnFg : colors.primary}
          />
        </View>

        <View style={{ flex: 1, marginRight: 8 }}>
          <Text
            style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(13.5) }]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          {Boolean(item.subtitle) && (
            <Text
              style={[styles.sheetItemSub, { color: colors.textSecondary, fontSize: sf(11.5) }]}
              numberOfLines={1}
            >
              {item.subtitle}
            </Text>
          )}
        </View>

        <View style={styles.sheetItemRight}>
          {dist && (
            <Text
              style={[styles.distanceBadge, { color: colors.textMuted, fontSize: sf(10.5) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {dist}
            </Text>
          )}
          <Ionicons
            name={isCurrent ? 'checkmark-circle' : 'chevron-forward'}
            size={17}
            color={isCurrent ? colors.primary : colors.textMuted}
          />
        </View>
      </TouchableOpacity>
    );
  };

  const inlineMapHeight = compact ? 74 : 86;
  const sheetMapHeight = isSmall ? 168 : 206;

  return (
    <View style={compact ? styles.compactWrapper : styles.fieldWrapper}>
      <View style={styles.headerLabelRow}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Location</Text>
        <View style={[styles.statusBadge, { backgroundColor: statusTag.bg }]}>
          <Text
            style={[styles.statusBadgeText, { color: statusTag.fg, fontSize: sf(10) }]}
            numberOfLines={1}
          >
            {statusTag.text}
          </Text>
        </View>
      </View>

      <View
        style={[
          styles.card,
          {
            backgroundColor: compact ? colors.inputBackground : colors.card,
            borderColor: enabled ? colors.primary : colors.border,
          },
        ]}
      >
        {/* Single Compact Header Row: Icon + Place summary + Switch */}
        <View style={styles.topRow}>
          <TouchableOpacity
            style={styles.topSummaryTap}
            onPress={() => {
              if (!enabled) {
                handleSwitchChange(true);
              } else {
                openPicker({ showMap: true });
              }
            }}
            activeOpacity={0.78}
          >
            <View style={[styles.iconBox, { backgroundColor: colors.primaryLight }]}>
              <Ionicons
                name={(selectedDetails ? getPlaceIconName(selectedDetails.placeType) : 'location') as any}
                size={16}
                color={colors.primary}
              />
            </View>

            <View style={{ flex: 1, marginRight: 6 }}>
              {!enabled ? (
                <Text
                  style={[styles.cardTitle, { color: colors.text, fontSize: sf(13.5) }]}
                  numberOfLines={1}
                >
                  Location Off
                </Text>
              ) : detecting && !locationName ? (
                <View style={styles.inlineDetectRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text
                    style={[styles.cardSubtitle, { color: colors.textSecondary, fontSize: sf(12.5) }]}
                    numberOfLines={1}
                  >
                    Finding current place...
                  </Text>
                </View>
              ) : (
                <>
                  <Text
                    style={[styles.cardTitle, { color: colors.text, fontSize: sf(13.5) }]}
                    numberOfLines={1}
                  >
                    {activeTitle ||
                      (permissionState === 'denied'
                        ? 'Permission required'
                        : permissionState === 'services_off'
                        ? 'Device GPS off'
                        : 'Select location')}
                  </Text>
                  <Text
                    style={[styles.cardSubtitle, { color: colors.textSecondary, fontSize: sf(11) }]}
                    numberOfLines={1}
                  >
                    {activeSubtitle ||
                      (detectError
                        ? detectError
                        : locationName
                        ? 'Tap to change or pin on map'
                        : 'Tap to search or pin on map')}
                  </Text>
                </>
              )}
            </View>
          </TouchableOpacity>

          <Switch
            value={enabled}
            onValueChange={handleSwitchChange}
            trackColor={{ false: isDark ? '#334155' : '#CBD5E1', true: colors.primary }}
            thumbColor={Platform.OS === 'android' ? '#FFFFFF' : undefined}
            style={styles.compactSwitch}
          />
        </View>

        {enabled && (
          <>
            {/* Compact Live Map Preview (or slim prompt when no GPS coords yet) */}
            {coords ? (
              <View style={styles.mapPreviewWrap}>
                <LocationMapView
                  latitude={coords.latitude}
                  longitude={coords.longitude}
                  zoom={PICKER_MAP_ZOOM}
                  height={inlineMapHeight}
                  borderRadius={9}
                  interactive={false}
                  showPin
                  showAttribution
                  onPress={() => openPicker({ showMap: true })}
                >
                  {/* Top-left compact coords badge */}
                  <View
                    style={[
                      styles.mapCoordsPill,
                      {
                        backgroundColor: isDark
                          ? 'rgba(15, 23, 42, 0.78)'
                          : 'rgba(255, 255, 255, 0.88)',
                      },
                    ]}
                    pointerEvents="none"
                  >
                    <Text
                      style={[
                        styles.mapCoordsText,
                        { color: colors.text, fontSize: sf(9.5) },
                      ]}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                    >
                      {coords.latitude.toFixed(4)}, {coords.longitude.toFixed(4)}
                    </Text>
                  </View>

                  {/* Bottom-right Move pin CTA pill */}
                  <View
                    style={[
                      styles.mapActionOverlayPill,
                      { backgroundColor: colors.primary },
                    ]}
                    pointerEvents="none"
                  >
                    <Ionicons name="move" size={11} color={primaryBtnFg} />
                    <Text
                      style={[
                        styles.mapActionOverlayText,
                        { color: primaryBtnFg, fontSize: sf(10) },
                      ]}
                      numberOfLines={1}
                    >
                      Pick on map
                    </Text>
                  </View>
                </LocationMapView>
              </View>
            ) : (
              <TouchableOpacity
                style={[
                  styles.emptyMapBar,
                  {
                    backgroundColor: compact ? colors.card : colors.inputBackground,
                    borderColor: colors.borderLight,
                  },
                ]}
                onPress={() => openPicker({ showMap: true })}
                activeOpacity={0.78}
              >
                <Ionicons
                  name={
                    permissionState === 'denied' || permissionState === 'services_off'
                      ? 'warning-outline'
                      : 'map-outline'
                  }
                  size={15}
                  color={
                    permissionState === 'denied' || permissionState === 'services_off'
                      ? colors.warning
                      : colors.primary
                  }
                />
                <Text
                  style={[styles.emptyMapBarText, { color: colors.textSecondary, fontSize: sf(12) }]}
                  numberOfLines={1}
                >
                  {detecting
                    ? 'Locating GPS pin...'
                    : permissionState === 'denied'
                    ? 'Enable GPS or search a place manually'
                    : 'Search or drop a pin on the map'}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </TouchableOpacity>
            )}

            {/* Single Compact Horizontal Row: Search + GPS + Quick Nearby/Recent Chips */}
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.compactStripScroll}
              style={styles.compactStrip}
            >
              <TouchableOpacity
                style={[
                  styles.stripActionChip,
                  { backgroundColor: colors.primaryLight, borderColor: colors.primary },
                ]}
                onPress={() => openPicker({ showMap: true })}
                activeOpacity={0.75}
              >
                <Ionicons name="search-outline" size={12} color={colors.primary} />
                <Text
                  style={[styles.stripActionText, { color: colors.primary, fontSize: sf(11) }]}
                  numberOfLines={1}
                >
                  Search
                </Text>
              </TouchableOpacity>

              {permissionState === 'denied' ? (
                <TouchableOpacity
                  style={[
                    styles.stripActionChip,
                    { backgroundColor: colors.warningBg, borderColor: colors.warning },
                  ]}
                  onPress={() => {
                    if (Platform.OS !== 'web') {
                      Linking.openSettings().catch(() => {
                        runDetection({ applyPrimary: true, requestPermission: true });
                      });
                    } else {
                      runDetection({ applyPrimary: true, requestPermission: true });
                    }
                  }}
                  activeOpacity={0.75}
                >
                  <Ionicons name="settings-outline" size={12} color={colors.warning} />
                  <Text
                    style={[styles.stripActionText, { color: colors.warning, fontSize: sf(11) }]}
                    numberOfLines={1}
                  >
                    Enable GPS
                  </Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={[
                    styles.stripActionChip,
                    {
                      backgroundColor: compact ? colors.card : colors.inputBackground,
                      borderColor: colors.border,
                    },
                  ]}
                  onPress={() => runDetection({ applyPrimary: true, requestPermission: true })}
                  disabled={detecting}
                  activeOpacity={0.75}
                >
                  {detecting ? (
                    <ActivityIndicator size="small" color={colors.primary} style={{ transform: [{ scale: 0.7 }] }} />
                  ) : (
                    <Ionicons name="locate-outline" size={12} color={colors.textSecondary} />
                  )}
                  <Text
                    style={[styles.stripActionText, { color: colors.textSecondary, fontSize: sf(11) }]}
                    numberOfLines={1}
                  >
                    GPS
                  </Text>
                </TouchableOpacity>
              )}

              {inlineSuggestions.map((item, idx) => (
                <TouchableOpacity
                  key={`quick_${item.label}_${idx}`}
                  style={[
                    styles.quickChip,
                    {
                      backgroundColor: compact ? colors.card : colors.inputBackground,
                      borderColor: colors.border,
                    },
                  ]}
                  onPress={() => handleChooseLocation(item)}
                  activeOpacity={0.75}
                >
                  <Ionicons
                    name={getPlaceIconName(item.placeType) as any}
                    size={11}
                    color={colors.primary}
                  />
                  <Text
                    style={[styles.quickChipText, { color: colors.text, fontSize: sf(11) }]}
                    numberOfLines={1}
                  >
                    {item.title}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
          </>
        )}
      </View>

      {/* FULL LOCATION PICKER BOTTOM SHEET (WITH INTERACTIVE MAP) */}
      <DraggableBottomSheet
        visible={pickerVisible}
        onClose={() => {
          setMapDragging(false);
          setPickerVisible(false);
        }}
        height="88%"
        maxHeight="92%"
        sheetStyle={{
          maxWidth: 640,
          alignSelf: 'center',
          width: '100%',
          backgroundColor: colors.card,
          paddingHorizontal: isSmall ? 14 : 18,
        }}
      >
        <View style={{ flex: 1 }}>
          {/* Sheet Header */}
          <View style={styles.sheetHeader}>
            <View style={{ flex: 1, marginRight: 8 }}>
              <Text style={[styles.sheetTitle, { color: colors.text, fontSize: sf(17) }]}>
                Select Location
              </Text>
              <Text
                style={[styles.sheetSub, { color: colors.textSecondary, fontSize: sf(11.5) }]}
                numberOfLines={1}
              >
                Drag the map pin, search, or pick nearby
              </Text>
            </View>

            <TouchableOpacity
              style={[
                styles.mapToggleBtn,
                {
                  backgroundColor: showMapInSheet ? colors.primaryLight : colors.inputBackground,
                  borderColor: showMapInSheet ? colors.primary : colors.border,
                },
              ]}
              onPress={() => setShowMapInSheet(v => !v)}
              activeOpacity={0.75}
            >
              <Ionicons
                name={showMapInSheet ? 'map' : 'map-outline'}
                size={14}
                color={showMapInSheet ? colors.primary : colors.textSecondary}
              />
              <Text
                style={[
                  styles.mapToggleText,
                  {
                    color: showMapInSheet ? colors.primary : colors.textSecondary,
                    fontSize: sf(11.5),
                  },
                ]}
              >
                {showMapInSheet ? 'Hide Map' : 'Map'}
              </Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={[styles.sheetCloseBtn, { backgroundColor: colors.inputBackground }]}
              onPress={() => setPickerVisible(false)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={19} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Search Box */}
          <View
            style={[
              styles.searchBar,
              { backgroundColor: colors.inputBackground, borderColor: colors.border },
            ]}
          >
            <Ionicons name="search" size={17} color={colors.textMuted} />
            <TextInput
              style={[styles.searchInput, { color: colors.text, fontSize: sf(13.5) }]}
              placeholder="Search restaurant, shop, landmark, city..."
              placeholderTextColor={colors.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoCorrect={false}
              returnKeyType="search"
            />
            {searching ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : searchQuery.length > 0 ? (
              <TouchableOpacity
                onPress={() => setSearchQuery('')}
                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
              >
                <Ionicons name="close-circle" size={18} color={colors.textMuted} />
              </TouchableOpacity>
            ) : null}
          </View>

          <ScrollView
            style={{ flex: 1 }}
            scrollEnabled={!mapDragging}
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 20 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
            {/* Interactive Map Section (visible when not actively searching) */}
            {searchQuery.trim().length < 2 && showMapInSheet && (
              <View style={styles.sheetMapSection}>
                {pinCoords ? (
                  <>
                    <LocationMapView
                      latitude={pinCoords.latitude}
                      longitude={pinCoords.longitude}
                      zoom={mapZoom}
                      height={sheetMapHeight}
                      borderRadius={13}
                      interactive
                      showControls
                      showPin
                      showAttribution
                      recentering={detecting}
                      onZoomChange={setMapZoom}
                      onRegionChangeComplete={handleMapRegionComplete}
                      onInteractionChange={setMapDragging}
                      onRecenterPress={() =>
                        runDetection({
                          applyPrimary: false,
                          requestPermission: true,
                          recenterPin: true,
                        })
                      }
                    >
                      {!hasMovedPin && (
                        <View
                          style={[
                            styles.mapHintPill,
                            {
                              backgroundColor: isDark
                                ? 'rgba(15, 23, 42, 0.84)'
                                : 'rgba(255, 255, 255, 0.92)',
                              borderColor: isDark
                                ? 'rgba(255,255,255,0.14)'
                                : 'rgba(15,23,42,0.10)',
                            },
                          ]}
                          pointerEvents="none"
                        >
                          <Ionicons name="hand-left-outline" size={11} color={colors.primary} />
                          <Text
                            style={[styles.mapHintText, { color: colors.text, fontSize: sf(10.5) }]}
                            numberOfLines={1}
                          >
                            Drag or tap to move pin
                          </Text>
                        </View>
                      )}
                    </LocationMapView>

                    {/* Live Pin Confirmation Bar */}
                    <View
                      style={[
                        styles.pinConfirmBar,
                        {
                          backgroundColor: colors.inputBackground,
                          borderColor: colors.border,
                        },
                      ]}
                    >
                      <View style={{ flex: 1, marginRight: 10 }}>
                        <View style={styles.pinTitleLine}>
                          {resolvingPin && (
                            <ActivityIndicator
                              size="small"
                              color={colors.primary}
                              style={{ transform: [{ scale: 0.72 }], marginRight: 4 }}
                            />
                          )}
                          <Text
                            style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(13) }]}
                            numberOfLines={1}
                          >
                            {resolvingPin
                              ? 'Finding address...'
                              : pinCandidate?.title || 'Pinned Location'}
                          </Text>
                        </View>
                        <Text
                          style={[
                            styles.sheetItemSub,
                            { color: colors.textSecondary, fontSize: sf(11) },
                          ]}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.78}
                        >
                          {pinCandidate?.subtitle
                            ? pinCandidate.subtitle
                            : `${pinCoords.latitude.toFixed(4)}, ${pinCoords.longitude.toFixed(4)}`}
                        </Text>
                      </View>

                      <TouchableOpacity
                        style={[styles.usePinBtn, { backgroundColor: colors.primary }]}
                        onPress={handleConfirmPin}
                        activeOpacity={0.82}
                      >
                        <Ionicons name="checkmark" size={14} color={primaryBtnFg} />
                        <Text
                          style={[styles.usePinBtnText, { color: primaryBtnFg, fontSize: sf(12) }]}
                          numberOfLines={1}
                        >
                          Use Pin
                        </Text>
                      </TouchableOpacity>
                    </View>
                  </>
                ) : (
                  <View
                    style={[
                      styles.sheetMapEmpty,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border },
                    ]}
                  >
                    <Ionicons name="map-outline" size={24} color={colors.textMuted} />
                    <Text
                      style={[
                        styles.sheetEmptyText,
                        { color: colors.textSecondary, fontSize: sf(12.5) },
                      ]}
                    >
                      {detecting
                        ? 'Acquiring GPS to open map...'
                        : 'Detect GPS or search a place to open the interactive map.'}
                    </Text>
                    <TouchableOpacity
                      style={[styles.usePinBtn, { backgroundColor: colors.primary }]}
                      onPress={() =>
                        runDetection({
                          applyPrimary: false,
                          requestPermission: true,
                          recenterPin: true,
                        })
                      }
                      disabled={detecting}
                      activeOpacity={0.8}
                    >
                      {detecting ? (
                        <ActivityIndicator size="small" color={primaryBtnFg} />
                      ) : (
                        <Ionicons name="locate" size={14} color={primaryBtnFg} />
                      )}
                      <Text style={[styles.usePinBtnText, { color: primaryBtnFg, fontSize: sf(12) }]}>
                        {detecting ? 'Detecting...' : 'Detect GPS'}
                      </Text>
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            )}

            {/* Custom Name Entry Option while typing */}
            {searchQuery.trim().length > 0 && (
              <View style={styles.sheetSection}>
                <TouchableOpacity
                  style={[
                    styles.customEntryCard,
                    { backgroundColor: colors.primaryLight, borderColor: colors.primary },
                  ]}
                  onPress={() =>
                    handleUseCustomName(
                      searchQuery,
                      Boolean(coords || pinCoords || (gpsPrimary?.latitude && gpsPrimary?.longitude))
                    )
                  }
                  activeOpacity={0.78}
                >
                  <View style={[styles.sheetItemIconBox, { backgroundColor: colors.primary }]}>
                    <Ionicons name="add-circle-outline" size={19} color={primaryBtnFg} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(13.5) }]}
                      numberOfLines={1}
                    >
                      Use "{searchQuery.trim()}"
                    </Text>
                    <Text
                      style={[styles.sheetItemSub, { color: colors.textSecondary, fontSize: sf(11) }]}
                      numberOfLines={1}
                    >
                      {coords || pinCoords || gpsPrimary?.latitude
                        ? 'Saves exact custom name with current GPS pin'
                        : 'Saves custom location name'}
                    </Text>
                  </View>
                  <Ionicons name="arrow-forward-circle" size={20} color={colors.primary} />
                </TouchableOpacity>
              </View>
            )}

            {/* Search Results Section */}
            {searchQuery.trim().length >= 2 ? (
              <View style={styles.sheetSection}>
                <Text
                  style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11) }]}
                >
                  SEARCH RESULTS
                </Text>
                {searching && searchResults.length === 0 ? (
                  <View style={styles.sheetLoadingBox}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text
                      style={[
                        styles.sheetLoadingText,
                        { color: colors.textSecondary, fontSize: sf(12.5) },
                      ]}
                    >
                      Searching matching places...
                    </Text>
                  </View>
                ) : searchResults.length === 0 ? (
                  <View
                    style={[
                      styles.sheetEmptyBox,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border },
                    ]}
                  >
                    <Ionicons name="map-outline" size={24} color={colors.textMuted} />
                    <Text
                      style={[
                        styles.sheetEmptyText,
                        { color: colors.textSecondary, fontSize: sf(12.5) },
                      ]}
                    >
                      No map matches found. Tap "Use "{searchQuery.trim()}"" above to save it directly!
                    </Text>
                  </View>
                ) : (
                  <View style={styles.sheetListGap}>
                    {searchResults.map((item, idx) => renderSuggestionRow(item, idx, 'search'))}
                  </View>
                )}
              </View>
            ) : (
              <>
                {/* Current GPS Action Card */}
                <View style={styles.sheetSection}>
                  <Text
                    style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11) }]}
                  >
                    CURRENT GPS LOCATION
                  </Text>
                  <View
                    style={[
                      styles.gpsHeroCard,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border },
                    ]}
                  >
                    <TouchableOpacity
                      style={styles.gpsHeroMain}
                      onPress={() => {
                        if (gpsPrimary) {
                          handleChooseLocation(gpsPrimary);
                        } else {
                          runDetection({
                            applyPrimary: true,
                            requestPermission: true,
                            recenterPin: true,
                          });
                        }
                      }}
                      activeOpacity={0.78}
                    >
                      <View
                        style={[styles.sheetItemIconBox, { backgroundColor: colors.primaryLight }]}
                      >
                        <Ionicons name="locate" size={18} color={colors.primary} />
                      </View>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text
                          style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(13.5) }]}
                          numberOfLines={1}
                        >
                          {detecting
                            ? 'Detecting current GPS...'
                            : gpsPrimary
                            ? gpsPrimary.title
                            : 'Tap to detect current GPS'}
                        </Text>
                        <Text
                          style={[
                            styles.sheetItemSub,
                            { color: colors.textSecondary, fontSize: sf(11) },
                          ]}
                          numberOfLines={2}
                        >
                          {gpsPrimary
                            ? gpsPrimary.subtitle ||
                              `${gpsPrimary.latitude?.toFixed(4)}, ${gpsPrimary.longitude?.toFixed(4)}`
                            : detectError || 'Uses GPS & reverse geocoding for exact area'}
                        </Text>
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.gpsRefreshIconBtn,
                        { backgroundColor: colors.card, borderColor: colors.border },
                      ]}
                      onPress={() =>
                        runDetection({
                          applyPrimary: true,
                          requestPermission: true,
                          recenterPin: true,
                        })
                      }
                      disabled={detecting}
                    >
                      {detecting ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <Ionicons name="refresh" size={16} color={colors.primary} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Nearby Places Section */}
                <View style={styles.sheetSection}>
                  <View style={styles.sectionTitleRow}>
                    <Text
                      style={[
                        styles.sectionHeader,
                        { color: colors.textSecondary, fontSize: sf(11), marginBottom: 0 },
                      ]}
                    >
                      NEARBY PLACES & AREAS
                    </Text>
                    {loadingNearby && <ActivityIndicator size="small" color={colors.primary} />}
                  </View>
                  {mergedNearbyInSheet.length > 0 ? (
                    <View style={styles.sheetListGap}>
                      {mergedNearbyInSheet.map((item, idx) =>
                        renderSuggestionRow(item, idx, 'nearby')
                      )}
                    </View>
                  ) : !loadingNearby ? (
                    <Text
                      style={[
                        styles.sheetEmptyInline,
                        { color: colors.textMuted, fontSize: sf(12) },
                      ]}
                    >
                      {coords || gpsPrimary
                        ? 'No nearby POIs found right here. Drag the map pin or search above.'
                        : 'Enable GPS or search above to explore places.'}
                    </Text>
                  ) : null}
                </View>

                {/* Trip History Places */}
                {tripUsedLocations.length > 0 && (
                  <View style={styles.sheetSection}>
                    <Text
                      style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11) }]}
                    >
                      PLACES FROM THIS TRIP
                    </Text>
                    <View style={styles.sheetListGap}>
                      {tripUsedLocations.map((item, idx) =>
                        renderSuggestionRow(item, idx, 'trip')
                      )}
                    </View>
                  </View>
                )}

                {/* Recent Locations */}
                {recentLocations.length > 0 && (
                  <View style={styles.sheetSection}>
                    <Text
                      style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11) }]}
                    >
                      RECENT LOCATIONS
                    </Text>
                    <View style={styles.sheetListGap}>
                      {recentLocations.map((item, idx) =>
                        renderSuggestionRow(item, idx, 'recent')
                      )}
                    </View>
                  </View>
                )}
              </>
            )}
          </ScrollView>
        </View>
      </DraggableBottomSheet>
    </View>
  );
}

const styles = StyleSheet.create({
  fieldWrapper: {
    marginBottom: 14,
  },
  compactWrapper: {
    marginTop: 12,
    marginBottom: 4,
  },
  headerLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 5,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  statusBadge: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
  },
  statusBadgeText: {
    fontWeight: '700',
  },
  card: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 10,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  topSummaryTap: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    marginRight: 4,
  },
  iconBox: {
    width: 30,
    height: 30,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 9,
  },
  inlineDetectRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  cardTitle: {
    fontWeight: '700',
  },
  cardSubtitle: {
    marginTop: 1,
  },
  compactSwitch: {
    transform: Platform.OS === 'ios' ? [{ scale: 0.85 }] : [{ scale: 0.92 }],
  },
  mapPreviewWrap: {
    marginTop: 8,
  },
  mapCoordsPill: {
    position: 'absolute',
    top: 6,
    left: 6,
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 6,
    maxWidth: '58%',
  },
  mapCoordsText: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  mapActionOverlayPill: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.22,
    shadowRadius: 3,
    elevation: 4,
  },
  mapActionOverlayText: {
    fontWeight: '700',
  },
  emptyMapBar: {
    marginTop: 8,
    height: 36,
    borderRadius: 9,
    borderWidth: 1,
    paddingHorizontal: 10,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
  },
  emptyMapBarText: {
    flex: 1,
    fontWeight: '500',
  },
  compactStrip: {
    marginTop: 7,
  },
  compactStripScroll: {
    gap: 6,
    paddingRight: 4,
    alignItems: 'center',
  },
  stripActionChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
  },
  stripActionText: {
    fontWeight: '700',
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 145,
  },
  quickChipText: {
    fontWeight: '600',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 10,
    gap: 6,
  },
  sheetTitle: {
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  sheetSub: {
    marginTop: 1,
  },
  mapToggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  mapToggleText: {
    fontWeight: '700',
  },
  sheetCloseBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 11,
    height: 40,
    borderRadius: 11,
    borderWidth: 1,
    marginBottom: 11,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  sheetMapSection: {
    marginBottom: 14,
  },
  mapHintPill: {
    position: 'absolute',
    top: 8,
    left: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1,
  },
  mapHintText: {
    fontWeight: '600',
  },
  pinConfirmBar: {
    marginTop: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
  },
  pinTitleLine: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  usePinBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
  },
  usePinBtnText: {
    fontWeight: '700',
  },
  sheetMapEmpty: {
    borderRadius: 12,
    borderWidth: 1,
    padding: 14,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  sheetSection: {
    marginBottom: 15,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 7,
  },
  sectionHeader: {
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 7,
  },
  gpsHeroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  gpsHeroMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  gpsRefreshIconBtn: {
    width: 34,
    height: 34,
    borderRadius: 9,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  customEntryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    gap: 9,
  },
  sheetListGap: {
    gap: 7,
  },
  sheetItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 11,
    borderWidth: 1,
    gap: 9,
  },
  sheetItemIconBox: {
    width: 32,
    height: 32,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetItemTitle: {
    fontWeight: '700',
  },
  sheetItemSub: {
    marginTop: 1,
  },
  sheetItemRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  distanceBadge: {
    fontWeight: '600',
  },
  sheetLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 14,
  },
  sheetLoadingText: {
    fontWeight: '500',
  },
  sheetEmptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  sheetEmptyText: {
    textAlign: 'center',
    lineHeight: 17,
  },
  sheetEmptyInline: {
    paddingVertical: 5,
  },
});
