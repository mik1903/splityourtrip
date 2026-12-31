import React, { useMemo, useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import LocationMapView, { MapPolyline } from './LocationMapView';
import LocationPickerModal from './LocationPickerModal';
import {
  computeBoundsCenterAndZoom,
  computeTotalRouteDistanceMeters,
  createRouteStopId,
  formatRouteDistance,
  formatStopDateTime,
  normalizeRouteStops,
} from '../services/tripRouteService';
import type { TripRouteStop } from '../types/database';

export interface TripRoutePlannerProps {
  stops: TripRouteStop[];
  onChangeStops: (stops: TripRouteStop[]) => void;
  editable?: boolean;
  compact?: boolean;
  mapHeight?: number;
  title?: string;
}

export default function TripRoutePlanner({
  stops,
  onChangeStops,
  editable = true,
  compact = false,
  mapHeight = 160,
  title = 'Trip Route & Schedule',
}: TripRoutePlannerProps) {
  const { colors, isDark } = useTheme();
  const { width, scaleFont: sf } = useResponsive();
  const [pickerVisible, setPickerVisible] = useState(false);
  const [editingStop, setEditingStop] = useState<TripRouteStop | null>(null);

  const normalized = useMemo(() => normalizeRouteStops(stops), [stops]);
  const totalDistance = useMemo(() => computeTotalRouteDistanceMeters(normalized), [normalized]);
  const primaryFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';

  const mapViewportWidth = Math.min(width - 48, 600);
  const bounds = useMemo(
    () =>
      computeBoundsCenterAndZoom(
        normalized.map(s => ({ latitude: s.latitude, longitude: s.longitude })),
        mapViewportWidth,
        mapHeight,
        42
      ),
    [normalized, mapViewportWidth, mapHeight]
  );

  const polylines: MapPolyline[] = useMemo(() => {
    if (normalized.length < 2) return [];
    return [
      {
        id: 'planned-route',
        points: normalized.map(s => ({ latitude: s.latitude, longitude: s.longitude })),
        color: colors.primary || '#4A90E2',
        strokeWidth: 3.5,
        dashed: true,
      },
    ];
  }, [normalized, colors.primary]);

  const handleSaveStop = (draft: Omit<TripRouteStop, 'id' | 'order'>) => {
    if (editingStop) {
      const updated = normalized.map(s =>
        s.id === editingStop.id ? { ...s, ...draft } : s
      );
      onChangeStops(normalizeRouteStops(updated));
    } else {
      const next: TripRouteStop = {
        ...draft,
        id: createRouteStopId(),
        order: normalized.length,
      };
      onChangeStops(normalizeRouteStops([...normalized, next]));
    }
    setEditingStop(null);
  };

  const handleMove = (index: number, direction: -1 | 1) => {
    const target = index + direction;
    if (target < 0 || target >= normalized.length) return;
    const copy = [...normalized];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    onChangeStops(normalizeRouteStops(copy));
  };

  const handleDelete = (stopId: string) => {
    onChangeStops(normalizeRouteStops(normalized.filter(s => s.id !== stopId)));
  };

  return (
    <View style={[styles.card, { backgroundColor: colors.inputBackground, borderColor: colors.border }]}>
      {/* Header */}
      <View style={styles.headerRow}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, flex: 1 }}>
          <View style={[styles.headerIcon, { backgroundColor: colors.primaryLight }]}>
            <Ionicons name="map-outline" size={16} color={colors.primary} />
          </View>
          <View style={{ flex: 1 }}>
            <Text style={[styles.headerTitle, { color: colors.text, fontSize: sf(14) }]} numberOfLines={1}>
              {title}
            </Text>
            <Text style={[styles.headerSub, { color: colors.textSecondary, fontSize: sf(11.5) }]} numberOfLines={1}>
              {normalized.length === 0
                ? editable ? 'Add stops with date & time to plan the route' : 'No stops planned yet'
                : `${normalized.length} ${normalized.length === 1 ? 'stop' : 'stops'}${
                    totalDistance > 0 ? ` · ~${formatRouteDistance(totalDistance)} route` : ''
                  }`}
            </Text>
          </View>
        </View>
        {editable && (
          <TouchableOpacity
            style={[styles.addBtn, { backgroundColor: colors.primary }]}
            onPress={() => {
              setEditingStop(null);
              setPickerVisible(true);
            }}
          >
            <Ionicons name="add" size={15} color={primaryFg} />
            <Text style={[styles.addBtnText, { color: primaryFg, fontSize: sf(12) }]}>Stop</Text>
          </TouchableOpacity>
        )}
      </View>

      {/* Route Preview Map */}
      {normalized.length > 0 && (
        <LocationMapView
          latitude={bounds.center.latitude}
          longitude={bounds.center.longitude}
          zoom={bounds.zoom}
          height={compact ? Math.min(mapHeight, 130) : mapHeight}
          borderRadius={12}
          showPin={false}
          polylines={polylines}
          renderOverlay={({ project }) => (
            <>
              {normalized.map((stop, idx) => {
                const pt = project({ latitude: stop.latitude, longitude: stop.longitude });
                if (!pt) return null;
                return (
                  <TouchableOpacity
                    key={stop.id}
                    activeOpacity={0.85}
                    onPress={() => {
                      if (editable) {
                        setEditingStop(stop);
                        setPickerVisible(true);
                      }
                    }}
                    style={[
                      styles.mapPin,
                      {
                        left: pt.x - 12,
                        top: pt.y - 12,
                        backgroundColor:
                          idx === 0
                            ? '#10B981'
                            : idx === normalized.length - 1
                            ? '#EF4444'
                            : colors.primary,
                        borderColor: isDark ? '#0F172A' : '#FFFFFF',
                      },
                    ]}
                  >
                    <Text
                      style={styles.mapPinText}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                    >
                      {idx + 1}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </>
          )}
        />
      )}

      {/* Ordered Stop List */}
      {normalized.length > 0 && (
        <View style={styles.stopList}>
          {normalized.map((stop, idx) => {
            const dt = formatStopDateTime(stop.date, stop.time);
            const isFirst = idx === 0;
            const isLast = idx === normalized.length - 1;
            const badgeColor = isFirst ? '#10B981' : isLast ? '#EF4444' : colors.primary;
            return (
              <View
                key={stop.id}
                style={[
                  styles.stopRow,
                  { backgroundColor: colors.card, borderColor: colors.border },
                ]}
              >
                <View style={styles.timelineCol}>
                  <View style={[styles.orderCircle, { backgroundColor: badgeColor }]}>
                    <Text
                      style={styles.orderText}
                      numberOfLines={1}
                      adjustsFontSizeToFit
                      minimumFontScale={0.72}
                    >
                      {idx + 1}
                    </Text>
                  </View>
                </View>

                <View style={{ flex: 1, gap: 2 }}>
                  <Text style={[styles.stopName, { color: colors.text, fontSize: sf(13.5) }]} numberOfLines={1}>
                    {stop.name}
                  </Text>
                  {!!stop.address && (
                    <Text style={[styles.stopAddress, { color: colors.textSecondary, fontSize: sf(11.5) }]} numberOfLines={1}>
                      {stop.address}
                    </Text>
                  )}
                  <View style={styles.tagRow}>
                    {!!dt && (
                      <View style={[styles.metaTag, { backgroundColor: colors.primaryLight }]}>
                        <Ionicons name="calendar-outline" size={11} color={colors.primary} />
                        <Text style={[styles.metaTagText, { color: colors.primary, fontSize: sf(10.5) }]}>
                          {dt}
                        </Text>
                      </View>
                    )}
                    {isFirst && (
                      <View style={[styles.metaTag, { backgroundColor: 'rgba(16,185,129,0.14)' }]}>
                        <Text style={[styles.metaTagText, { color: '#10B981', fontSize: sf(10.5) }]}>Start</Text>
                      </View>
                    )}
                    {isLast && normalized.length > 1 && (
                      <View style={[styles.metaTag, { backgroundColor: 'rgba(239,68,68,0.14)' }]}>
                        <Text style={[styles.metaTagText, { color: '#EF4444', fontSize: sf(10.5) }]}>End</Text>
                      </View>
                    )}
                  </View>
                  {!!stop.note && (
                    <Text style={[styles.stopNote, { color: colors.textMuted, fontSize: sf(11) }]} numberOfLines={2}>
                      {stop.note}
                    </Text>
                  )}
                </View>

                {editable && (
                  <View style={styles.actionsCol}>
                    <TouchableOpacity
                      disabled={isFirst}
                      onPress={() => handleMove(idx, -1)}
                      hitSlop={{ top: 6, bottom: 4, left: 6, right: 6 }}
                      style={{ opacity: isFirst ? 0.3 : 1 }}
                    >
                      <Ionicons name="chevron-up" size={16} color={colors.textSecondary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      disabled={isLast}
                      onPress={() => handleMove(idx, 1)}
                      hitSlop={{ top: 4, bottom: 6, left: 6, right: 6 }}
                      style={{ opacity: isLast ? 0.3 : 1 }}
                    >
                      <Ionicons name="chevron-down" size={16} color={colors.textSecondary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => {
                        setEditingStop(stop);
                        setPickerVisible(true);
                      }}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Ionicons name="pencil-outline" size={14} color={colors.primary} />
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={() => handleDelete(stop.id)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Ionicons name="trash-outline" size={14} color={colors.danger} />
                    </TouchableOpacity>
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}

      {pickerVisible && (
        <LocationPickerModal
          visible={pickerVisible}
          onClose={() => {
            setPickerVisible(false);
            setEditingStop(null);
          }}
          mode="stop"
          initialLocation={editingStop}
          onConfirmStop={handleSaveStop}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 10,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  headerIcon: {
    width: 30,
    height: 30,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontWeight: '700',
  },
  headerSub: {
    marginTop: 1,
  },
  addBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 999,
  },
  addBtnText: {
    fontWeight: '700',
  },
  mapPin: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.3,
    shadowRadius: 3,
    elevation: 5,
  },
  mapPinText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  stopList: {
    gap: 8,
  },
  stopRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    padding: 10,
    borderRadius: 11,
    borderWidth: 1,
  },
  timelineCol: {
    paddingTop: 2,
    alignItems: 'center',
  },
  orderCircle: {
    width: 22,
    height: 22,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  orderText: {
    color: '#FFFFFF',
    fontSize: 11,
    fontWeight: '800',
  },
  stopName: {
    fontWeight: '700',
  },
  stopAddress: {},
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 5,
    marginTop: 3,
  },
  metaTag: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
  },
  metaTagText: {
    fontWeight: '600',
  },
  stopNote: {
    marginTop: 2,
    fontStyle: 'italic',
  },
  actionsCol: {
    alignItems: 'center',
    gap: 6,
    paddingLeft: 4,
  },
});
