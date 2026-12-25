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
import { Expense } from '../types/database';
import {
  buildTripUsedLocations,
  detectCurrentLocation,
  fetchNearbyPlaces,
  formatDistanceMeters,
  getPlaceIconName,
  getRecentLocations,
  LocationPermissionState,
  LocationSelection,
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
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<LocationSelection[]>([]);
  const [searching, setSearching] = useState(false);

  const hasAutoDetectedRef = useRef(false);
  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeSearchReqRef = useRef(0);
  const activeDetectReqRef = useRef(0);

  const primaryBtnFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';

  const tripUsedLocations = useMemo(
    () => buildTripUsedLocations(tripExpenses),
    [tripExpenses]
  );

  // Load recent locations once
  useEffect(() => {
    getRecentLocations().then(setRecentLocations).catch(() => {});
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

  const runDetection = useCallback(
    async (opts?: { applyPrimary?: boolean; requestPermission?: boolean }) => {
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

  // Refresh recent places whenever picker opens
  useEffect(() => {
    if (pickerVisible) {
      getRecentLocations().then(setRecentLocations).catch(() => {});
      if (!gpsPrimary && enabled) {
        runDetection({ applyPrimary: !locationName, requestPermission: false });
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

  const handleUseCustomName = (rawText: string, attachGpsCoords: boolean) => {
    const clean = rawText.trim();
    if (!clean) return;
    const activeCoords = attachGpsCoords
      ? coords ||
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

  // Build quick-tap suggestions shown inline on the form card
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
      if (out.length >= 5) break;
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
            size={18}
            color={isCurrent ? primaryBtnFg : colors.primary}
          />
        </View>

        <View style={{ flex: 1, marginRight: 8 }}>
          <Text
            style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(14) }]}
            numberOfLines={1}
          >
            {item.title}
          </Text>
          {Boolean(item.subtitle) && (
            <Text
              style={[styles.sheetItemSub, { color: colors.textSecondary, fontSize: sf(12) }]}
              numberOfLines={1}
            >
              {item.subtitle}
            </Text>
          )}
        </View>

        <View style={styles.sheetItemRight}>
          {dist && (
            <Text
              style={[styles.distanceBadge, { color: colors.textMuted, fontSize: sf(11) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {dist}
            </Text>
          )}
          <Ionicons
            name={isCurrent ? 'checkmark-circle' : 'chevron-forward'}
            size={18}
            color={isCurrent ? colors.primary : colors.textMuted}
          />
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <View style={compact ? styles.compactWrapper : styles.fieldWrapper}>
      <View style={styles.headerLabelRow}>
        <Text style={[styles.fieldLabel, { color: colors.textSecondary }]}>Location</Text>
        <View style={[styles.statusBadge, { backgroundColor: statusTag.bg }]}>
          <Text
            style={[styles.statusBadgeText, { color: statusTag.fg, fontSize: sf(10.5) }]}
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
        {/* Top Row: Toggle & Summary */}
        <View style={styles.topRow}>
          <View style={[styles.iconBox, { backgroundColor: colors.primaryLight }]}>
            <Ionicons
              name={(selectedDetails ? getPlaceIconName(selectedDetails.placeType) : 'location') as any}
              size={19}
              color={colors.primary}
            />
          </View>

          <View style={{ flex: 1, marginRight: 8 }}>
            <Text style={[styles.cardTitle, { color: colors.text, fontSize: sf(14.5) }]} numberOfLines={1}>
              {enabled ? 'Tag Expense Location' : 'Location Off'}
            </Text>
            <Text style={[styles.cardSubtitle, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
              {!enabled
                ? 'Turn on to attach place & GPS'
                : detecting && !locationName
                ? 'Detecting your current place...'
                : locationName
                ? 'Tap place below to refine or search'
                : 'Search or enable GPS to pick a place'}
            </Text>
          </View>

          {detecting ? (
            <ActivityIndicator size="small" color={colors.primary} style={{ marginRight: 4 }} />
          ) : null}

          <Switch
            value={enabled}
            onValueChange={handleSwitchChange}
            trackColor={{ false: isDark ? '#334155' : '#CBD5E1', true: colors.primary }}
            thumbColor={Platform.OS === 'android' ? '#FFFFFF' : undefined}
          />
        </View>

        {enabled && (
          <>
            {/* Selected Location Preview / Prompt */}
            <TouchableOpacity
              style={[
                styles.selectedBox,
                {
                  backgroundColor: compact ? colors.card : colors.inputBackground,
                  borderColor: colors.borderLight,
                },
              ]}
              onPress={() => setPickerVisible(true)}
              activeOpacity={0.78}
            >
              {detecting && !locationName ? (
                <View style={styles.detectingRow}>
                  <ActivityIndicator size="small" color={colors.primary} />
                  <Text style={[styles.detectingText, { color: colors.textSecondary, fontSize: sf(13) }]}>
                    Finding exact address & nearby spots...
                  </Text>
                </View>
              ) : locationName ? (
                <View style={styles.selectedInfoRow}>
                  <Ionicons name="navigate-circle" size={20} color={colors.primary} style={{ marginTop: 1 }} />
                  <View style={{ flex: 1 }}>
                    <Text
                      style={[styles.selectedTitle, { color: colors.text, fontSize: sf(14) }]}
                      numberOfLines={2}
                    >
                      {activeTitle}
                    </Text>
                    {Boolean(activeSubtitle) && (
                      <Text
                        style={[styles.selectedSub, { color: colors.textSecondary, fontSize: sf(12) }]}
                        numberOfLines={2}
                      >
                        {activeSubtitle}
                      </Text>
                    )}
                    {coords && (
                      <Text
                        style={[styles.coordsLabel, { color: colors.textMuted, fontSize: sf(10.5) }]}
                        numberOfLines={1}
                        adjustsFontSizeToFit
                        minimumFontScale={0.72}
                      >
                        GPS: {coords.latitude.toFixed(4)}, {coords.longitude.toFixed(4)}
                      </Text>
                    )}
                  </View>
                  <Ionicons name="pencil" size={15} color={colors.primary} />
                </View>
              ) : (
                <View style={styles.selectedInfoRow}>
                  <Ionicons
                    name={permissionState === 'denied' || permissionState === 'services_off' ? 'warning-outline' : 'search'}
                    size={18}
                    color={permissionState === 'denied' || permissionState === 'services_off' ? colors.warning : colors.primary}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.selectedTitle, { color: colors.text, fontSize: sf(13.5) }]}>
                      {permissionState === 'denied'
                        ? 'Location permission not granted'
                        : permissionState === 'services_off'
                        ? 'Device GPS is turned off'
                        : 'Select or search location'}
                    </Text>
                    <Text style={[styles.selectedSub, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
                      {detectError || 'Tap here to search any cafe, shop, hotel, or city'}
                    </Text>
                  </View>
                  <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
                </View>
              )}
            </TouchableOpacity>

            {/* Quick Action Buttons */}
            <View style={styles.actionButtonsRow}>
              <TouchableOpacity
                style={[styles.actionPill, { backgroundColor: colors.primaryLight, borderColor: colors.primary }]}
                onPress={() => setPickerVisible(true)}
                activeOpacity={0.75}
              >
                <Ionicons name="search-outline" size={14} color={colors.primary} />
                <Text style={[styles.actionPillText, { color: colors.primary, fontSize: sf(12) }]} numberOfLines={1}>
                  {locationName ? 'Change / Search' : 'Search Place'}
                </Text>
              </TouchableOpacity>

              {permissionState === 'denied' ? (
                <TouchableOpacity
                  style={[styles.actionPill, { backgroundColor: colors.warningBg, borderColor: colors.warning }]}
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
                  <Ionicons name="settings-outline" size={14} color={colors.warning} />
                  <Text style={[styles.actionPillText, { color: colors.warning, fontSize: sf(12) }]} numberOfLines={1}>
                    Enable GPS
                  </Text>
                </TouchableOpacity>
              ) : (
                <TouchableOpacity
                  style={[
                    styles.actionPill,
                    {
                      backgroundColor: compact ? colors.card : colors.inputBackground,
                      borderColor: colors.border,
                    },
                  ]}
                  onPress={() => runDetection({ applyPrimary: true, requestPermission: true })}
                  disabled={detecting}
                  activeOpacity={0.75}
                >
                  <Ionicons name="locate-outline" size={14} color={colors.textSecondary} />
                  <Text style={[styles.actionPillText, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
                    {detecting ? 'Detecting...' : 'Detect GPS'}
                  </Text>
                </TouchableOpacity>
              )}
            </View>

            {/* Quick 1-Tap Nearby / Recent Chips */}
            {inlineSuggestions.length > 0 && (
              <View style={styles.quickChipsSection}>
                <Text style={[styles.quickChipsLabel, { color: colors.textMuted, fontSize: sf(10.5) }]}>
                  QUICK PICK NEARBY / RECENT
                </Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.quickChipsScroll}
                >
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
                        size={12}
                        color={colors.primary}
                      />
                      <Text
                        style={[styles.quickChipText, { color: colors.text, fontSize: sf(11.5) }]}
                        numberOfLines={1}
                      >
                        {item.title}
                      </Text>
                    </TouchableOpacity>
                  ))}
                </ScrollView>
              </View>
            )}
          </>
        )}
      </View>

      {/* FULL LOCATION PICKER BOTTOM SHEET */}
      <DraggableBottomSheet
        visible={pickerVisible}
        onClose={() => setPickerVisible(false)}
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
            <View style={{ flex: 1, marginRight: 10 }}>
              <Text style={[styles.sheetTitle, { color: colors.text, fontSize: sf(18) }]}>
                Select Location
              </Text>
              <Text style={[styles.sheetSub, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
                Pick a nearby spot, search any place, or enter custom
              </Text>
            </View>
            <TouchableOpacity
              style={[styles.sheetCloseBtn, { backgroundColor: colors.inputBackground }]}
              onPress={() => setPickerVisible(false)}
              hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
            >
              <Ionicons name="close" size={20} color={colors.textSecondary} />
            </TouchableOpacity>
          </View>

          {/* Search Box */}
          <View
            style={[
              styles.searchBar,
              { backgroundColor: colors.inputBackground, borderColor: colors.border },
            ]}
          >
            <Ionicons name="search" size={18} color={colors.textMuted} />
            <TextInput
              style={[styles.searchInput, { color: colors.text, fontSize: sf(14) }]}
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
            contentContainerStyle={{ paddingBottom: Math.max(insets.bottom, 24) + 20 }}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
          >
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
                      Boolean(coords || (gpsPrimary?.latitude && gpsPrimary?.longitude))
                    )
                  }
                  activeOpacity={0.78}
                >
                  <View style={[styles.sheetItemIconBox, { backgroundColor: colors.primary }]}>
                    <Ionicons name="add-circle-outline" size={19} color={primaryBtnFg} />
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(14) }]} numberOfLines={1}>
                      Use "{searchQuery.trim()}"
                    </Text>
                    <Text style={[styles.sheetItemSub, { color: colors.textSecondary, fontSize: sf(11.5) }]} numberOfLines={1}>
                      {coords || gpsPrimary?.latitude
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
                <Text style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
                  SEARCH RESULTS
                </Text>
                {searching && searchResults.length === 0 ? (
                  <View style={styles.sheetLoadingBox}>
                    <ActivityIndicator size="small" color={colors.primary} />
                    <Text style={[styles.sheetLoadingText, { color: colors.textSecondary, fontSize: sf(13) }]}>
                      Searching matching places...
                    </Text>
                  </View>
                ) : searchResults.length === 0 ? (
                  <View style={[styles.sheetEmptyBox, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}>
                    <Ionicons name="map-outline" size={24} color={colors.textMuted} />
                    <Text style={[styles.sheetEmptyText, { color: colors.textSecondary, fontSize: sf(13) }]}>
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
                  <Text style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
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
                          runDetection({ applyPrimary: true, requestPermission: true });
                        }
                      }}
                      activeOpacity={0.78}
                    >
                      <View style={[styles.sheetItemIconBox, { backgroundColor: colors.primaryLight }]}>
                        <Ionicons name="locate" size={19} color={colors.primary} />
                      </View>
                      <View style={{ flex: 1, marginRight: 8 }}>
                        <Text style={[styles.sheetItemTitle, { color: colors.text, fontSize: sf(14) }]} numberOfLines={1}>
                          {detecting
                            ? 'Detecting current GPS...'
                            : gpsPrimary
                            ? gpsPrimary.title
                            : 'Tap to detect current GPS'}
                        </Text>
                        <Text style={[styles.sheetItemSub, { color: colors.textSecondary, fontSize: sf(11.5) }]} numberOfLines={2}>
                          {gpsPrimary
                            ? gpsPrimary.subtitle || `${gpsPrimary.latitude?.toFixed(4)}, ${gpsPrimary.longitude?.toFixed(4)}`
                            : detectError || 'Uses GPS & reverse geocoding for exact area'}
                        </Text>
                      </View>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.gpsRefreshIconBtn, { backgroundColor: colors.card, borderColor: colors.border }]}
                      onPress={() => runDetection({ applyPrimary: true, requestPermission: true })}
                      disabled={detecting}
                    >
                      {detecting ? (
                        <ActivityIndicator size="small" color={colors.primary} />
                      ) : (
                        <Ionicons name="refresh" size={17} color={colors.primary} />
                      )}
                    </TouchableOpacity>
                  </View>
                </View>

                {/* Nearby Places Section */}
                <View style={styles.sheetSection}>
                  <View style={styles.sectionTitleRow}>
                    <Text style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
                      NEARBY PLACES & AREAS
                    </Text>
                    {loadingNearby && <ActivityIndicator size="small" color={colors.primary} />}
                  </View>
                  {mergedNearbyInSheet.length > 0 ? (
                    <View style={styles.sheetListGap}>
                      {mergedNearbyInSheet.map((item, idx) => renderSuggestionRow(item, idx, 'nearby'))}
                    </View>
                  ) : !loadingNearby ? (
                    <Text style={[styles.sheetEmptyInline, { color: colors.textMuted, fontSize: sf(12.5) }]}>
                      {coords || gpsPrimary
                        ? 'No nearby POIs found right here. Use the search bar above to find any place.'
                        : 'Enable GPS or search above to explore places.'}
                    </Text>
                  ) : null}
                </View>

                {/* Trip History Places */}
                {tripUsedLocations.length > 0 && (
                  <View style={styles.sheetSection}>
                    <Text style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
                      PLACES FROM THIS TRIP
                    </Text>
                    <View style={styles.sheetListGap}>
                      {tripUsedLocations.map((item, idx) => renderSuggestionRow(item, idx, 'trip'))}
                    </View>
                  </View>
                )}

                {/* Recent Locations */}
                {recentLocations.length > 0 && (
                  <View style={styles.sheetSection}>
                    <Text style={[styles.sectionHeader, { color: colors.textSecondary, fontSize: sf(11.5) }]}>
                      RECENT LOCATIONS
                    </Text>
                    <View style={styles.sheetListGap}>
                      {recentLocations.map((item, idx) => renderSuggestionRow(item, idx, 'recent'))}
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
    marginBottom: 16,
  },
  compactWrapper: {
    marginTop: 14,
    marginBottom: 4,
  },
  headerLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 6,
  },
  fieldLabel: {
    fontSize: 13,
    fontWeight: '600',
  },
  statusBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
  },
  statusBadgeText: {
    fontWeight: '700',
  },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 13,
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    marginRight: 11,
  },
  cardTitle: {
    fontWeight: '700',
  },
  cardSubtitle: {
    marginTop: 1,
  },
  selectedBox: {
    marginTop: 11,
    borderRadius: 11,
    borderWidth: 1,
    paddingHorizontal: 11,
    paddingVertical: 10,
  },
  detectingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  detectingText: {
    fontWeight: '500',
  },
  selectedInfoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 9,
  },
  selectedTitle: {
    fontWeight: '700',
  },
  selectedSub: {
    marginTop: 2,
    lineHeight: 16,
  },
  coordsLabel: {
    marginTop: 3,
    fontWeight: '500',
  },
  actionButtonsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 10,
  },
  actionPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  actionPillText: {
    fontWeight: '700',
  },
  quickChipsSection: {
    marginTop: 11,
  },
  quickChipsLabel: {
    fontWeight: '700',
    letterSpacing: 0.5,
    marginBottom: 6,
  },
  quickChipsScroll: {
    gap: 7,
    paddingRight: 6,
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 180,
  },
  quickChipText: {
    fontWeight: '600',
  },
  sheetHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 12,
  },
  sheetTitle: {
    fontWeight: '800',
    letterSpacing: -0.3,
  },
  sheetSub: {
    marginTop: 2,
  },
  sheetCloseBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    height: 44,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 14,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 0,
  },
  sheetSection: {
    marginBottom: 18,
  },
  sectionTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  sectionHeader: {
    fontWeight: '800',
    letterSpacing: 0.6,
    marginBottom: 8,
  },
  gpsHeroCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 11,
    borderRadius: 13,
    borderWidth: 1,
    gap: 10,
  },
  gpsHeroMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  gpsRefreshIconBtn: {
    width: 36,
    height: 36,
    borderRadius: 10,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  customEntryCard: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 12,
    borderRadius: 13,
    borderWidth: 1,
    gap: 10,
  },
  sheetListGap: {
    gap: 8,
  },
  sheetItemRow: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 11,
    borderRadius: 13,
    borderWidth: 1,
    gap: 10,
  },
  sheetItemIconBox: {
    width: 36,
    height: 36,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetItemTitle: {
    fontWeight: '700',
  },
  sheetItemSub: {
    marginTop: 2,
  },
  sheetItemRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  distanceBadge: {
    fontWeight: '600',
  },
  sheetLoadingBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingVertical: 16,
  },
  sheetLoadingText: {
    fontWeight: '500',
  },
  sheetEmptyBox: {
    alignItems: 'center',
    justifyContent: 'center',
    padding: 16,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  sheetEmptyText: {
    textAlign: 'center',
    lineHeight: 18,
  },
  sheetEmptyInline: {
    paddingVertical: 6,
  },
});
