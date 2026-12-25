import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Keyboard,
  ScrollView,
  StyleSheet,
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
import {
  detectCurrentLocation,
  fetchNearbyPlaces,
  formatDistanceMeters,
  getPlaceIconName,
  getRecentLocations,
  LocationSelection,
  reverseGeocodeBest,
  saveRecentLocation,
  searchPlaces,
} from '../services/locationService';
import { MapCoords, PICKER_MAP_ZOOM } from '../services/mapTiles';
import {
  formatStopDateLabel,
  formatStopTimeLabel,
  openInExternalMaps,
} from '../services/tripRouteService';
import type { LocationSuggestionCategory, LocationSuggestionData, TripRouteStop } from '../types/database';

export type LocationPickerMode = 'location' | 'stop' | 'suggestion' | 'viewer';

export interface LocationPickerModalProps {
  visible: boolean;
  onClose: () => void;
  mode?: LocationPickerMode;
  title?: string;
  initialLocation?: {
    name: string;
    address?: string | null;
    latitude: number;
    longitude: number;
    date?: string | null;
    time?: string | null;
    note?: string | null;
    category?: LocationSuggestionCategory;
  } | null;
  confirmLabel?: string;
  onConfirmLocation?: (selection: LocationSelection) => void;
  onConfirmStop?: (stop: Omit<TripRouteStop, 'id' | 'order'>) => void;
  onConfirmSuggestion?: (suggestion: LocationSuggestionData) => void;
  /** Optional quick action button in viewer mode (e.g. "Add to Route"). */
  viewerActionLabel?: string;
  onViewerAction?: () => void;
}

const DEFAULT_COORDS: MapCoords = { latitude: 20.5937, longitude: 78.9629 };

const SUGGESTION_CATEGORIES: Array<{
  key: LocationSuggestionCategory;
  label: string;
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
}> = [
  { key: 'place', label: 'Place', icon: 'location', color: '#3B82F6' },
  { key: 'stay', label: 'Stay', icon: 'bed', color: '#8B5CF6' },
  { key: 'food', label: 'Food', icon: 'restaurant', color: '#F97316' },
  { key: 'stop', label: 'Stop', icon: 'flag', color: '#10B981' },
  { key: 'meetup', label: 'Meetup', icon: 'people', color: '#EC4899' },
];

const QUICK_TIMES = ['06:00', '08:00', '09:30', '12:00', '14:00', '16:30', '18:00', '20:00'];

function buildQuickDates(): Array<{ iso: string; label: string }> {
  const out: Array<{ iso: string; label: string }> = [];
  const today = new Date();
  for (let i = 0; i < 7; i++) {
    const d = new Date(today.getFullYear(), today.getMonth(), today.getDate() + i);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const iso = `${yyyy}-${mm}-${dd}`;
    const label =
      i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : formatStopDateLabel(iso) || iso;
    out.push({ iso, label });
  }
  return out;
}

export default function LocationPickerModal({
  visible,
  onClose,
  mode = 'location',
  title,
  initialLocation,
  confirmLabel,
  onConfirmLocation,
  onConfirmStop,
  onConfirmSuggestion,
  viewerActionLabel,
  onViewerAction,
}: LocationPickerModalProps) {
  const { colors, isDark } = useTheme();
  const { isSmall, scaleFont: sf } = useResponsive();
  const insets = useSafeAreaInsets();

  const isViewer = mode === 'viewer';
  const primaryFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';

  const [coords, setCoords] = useState<MapCoords>(
    initialLocation ? { latitude: initialLocation.latitude, longitude: initialLocation.longitude } : DEFAULT_COORDS
  );
  const [zoom, setZoom] = useState<number>(initialLocation ? PICKER_MAP_ZOOM : 5);
  const [selected, setSelected] = useState<LocationSelection | null>(null);
  const [mapDragging, setMapDragging] = useState(false);
  const [resolvingPin, setResolvingPin] = useState(false);
  const [recentering, setRecentering] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<LocationSelection[]>([]);
  const [searching, setSearching] = useState(false);
  const [nearbyPlaces, setNearbyPlaces] = useState<LocationSelection[]>([]);
  const [recentPlaces, setRecentPlaces] = useState<LocationSelection[]>([]);

  // Stop / Suggestion fields
  const [customName, setCustomName] = useState('');
  const [stopDate, setStopDate] = useState('');
  const [stopTime, setStopTime] = useState('');
  const [note, setNote] = useState('');
  const [category, setCategory] = useState<LocationSuggestionCategory>('place');
  const [dateError, setDateError] = useState('');

  const searchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pinReqRef = useRef(0);
  const searchReqRef = useRef(0);

  const quickDates = useMemo(() => buildQuickDates(), []);

  useEffect(() => {
    if (!visible) return;
    setSearchQuery('');
    setSearchResults([]);
    setDateError('');
    setNote(initialLocation?.note || '');
    setStopDate(initialLocation?.date || '');
    setStopTime(initialLocation?.time || '');
    setCategory(initialLocation?.category || 'place');

    if (
      initialLocation &&
      Number.isFinite(initialLocation.latitude) &&
      Number.isFinite(initialLocation.longitude)
    ) {
      const c = { latitude: initialLocation.latitude, longitude: initialLocation.longitude };
      setCoords(c);
      setZoom(PICKER_MAP_ZOOM);
      setCustomName(initialLocation.name || '');
      setSelected({
        label: initialLocation.name,
        title: initialLocation.name,
        subtitle: initialLocation.address || '',
        latitude: c.latitude,
        longitude: c.longitude,
        source: 'map',
      });
    } else {
      setCustomName('');
      setSelected(null);
      setCoords(DEFAULT_COORDS);
      setZoom(5);
      // Try silently grabbing current GPS position if permission already granted, else load recents
      getRecentLocations().then(setRecentPlaces).catch(() => {});
      if (!isViewer) {
        setRecentering(true);
        detectCurrentLocation({ requestPermission: false })
          .then(res => {
            if (res.coords) {
              setCoords(res.coords);
              setZoom(PICKER_MAP_ZOOM);
              if (res.primary) {
                setSelected(res.primary);
                setCustomName(prev => prev || res.primary!.title);
              }
              fetchNearbyPlaces(res.coords.latitude, res.coords.longitude, 6)
                .then(setNearbyPlaces)
                .catch(() => {});
            }
          })
          .catch(() => {})
          .finally(() => setRecentering(false));
      }
    }
  }, [visible, initialLocation, isViewer]);

  useEffect(() => {
    return () => {
      if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
      if (pinDebounceRef.current) clearTimeout(pinDebounceRef.current);
    };
  }, []);

  const handleSearchChange = (text: string) => {
    setSearchQuery(text);
    if (searchDebounceRef.current) clearTimeout(searchDebounceRef.current);
    if (text.trim().length < 2) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const reqId = ++searchReqRef.current;
    searchDebounceRef.current = setTimeout(async () => {
      try {
        const res = await searchPlaces(text.trim(), coords, 6);
        if (searchReqRef.current === reqId) {
          setSearchResults(res);
        }
      } catch {
        if (searchReqRef.current === reqId) setSearchResults([]);
      } finally {
        if (searchReqRef.current === reqId) setSearching(false);
      }
    }, 320);
  };

  const handleSelectCandidate = (item: LocationSelection) => {
    Keyboard.dismiss();
    setSearchQuery('');
    setSearchResults([]);
    setSelected(item);
    setCustomName(item.title || item.label);
    if (item.latitude !== null && item.longitude !== null) {
      setCoords({ latitude: item.latitude, longitude: item.longitude });
      setZoom(PICKER_MAP_ZOOM);
    }
  };

  const handleRegionComplete = useCallback(
    (next: MapCoords) => {
      if (isViewer) return;
      setCoords(next);
      if (pinDebounceRef.current) clearTimeout(pinDebounceRef.current);
      const reqId = ++pinReqRef.current;
      setResolvingPin(true);
      pinDebounceRef.current = setTimeout(async () => {
        try {
          const { primary } = await reverseGeocodeBest(next.latitude, next.longitude);
          if (pinReqRef.current === reqId) {
            const sel: LocationSelection = { ...primary, source: 'map' };
            setSelected(sel);
            setCustomName(sel.title || sel.label);
          }
        } catch {
          if (pinReqRef.current === reqId) {
            setSelected({
              label: `${next.latitude.toFixed(4)}, ${next.longitude.toFixed(4)}`,
              title: 'Pinned Location',
              subtitle: `${next.latitude.toFixed(4)}, ${next.longitude.toFixed(4)}`,
              latitude: next.latitude,
              longitude: next.longitude,
              source: 'map',
            });
          }
        } finally {
          if (pinReqRef.current === reqId) setResolvingPin(false);
        }
      }, 360);
    },
    [isViewer]
  );

  const handleUseMyGps = async () => {
    setRecentering(true);
    try {
      const res = await detectCurrentLocation({ requestPermission: true });
      if (res.coords) {
        setCoords(res.coords);
        setZoom(PICKER_MAP_ZOOM);
        if (res.primary) {
          setSelected(res.primary);
          setCustomName(res.primary.title || res.primary.label);
        }
        fetchNearbyPlaces(res.coords.latitude, res.coords.longitude, 6)
          .then(setNearbyPlaces)
          .catch(() => {});
      }
    } finally {
      setRecentering(false);
    }
  };

  const handleConfirm = () => {
    const finalName = customName.trim() || selected?.title || selected?.label || 'Pinned Location';
    const finalAddress = selected?.subtitle || selected?.label || null;
    const finalLat = selected?.latitude ?? coords.latitude;
    const finalLng = selected?.longitude ?? coords.longitude;

    if (mode === 'stop') {
      const trimmedDate = stopDate.trim();
      if (trimmedDate && !/^\d{4}-\d{2}-\d{2}$/.test(trimmedDate)) {
        setDateError('Use YYYY-MM-DD format (or tap a quick date below).');
        return;
      }
      setDateError('');
      saveRecentLocation({
        label: finalName,
        title: finalName,
        subtitle: finalAddress || '',
        latitude: finalLat,
        longitude: finalLng,
        source: 'map',
      }).catch(() => {});
      onConfirmStop?.({
        name: finalName,
        address: finalAddress,
        latitude: finalLat,
        longitude: finalLng,
        date: trimmedDate || null,
        time: stopTime.trim() || null,
        note: note.trim() || null,
      });
      onClose();
      return;
    }

    if (mode === 'suggestion') {
      saveRecentLocation({
        label: finalName,
        title: finalName,
        subtitle: finalAddress || '',
        latitude: finalLat,
        longitude: finalLng,
        source: 'map',
      }).catch(() => {});
      onConfirmSuggestion?.({
        name: finalName,
        address: finalAddress,
        latitude: finalLat,
        longitude: finalLng,
        category,
        note: note.trim() || null,
        place_type: selected?.placeType || null,
      });
      onClose();
      return;
    }

    const finalSelection: LocationSelection = selected
      ? {
          ...selected,
          label: finalName,
          title: finalName,
          latitude: finalLat,
          longitude: finalLng,
        }
      : {
          label: finalName,
          title: finalName,
          subtitle: finalAddress || `${finalLat.toFixed(4)}, ${finalLng.toFixed(4)}`,
          latitude: finalLat,
          longitude: finalLng,
          source: 'map',
        };
    saveRecentLocation(finalSelection).catch(() => {});
    onConfirmLocation?.(finalSelection);
    onClose();
  };

  const resolvedTitle =
    title ||
    (mode === 'viewer'
      ? initialLocation?.name || 'Location on Map'
      : mode === 'stop'
      ? initialLocation
        ? 'Edit Route Stop'
        : 'Add Route Stop'
      : mode === 'suggestion'
      ? 'Send Location Suggestion'
      : 'Select Location on Map');

  const resolvedConfirmLabel =
    confirmLabel ||
    (mode === 'stop'
      ? initialLocation
        ? 'Save Stop'
        : 'Add Stop to Route'
      : mode === 'suggestion'
      ? 'Send Location'
      : 'Use This Location');

  const suggestionsToShow = searchResults.length > 0 ? searchResults : searchQuery.trim().length >= 2 ? [] : nearbyPlaces.length > 0 ? nearbyPlaces : recentPlaces.slice(0, 4);

  if (!visible) return null;

  return (
    <DraggableBottomSheet
      visible={visible}
      onClose={onClose}
      maxHeight="94%"
      defaultHeight="90%"
      initialHeight="90%"
      sheetStyle={{
        maxWidth: 640,
        alignSelf: 'center',
        width: '100%',
        backgroundColor: colors.card,
        borderTopColor: colors.border,
        paddingBottom: Math.max(insets.bottom, 16) + 8,
        paddingHorizontal: isSmall ? 14 : 18,
      }}
    >
      {/* Header */}
      <View style={styles.header}>
        <View style={{ flex: 1 }}>
          <Text style={[styles.title, { color: colors.text, fontSize: sf(17) }]} numberOfLines={1}>
            {resolvedTitle}
          </Text>
          <Text style={[styles.subtitle, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
            {isViewer
              ? initialLocation?.address || `${coords.latitude.toFixed(4)}, ${coords.longitude.toFixed(4)}`
              : 'Search a place or drag the map to move the pin'}
          </Text>
        </View>
        <TouchableOpacity
          onPress={onClose}
          style={[styles.closeBtn, { backgroundColor: colors.inputBackground }]}
          hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
        >
          <Ionicons name="close" size={20} color={colors.text} />
        </TouchableOpacity>
      </View>

      <ScrollView
        scrollEnabled={!mapDragging}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 18, gap: 12 }}
      >
        {/* Search Bar (non-viewer modes) */}
        {!isViewer && (
          <View>
            <View
              style={[
                styles.searchBar,
                { backgroundColor: colors.inputBackground, borderColor: colors.border },
              ]}
            >
              <Ionicons name="search" size={17} color={colors.textMuted} />
              <TextInput
                style={[styles.searchInput, { color: colors.text, fontSize: sf(14) }]}
                placeholder={isSmall ? 'Search place, city...' : 'Search city, hotel, cafe, landmark...'}
                placeholderTextColor={colors.textMuted}
                value={searchQuery}
                onChangeText={handleSearchChange}
                returnKeyType="search"
              />
              {searching ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : searchQuery.length > 0 ? (
                <TouchableOpacity onPress={() => handleSearchChange('')}>
                  <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                </TouchableOpacity>
              ) : null}
            </View>

            {/* Search results dropdown */}
            {searchResults.length > 0 && (
              <View
                style={[
                  styles.resultsCard,
                  { backgroundColor: colors.cardSecondary, borderColor: colors.border },
                ]}
              >
                {searchResults.map((item, idx) => (
                  <TouchableOpacity
                    key={`${item.label}_${idx}`}
                    style={[
                      styles.resultRow,
                      idx < searchResults.length - 1 && {
                        borderBottomWidth: StyleSheet.hairlineWidth,
                        borderBottomColor: colors.border,
                      },
                    ]}
                    onPress={() => handleSelectCandidate(item)}
                  >
                    <Ionicons
                      name={getPlaceIconName(item.placeType) as any}
                      size={17}
                      color={colors.primary}
                    />
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.resultTitle, { color: colors.text, fontSize: sf(13.5) }]} numberOfLines={1}>
                        {item.title}
                      </Text>
                      {!!item.subtitle && (
                        <Text style={[styles.resultSub, { color: colors.textSecondary, fontSize: sf(11.5) }]} numberOfLines={1}>
                          {item.subtitle}
                        </Text>
                      )}
                    </View>
                    {item.distanceMeters !== null && item.distanceMeters !== undefined && (
                      <Text style={[styles.distText, { color: colors.textMuted, fontSize: sf(11) }]}>
                        {formatDistanceMeters(item.distanceMeters)}
                      </Text>
                    )}
                  </TouchableOpacity>
                ))}
              </View>
            )}
          </View>
        )}

        {/* Interactive Map */}
        <View>
          <LocationMapView
            latitude={coords.latitude}
            longitude={coords.longitude}
            markerCoords={isViewer ? coords : null}
            zoom={zoom}
            height={isViewer ? 300 : mode === 'location' ? 250 : 210}
            borderRadius={14}
            interactive
            showControls
            showPin
            recentering={recentering}
            onZoomChange={setZoom}
            onRegionChangeComplete={isViewer ? undefined : handleRegionComplete}
            onRecenterPress={isViewer ? undefined : handleUseMyGps}
            onInteractionChange={setMapDragging}
          />
          {!isViewer && (
            <View style={[styles.pinStatusRow, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}>
              {resolvingPin ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="pin" size={16} color={colors.primary} />
              )}
              <View style={{ flex: 1 }}>
                <Text style={[styles.pinTitle, { color: colors.text, fontSize: sf(13) }]} numberOfLines={1}>
                  {resolvingPin
                    ? 'Finding place name...'
                    : selected?.title || customName || 'Drag map to pick location'}
                </Text>
                {!!selected?.subtitle && !resolvingPin && (
                  <Text style={[styles.pinSub, { color: colors.textSecondary, fontSize: sf(11) }]} numberOfLines={1}>
                    {selected.subtitle}
                  </Text>
                )}
              </View>
              <Text
                style={[styles.coordBadge, { color: colors.textMuted, fontSize: sf(10.5) }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.72}
              >
                {coords.latitude.toFixed(3)}, {coords.longitude.toFixed(3)}
              </Text>
            </View>
          )}
        </View>

        {/* Nearby / Recent Quick Chips */}
        {!isViewer && searchResults.length === 0 && suggestionsToShow.length > 0 && (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8 }}>
            {suggestionsToShow.map((place, idx) => (
              <TouchableOpacity
                key={`chip_${place.label}_${idx}`}
                style={[
                  styles.quickChip,
                  {
                    backgroundColor:
                      selected?.label === place.label ? colors.primaryLight : colors.inputBackground,
                    borderColor: selected?.label === place.label ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => handleSelectCandidate(place)}
              >
                <Ionicons
                  name={getPlaceIconName(place.placeType) as any}
                  size={13}
                  color={colors.primary}
                />
                <Text
                  style={[styles.quickChipText, { color: colors.text, fontSize: sf(12) }]}
                  numberOfLines={1}
                >
                  {place.title}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        )}

        {/* Custom label & extra fields for Stop / Suggestion */}
        {!isViewer && (mode === 'stop' || mode === 'suggestion') && (
          <View style={{ gap: 10 }}>
            <View>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary, fontSize: sf(12) }]}>
                {mode === 'stop' ? 'Stop Name' : 'Place Name'}
              </Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text, fontSize: sf(14) },
                ]}
                placeholder={mode === 'stop' ? 'e.g. Solang Valley, Rohtang Pass' : 'e.g. Cafe Illiterati'}
                placeholderTextColor={colors.textMuted}
                value={customName}
                onChangeText={setCustomName}
              />
            </View>

            {mode === 'suggestion' && (
              <View>
                <Text style={[styles.fieldLabel, { color: colors.textSecondary, fontSize: sf(12) }]}>
                  Suggestion Type
                </Text>
                <View style={styles.wrapRow}>
                  {SUGGESTION_CATEGORIES.map(cat => {
                    const active = category === cat.key;
                    return (
                      <TouchableOpacity
                        key={cat.key}
                        style={[
                          styles.catChip,
                          {
                            backgroundColor: active ? cat.color : colors.inputBackground,
                            borderColor: active ? cat.color : colors.border,
                          },
                        ]}
                        onPress={() => setCategory(cat.key)}
                      >
                        <Ionicons name={cat.icon} size={13} color={active ? '#FFFFFF' : cat.color} />
                        <Text
                          style={[
                            styles.catChipText,
                            { color: active ? '#FFFFFF' : colors.text, fontSize: sf(12) },
                          ]}
                        >
                          {cat.label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              </View>
            )}

            {mode === 'stop' && (
              <>
                <View style={{ gap: 6 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary, fontSize: sf(12) }]}>
                    Planned Date (Optional · YYYY-MM-DD)
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      {
                        backgroundColor: colors.inputBackground,
                        borderColor: dateError ? colors.danger : colors.border,
                        color: colors.text,
                        fontSize: sf(14),
                      },
                    ]}
                    placeholder="e.g. 2026-12-28"
                    placeholderTextColor={colors.textMuted}
                    value={stopDate}
                    onChangeText={t => {
                      setStopDate(t);
                      if (dateError) setDateError('');
                    }}
                  />
                  {!!dateError && (
                    <Text style={{ color: colors.danger, fontSize: sf(11.5) }}>{dateError}</Text>
                  )}
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {quickDates.map(qd => {
                      const active = stopDate === qd.iso;
                      return (
                        <TouchableOpacity
                          key={qd.iso}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: active ? colors.primary : colors.inputBackground,
                              borderColor: active ? colors.primary : colors.border,
                            },
                          ]}
                          onPress={() => {
                            setStopDate(qd.iso);
                            setDateError('');
                          }}
                        >
                          <Text
                            style={{
                              color: active ? primaryFg : colors.textSecondary,
                              fontSize: sf(11.5),
                              fontWeight: '600',
                            }}
                          >
                            {qd.label}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>

                <View style={{ gap: 6 }}>
                  <Text style={[styles.fieldLabel, { color: colors.textSecondary, fontSize: sf(12) }]}>
                    Planned Time (Optional · 24h HH:mm)
                  </Text>
                  <TextInput
                    style={[
                      styles.input,
                      { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text, fontSize: sf(14) },
                    ]}
                    placeholder="e.g. 09:30 or 18:00"
                    placeholderTextColor={colors.textMuted}
                    value={stopTime}
                    onChangeText={setStopTime}
                  />
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {QUICK_TIMES.map(qt => {
                      const active = stopTime === qt;
                      return (
                        <TouchableOpacity
                          key={qt}
                          style={[
                            styles.miniChip,
                            {
                              backgroundColor: active ? colors.primary : colors.inputBackground,
                              borderColor: active ? colors.primary : colors.border,
                            },
                          ]}
                          onPress={() => setStopTime(qt)}
                        >
                          <Text
                            style={{
                              color: active ? primaryFg : colors.textSecondary,
                              fontSize: sf(11.5),
                              fontWeight: '600',
                            }}
                          >
                            {formatStopTimeLabel(qt)}
                          </Text>
                        </TouchableOpacity>
                      );
                    })}
                  </ScrollView>
                </View>
              </>
            )}

            <View>
              <Text style={[styles.fieldLabel, { color: colors.textSecondary, fontSize: sf(12) }]}>
                {mode === 'suggestion' ? 'Note / Suggestion (Optional)' : 'Notes (Optional)'}
              </Text>
              <TextInput
                style={[
                  styles.input,
                  { backgroundColor: colors.inputBackground, borderColor: colors.border, color: colors.text, fontSize: sf(14) },
                ]}
                placeholder={
                  mode === 'suggestion'
                    ? "e.g. Let's stay here for 2 nights!"
                    : 'e.g. Check-in by 2 PM, book tickets early'
                }
                placeholderTextColor={colors.textMuted}
                value={note}
                onChangeText={setNote}
                multiline
              />
            </View>
          </View>
        )}

        {/* Viewer metadata card */}
        {isViewer && (
          <View style={[styles.viewerCard, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <View style={[styles.viewerIconCircle, { backgroundColor: colors.primaryLight }]}>
                <Ionicons name="location" size={18} color={colors.primary} />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={[styles.viewerName, { color: colors.text, fontSize: sf(15) }]}>
                  {initialLocation?.name || 'Pinned Location'}
                </Text>
                {!!initialLocation?.address && (
                  <Text style={[styles.viewerSub, { color: colors.textSecondary, fontSize: sf(12.5) }]}>
                    {initialLocation.address}
                  </Text>
                )}
              </View>
            </View>
            {!!initialLocation?.note && (
              <Text style={[styles.viewerNote, { color: colors.text, fontSize: sf(13.5) }]}>
                "{initialLocation.note}"
              </Text>
            )}
            <View style={styles.viewerBtnRow}>
              <TouchableOpacity
                style={[styles.secondaryActionBtn, { borderColor: colors.border, backgroundColor: colors.card }]}
                onPress={() => openInExternalMaps(coords.latitude, coords.longitude, initialLocation?.name)}
              >
                <Ionicons name="navigate-outline" size={16} color={colors.primary} />
                <Text style={[styles.secondaryActionText, { color: colors.primary, fontSize: sf(13.5) }]}>
                  Open in Maps
                </Text>
              </TouchableOpacity>
              {onViewerAction && viewerActionLabel && (
                <TouchableOpacity
                  style={[styles.primaryActionBtn, { backgroundColor: colors.primary }]}
                  onPress={onViewerAction}
                >
                  <Ionicons name="add-circle-outline" size={16} color={primaryFg} />
                  <Text style={[styles.primaryActionText, { color: primaryFg, fontSize: sf(13.5) }]}>
                    {viewerActionLabel}
                  </Text>
                </TouchableOpacity>
              )}
            </View>
          </View>
        )}
      </ScrollView>

      {/* Confirm Footer */}
      {!isViewer && (
        <View style={styles.footer}>
          <TouchableOpacity
            style={[styles.cancelBtn, { borderColor: colors.border }]}
            onPress={onClose}
          >
            <Text style={[styles.cancelText, { color: colors.textSecondary, fontSize: sf(14) }]}>
              Cancel
            </Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[
              styles.confirmBtn,
              { backgroundColor: colors.primary },
            ]}
            onPress={handleConfirm}
          >
            <Ionicons
              name={mode === 'suggestion' ? 'send' : 'checkmark-circle'}
              size={17}
              color={primaryFg}
            />
            <Text
              style={[styles.confirmText, { color: primaryFg, fontSize: sf(14) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.75}
            >
              {resolvedConfirmLabel}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </DraggableBottomSheet>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginBottom: 10,
  },
  title: {
    fontWeight: '700',
  },
  subtitle: {
    marginTop: 2,
  },
  closeBtn: {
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
    borderRadius: 12,
    borderWidth: 1,
    minHeight: 42,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 8,
  },
  resultsCard: {
    marginTop: 6,
    borderRadius: 12,
    borderWidth: 1,
    overflow: 'hidden',
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  resultTitle: {
    fontWeight: '600',
  },
  resultSub: {
    marginTop: 1,
  },
  distText: {
    fontWeight: '600',
  },
  pinStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  pinTitle: {
    fontWeight: '600',
  },
  pinSub: {
    marginTop: 1,
  },
  coordBadge: {
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  quickChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    maxWidth: 180,
  },
  quickChipText: {
    fontWeight: '600',
  },
  fieldLabel: {
    fontWeight: '600',
    marginBottom: 4,
  },
  input: {
    borderWidth: 1,
    borderRadius: 11,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  wrapRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  catChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  catChipText: {
    fontWeight: '600',
  },
  miniChip: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 1,
  },
  viewerCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  viewerIconCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  viewerName: {
    fontWeight: '700',
  },
  viewerSub: {
    marginTop: 2,
  },
  viewerNote: {
    fontStyle: 'italic',
  },
  viewerBtnRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  secondaryActionBtn: {
    flex: 1,
    minWidth: 130,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  secondaryActionText: {
    fontWeight: '600',
  },
  primaryActionBtn: {
    flex: 1,
    minWidth: 130,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
  },
  primaryActionText: {
    fontWeight: '700',
  },
  footer: {
    flexDirection: 'row',
    gap: 10,
    paddingTop: 10,
  },
  cancelBtn: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cancelText: {
    fontWeight: '600',
  },
  confirmBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderRadius: 12,
  },
  confirmText: {
    fontWeight: '700',
  },
});
