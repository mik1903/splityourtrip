import React, { useMemo, useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import { formatCurrencyAmount } from '../services/currency';
import { isSpending, spendingTotal } from '../services/spending';
import LocationMapView, { MapPolyline } from './LocationMapView';
import PrivateImage from './PrivateImage';
import TripRoutePlanner from './TripRoutePlanner';
import {
  analyzeRouteExpenses,
  computeBoundsCenterAndZoom,
  computeTotalRouteDistanceMeters,
  formatRouteDistance,
  formatStopDateTime,
  getExpenseImageUri,
  normalizeRouteStops,
  openInExternalMaps,
  StopSpendSummary,
} from '../services/tripRouteService';
import type { Expense, Trip, TripRouteStop } from '../types/database';
import type { MapCoords } from '../services/mapTiles';

type MapFilter = 'all' | 'route' | 'expenses' | 'photos';

export interface TripMapAnalysisProps {
  trip: Trip;
  expenses: Expense[];
  memberNamesMap: Record<string, string>;
  onUpdateRouteStops: (stops: TripRouteStop[]) => Promise<void> | void;
  canEditRoute?: boolean;
}

function getCategoryStyle(category?: string): {
  icon: keyof typeof Ionicons.glyphMap;
  color: string;
} {
  const c = (category || '').toLowerCase();
  if (/(food|dining|meal|restaurant|cafe|snack|lunch|dinner|breakfast|drink)/.test(c)) {
    return { icon: 'restaurant', color: '#F97316' };
  }
  if (/(hotel|stay|lodging|room|resort|hostel|rent|airb)/.test(c)) {
    return { icon: 'bed', color: '#8B5CF6' };
  }
  if (/(fuel|petrol|diesel|gas|car|cab|taxi|uber|ola|transport|travel|flight|train|bus|toll)/.test(c)) {
    return { icon: 'car', color: '#3B82F6' };
  }
  if (/(shop|mall|grocery|market|gift|souvenir)/.test(c)) {
    return { icon: 'bag-handle', color: '#EC4899' };
  }
  if (/(ticket|activity|tour|entry|sight|adventure|museum|park)/.test(c)) {
    return { icon: 'compass', color: '#10B981' };
  }
  return { icon: 'receipt', color: '#0EA5E9' };
}

function compactAmountLabel(amountPaise: number, currency?: string): string {
  const full = formatCurrencyAmount(amountPaise, currency || 'INR');
  const major = amountPaise / 100;
  if (major >= 100000) {
    const symbol = full.replace(/[\d,.\s]+/g, '') || '₹';
    return `${symbol}${(major / 100000).toFixed(1)}L`;
  }
  if (major >= 10000) {
    const symbol = full.replace(/[\d,.\s]+/g, '') || '₹';
    return `${symbol}${Math.round(major / 1000)}k`;
  }
  return full;
}

interface ExpensePinGroup {
  id: string;
  latitude: number;
  longitude: number;
  expenses: Array<Expense & { latitude: number; longitude: number }>;
  totalPaise: number;
  photoUri: string | null;
  primaryExpense: Expense & { latitude: number; longitude: number };
}

export default function TripMapAnalysis({
  trip,
  expenses: tripExpenses,
  memberNamesMap,
  onUpdateRouteStops,
  canEditRoute = true,
}: TripMapAnalysisProps) {
  const router = useRouter();
  const { colors, isDark } = useTheme();
  const { width, isSmall, scaleFont: sf } = useResponsive();

  const [filter, setFilter] = useState<MapFilter>('all');
  const [selectedPinId, setSelectedPinId] = useState<string | null>(null);
  const [selectedStopId, setSelectedStopId] = useState<string | null>(null);
  const [showRouteEditor, setShowRouteEditor] = useState(false);

  const stops = useMemo(() => normalizeRouteStops(trip.route_stops || []), [trip.route_stops]);
  const expenses = useMemo(() => tripExpenses.filter(isSpending), [tripExpenses]);
  const analysis = useMemo(
    () => analyzeRouteExpenses(stops, expenses),
    [stops, expenses]
  );

  const totalTripSpentPaise = useMemo(
    () =>
      spendingTotal(expenses
        .filter(e => !e.is_paused && e.status !== 'paused' && !e.is_disputed)),
    [expenses]
  );

  const routeDistanceMeters = useMemo(() => computeTotalRouteDistanceMeters(stops), [stops]);

  // Group expense pins that share nearly the exact same coordinates (~60m)
  const expensePinGroups = useMemo<ExpensePinGroup[]>(() => {
    const groups: ExpensePinGroup[] = [];
    for (const exp of analysis.mappedExpenses) {
      const existing = groups.find(
        g =>
          Math.abs(g.latitude - exp.latitude) < 0.0006 &&
          Math.abs(g.longitude - exp.longitude) < 0.0006
      );
      const img = getExpenseImageUri(exp);
      if (existing) {
        existing.expenses.push(exp);
        existing.totalPaise += Number(exp.amount) || 0;
        if (!existing.photoUri && img) existing.photoUri = img;
      } else {
        groups.push({
          id: `pin_${exp.id}`,
          latitude: exp.latitude,
          longitude: exp.longitude,
          expenses: [exp],
          totalPaise: Number(exp.amount) || 0,
          photoUri: img,
          primaryExpense: exp,
        });
      }
    }
    return groups;
  }, [analysis.mappedExpenses]);

  const visiblePins = useMemo(() => {
    if (filter === 'route') return [];
    if (filter === 'photos') return expensePinGroups.filter(g => Boolean(g.photoUri));
    return expensePinGroups;
  }, [filter, expensePinGroups]);

  const visibleStops = useMemo(() => {
    if (filter === 'expenses' || filter === 'photos') return [];
    return stops;
  }, [filter, stops]);

  const allCoordsForFit = useMemo<MapCoords[]>(() => {
    const pts: MapCoords[] = [];
    for (const s of stops) pts.push({ latitude: s.latitude, longitude: s.longitude });
    for (const g of expensePinGroups) pts.push({ latitude: g.latitude, longitude: g.longitude });
    if (
      pts.length === 0 &&
      Number.isFinite(Number(trip.destination_latitude)) &&
      Number.isFinite(Number(trip.destination_longitude)) &&
      trip.destination_latitude != null &&
      trip.destination_longitude != null
    ) {
      pts.push({
        latitude: Number(trip.destination_latitude),
        longitude: Number(trip.destination_longitude),
      });
    }
    return pts;
  }, [stops, expensePinGroups, trip.destination_latitude, trip.destination_longitude]);

  const mapHeight = isSmall ? 290 : 350;
  const mapWidth = Math.min(width - (isSmall ? 24 : 32), 808);
  const autoBounds = useMemo(
    () => computeBoundsCenterAndZoom(allCoordsForFit, mapWidth, mapHeight, 58),
    [allCoordsForFit, mapWidth, mapHeight]
  );

  const [manualCamera, setManualCamera] = useState<{ center: MapCoords; zoom: number } | null>(null);
  const activeCenter = manualCamera?.center || autoBounds.center;
  const activeZoom = manualCamera?.zoom || autoBounds.zoom;

  const polylines = useMemo<MapPolyline[]>(() => {
    const lines: MapPolyline[] = [];
    if (visibleStops.length >= 2) {
      lines.push({
        id: 'planned-route',
        points: visibleStops.map(s => ({ latitude: s.latitude, longitude: s.longitude })),
        color: colors.primary || '#4A90E2',
        strokeWidth: 4,
        dashed: false,
        opacity: 0.92,
      });
    }
    return lines;
  }, [visibleStops, colors.primary]);

  const selectedPin = useMemo(
    () => expensePinGroups.find(g => g.id === selectedPinId) || null,
    [expensePinGroups, selectedPinId]
  );
  const selectedStop = useMemo<StopSpendSummary | null>(
    () => analysis.stopSummaries.find(s => s.id === selectedStopId) || null,
    [analysis.stopSummaries, selectedStopId]
  );

  const isTripEnded = trip.status === 'settled' || trip.status === 'archived';
  const primaryFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';
  const photoPinCount = expensePinGroups.filter(g => Boolean(g.photoUri)).length;

  const handleFocusStop = (summary: StopSpendSummary) => {
    setSelectedPinId(null);
    setSelectedStopId(summary.id);
    setManualCamera({
      center: { latitude: summary.latitude, longitude: summary.longitude },
      zoom: 14,
    });
  };

  const handleFitRoute = () => {
    setManualCamera(null);
    setSelectedPinId(null);
    setSelectedStopId(null);
  };

  const hasAnyMapData = allCoordsForFit.length > 0;

  return (
    <ScrollView
      showsVerticalScrollIndicator={false}
      contentContainerStyle={[
        styles.content,
        {
          maxWidth: 840,
          width: '100%',
          alignSelf: 'center',
          paddingHorizontal: isSmall ? 12 : 16,
        },
      ]}
    >
      {/* Post-Trip Completion Banner */}
      {isTripEnded && (
        <View
          style={[
            styles.endedBanner,
            {
              backgroundColor: isDark ? 'rgba(16,185,129,0.14)' : '#ECFDF5',
              borderColor: '#10B981',
            },
          ]}
        >
          <Ionicons name="checkmark-done-circle" size={22} color="#10B981" />
          <View style={{ flex: 1 }}>
            <Text style={[styles.endedTitle, { color: colors.text, fontSize: sf(14) }]}>
              Trip Complete · Route Expense Analysis
            </Text>
            <Text style={[styles.endedSub, { color: colors.textSecondary, fontSize: sf(12) }]}>
              Explore every rupee spent along your route with photo location pins.
            </Text>
          </View>
        </View>
      )}

      {/* Hero Stats Matrix (2x2 on <360px, 4-column row on >=360px) */}
      <View
        style={[
          styles.statsMatrix,
          {
            flexWrap: width < 360 ? 'wrap' : 'nowrap',
          },
        ]}
      >
        {[
          {
            label: 'Total Spend',
            value: formatCurrencyAmount(totalTripSpentPaise, trip.currency),
            icon: 'wallet-outline' as const,
            color: colors.primary,
          },
          {
            label: 'Mapped Bills',
            value: `${analysis.mappedExpenses.length}/${expenses.length}`,
            icon: 'location-outline' as const,
            color: '#10B981',
          },
          {
            label: 'Route Stops',
            value: String(stops.length),
            icon: 'flag-outline' as const,
            color: '#F97316',
          },
          {
            label: 'Distance',
            value: routeDistanceMeters > 0 ? formatRouteDistance(routeDistanceMeters) : '—',
            icon: 'navigate-outline' as const,
            color: '#8B5CF6',
          },
        ].map(stat => (
          <View
            key={stat.label}
            style={[
              styles.statCard,
              {
                backgroundColor: colors.card,
                borderColor: colors.border,
                width: width < 360 ? '48%' : undefined,
                flex: width < 360 ? undefined : 1,
              },
            ]}
          >
            <Ionicons name={stat.icon} size={15} color={stat.color} />
            <Text
              style={[styles.statValue, { color: colors.text, fontSize: sf(14.5) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {stat.value}
            </Text>
            <Text style={[styles.statLabel, { color: colors.textSecondary, fontSize: sf(10.5) }]} numberOfLines={1}>
              {stat.label}
            </Text>
          </View>
        ))}
      </View>

      {/* Filter Pills + Manage Route Action */}
      <View style={styles.filterRow}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 7, flexGrow: 1 }}>
          {(
            [
              { key: 'all', label: 'All' },
              { key: 'route', label: `Route (${stops.length})` },
              { key: 'expenses', label: `Expenses (${expensePinGroups.length})` },
              { key: 'photos', label: `Photos (${photoPinCount})` },
            ] as Array<{ key: MapFilter; label: string }>
          ).map(tab => {
            const active = filter === tab.key;
            return (
              <TouchableOpacity
                key={tab.key}
                style={[
                  styles.filterPill,
                  {
                    backgroundColor: active ? colors.primary : colors.card,
                    borderColor: active ? colors.primary : colors.border,
                  },
                ]}
                onPress={() => setFilter(tab.key)}
              >
                <Text
                  style={[
                    styles.filterPillText,
                    { color: active ? primaryFg : colors.textSecondary, fontSize: sf(12) },
                  ]}
                  numberOfLines={1}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        <TouchableOpacity
          style={[
            styles.editRouteBtn,
            { backgroundColor: colors.primaryLight, borderColor: colors.primary },
          ]}
          onPress={() => setShowRouteEditor(v => !v)}
        >
          <Ionicons name={showRouteEditor ? 'map' : canEditRoute ? 'create-outline' : 'eye-outline'} size={14} color={colors.primary} />
          <Text style={[styles.editRouteText, { color: colors.primary, fontSize: sf(12) }]}>
            {canEditRoute
              ? showRouteEditor ? 'Hide Editor' : 'Edit Route'
              : showRouteEditor ? 'Hide Route' : 'View Route'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* Main Interactive Analysis Map with Google-Style Photo Pins */}
      <View style={styles.mapWrapper}>
        {hasAnyMapData ? (
          <LocationMapView
            latitude={activeCenter.latitude}
            longitude={activeCenter.longitude}
            zoom={activeZoom}
            height={mapHeight}
            borderRadius={16}
            interactive
            disableTapToRecenter
            showControls
            showPin={false}
            polylines={polylines}
            onZoomChange={z => setManualCamera({ center: activeCenter, zoom: z })}
            onRegionChangeComplete={c => setManualCamera({ center: c, zoom: activeZoom })}
            renderOverlay={({ project }) => (
              <>
                {/* Numbered Planned Route Stop Markers */}
                {visibleStops.map((stop, idx) => {
                  const pt = project({ latitude: stop.latitude, longitude: stop.longitude });
                  if (!pt) return null;
                  const isFirst = idx === 0;
                  const isLast = idx === visibleStops.length - 1;
                  const isSelected = selectedStopId === stop.id;
                  const bg = isFirst ? '#10B981' : isLast && visibleStops.length > 1 ? '#EF4444' : colors.primary;
                  return (
                    <TouchableOpacity
                      key={`stop_${stop.id}`}
                      activeOpacity={0.85}
                      onPress={() => {
                        const match = analysis.stopSummaries.find(s => s.id === stop.id);
                        if (match) handleFocusStop(match);
                      }}
                      style={[
                        styles.stopMarkerWrap,
                        {
                          left: pt.x - (isSelected ? 16 : 13),
                          top: pt.y - (isSelected ? 16 : 13),
                          zIndex: isSelected ? 40 : 15,
                        },
                      ]}
                    >
                      <View
                        style={[
                          styles.stopMarkerCircle,
                          {
                            width: isSelected ? 32 : 26,
                            height: isSelected ? 32 : 26,
                            borderRadius: isSelected ? 16 : 13,
                            backgroundColor: bg,
                            borderColor: isDark ? '#0F172A' : '#FFFFFF',
                          },
                        ]}
                      >
                        <Text
                          style={styles.stopMarkerText}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {idx + 1}
                        </Text>
                      </View>
                    </TouchableOpacity>
                  );
                })}

                {/* Expense Location Pins (Google-Style Photo Avatar Pin when image attached!) */}
                {visiblePins.map(group => {
                  const pt = project({ latitude: group.latitude, longitude: group.longitude });
                  if (!pt) return null;
                  const isSelected = selectedPinId === group.id;
                  const cat = getCategoryStyle(group.primaryExpense.category);
                  const hasPhoto = Boolean(group.photoUri);
                  const pinSize = hasPhoto ? (isSelected ? 54 : 46) : isSelected ? 42 : 36;
                  const stemH = 9;
                  const totalH = pinSize + stemH;

                  return (
                    <TouchableOpacity
                      key={group.id}
                      activeOpacity={0.9}
                      onPress={() => {
                        setSelectedStopId(null);
                        setSelectedPinId(group.id);
                        setManualCamera({
                          center: { latitude: group.latitude, longitude: group.longitude },
                          zoom: Math.max(activeZoom, 14),
                        });
                      }}
                      style={[
                        styles.expensePinAnchor,
                        {
                          left: pt.x - pinSize / 2 - 14,
                          top: pt.y - totalH - 18,
                          width: pinSize + 28,
                          zIndex: isSelected ? 60 : hasPhoto ? 35 : 25,
                        },
                      ]}
                    >
                      {/* Floating Amount Chip Above Pin */}
                      <View
                        style={[
                          styles.pinAmountPill,
                          {
                            backgroundColor: isSelected
                              ? colors.primary
                              : isDark
                              ? 'rgba(15,23,42,0.92)'
                              : 'rgba(255,255,255,0.96)',
                            borderColor: isSelected ? colors.primary : colors.border,
                          },
                        ]}
                      >
                        <Text
                          style={[
                            styles.pinAmountText,
                            { color: isSelected ? primaryFg : colors.text },
                          ]}
                          numberOfLines={1}
                          adjustsFontSizeToFit
                          minimumFontScale={0.72}
                        >
                          {compactAmountLabel(group.totalPaise, trip.currency)}
                        </Text>
                      </View>

                      {/* Google-Style Photo Pin or Category Icon Pin */}
                      <View style={{ alignItems: 'center' }}>
                        <View
                          style={[
                            styles.photoPinFrame,
                            {
                              width: pinSize,
                              height: pinSize,
                              borderRadius: pinSize / 2,
                              backgroundColor: hasPhoto ? (isDark ? '#1E293B' : '#FFFFFF') : cat.color,
                              borderColor: isSelected ? colors.primary : '#FFFFFF',
                              borderWidth: isSelected ? 3.5 : 2.5,
                            },
                          ]}
                        >
                          {hasPhoto && group.photoUri ? (
                            <PrivateImage
                              source={{ uri: group.photoUri }}
                              style={{
                                width: pinSize - 5,
                                height: pinSize - 5,
                                borderRadius: (pinSize - 5) / 2,
                              }}
                              resizeMode="cover"
                            />
                          ) : (
                            <Ionicons name={cat.icon} size={isSelected ? 20 : 17} color="#FFFFFF" />
                          )}

                          {/* Multi-Expense Count Badge */}
                          {group.expenses.length > 1 && (
                            <View style={[styles.countBadge, { backgroundColor: colors.danger }]}>
                              <Text style={styles.countBadgeText} numberOfLines={1}>
                                {group.expenses.length}
                              </Text>
                            </View>
                          )}
                        </View>

                        {/* Teardrop Pointer Triangle */}
                        <View
                          style={[
                            styles.pinPointer,
                            {
                              borderTopColor: isSelected
                                ? colors.primary
                                : hasPhoto
                                ? '#FFFFFF'
                                : cat.color,
                            },
                          ]}
                        />
                      </View>
                    </TouchableOpacity>
                  );
                })}
              </>
            )}
          >
            {/* Fit All Route Button */}
            <TouchableOpacity
              style={[
                styles.fitBtn,
                {
                  backgroundColor: isDark ? 'rgba(20,26,36,0.9)' : 'rgba(255,255,255,0.94)',
                  borderColor: colors.border,
                },
              ]}
              onPress={handleFitRoute}
            >
              <Ionicons name="scan-outline" size={14} color={colors.primary} />
              <Text style={[styles.fitBtnText, { color: colors.text, fontSize: sf(11) }]}>Fit All</Text>
            </TouchableOpacity>
          </LocationMapView>
        ) : (
          <View style={[styles.emptyMapCard, { backgroundColor: colors.card, borderColor: colors.border }]}>
            <Ionicons name="map-outline" size={38} color={colors.textMuted} />
            <Text style={[styles.emptyMapTitle, { color: colors.text, fontSize: sf(15) }]}>
              No Route or Location Pins Yet
            </Text>
            <Text style={[styles.emptyMapSub, { color: colors.textSecondary, fontSize: sf(12.5) }]}>
              {canEditRoute
                ? 'Add stops to plan your trip route, or tag locations & photos when adding expenses to see them pinned here.'
                : 'Only trip admins can plan the route. Tag locations & photos when adding expenses to see them pinned here.'}
            </Text>
            {canEditRoute && (
              <TouchableOpacity
                style={[styles.emptyMapBtn, { backgroundColor: colors.primary }]}
                onPress={() => setShowRouteEditor(true)}
              >
                <Ionicons name="add-circle-outline" size={16} color={primaryFg} />
                <Text style={[styles.emptyMapBtnText, { color: primaryFg, fontSize: sf(13.5) }]}>
                  Plan Trip Route
                </Text>
              </TouchableOpacity>
            )}
          </View>
        )}
      </View>

      {/* Selected Expense Pin Popup Card */}
      {selectedPin && (
        <View style={[styles.detailCard, { backgroundColor: colors.card, borderColor: colors.primary }]}>
          <View style={styles.detailHeader}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, flex: 1 }}>
              {selectedPin.photoUri ? (
                <PrivateImage
                  source={{ uri: selectedPin.photoUri }}
                  style={styles.detailThumb}
                  resizeMode="cover"
                />
              ) : (
                <View
                  style={[
                    styles.detailIconBox,
                    { backgroundColor: getCategoryStyle(selectedPin.primaryExpense.category).color },
                  ]}
                >
                  <Ionicons
                    name={getCategoryStyle(selectedPin.primaryExpense.category).icon}
                    size={20}
                    color="#FFFFFF"
                  />
                </View>
              )}
              <View style={{ flex: 1 }}>
                <Text style={[styles.detailTitle, { color: colors.text, fontSize: sf(14.5) }]} numberOfLines={1}>
                  {selectedPin.expenses.length === 1
                    ? selectedPin.primaryExpense.description
                    : `${selectedPin.expenses.length} expenses here`}
                </Text>
                <Text style={[styles.detailSub, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
                  {selectedPin.primaryExpense.location ||
                    `${selectedPin.latitude.toFixed(4)}, ${selectedPin.longitude.toFixed(4)}`}
                </Text>
              </View>
            </View>
            <Text
              style={[styles.detailAmount, { color: colors.primary, fontSize: sf(15) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {formatCurrencyAmount(selectedPin.totalPaise, trip.currency)}
            </Text>
            <TouchableOpacity onPress={() => setSelectedPinId(null)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          </View>

          {selectedPin.expenses.map(exp => {
            const payer = exp.payerName || memberNamesMap[exp.paid_by] || 'Member';
            return (
              <TouchableOpacity
                key={exp.id}
                style={[styles.miniExpRow, { backgroundColor: colors.inputBackground }]}
                onPress={() => router.push(`/trip/${trip.id}/expense/${exp.id}` as any)}
              >
                <View style={{ flex: 1 }}>
                  <Text style={{ color: colors.text, fontWeight: '600', fontSize: sf(13) }} numberOfLines={1}>
                    {exp.description}
                  </Text>
                  <Text style={{ color: colors.textSecondary, fontSize: sf(11) }} numberOfLines={1}>
                    Paid by {payer} · {exp.category || 'Expense'}
                  </Text>
                </View>
                <Text
                  style={{ color: colors.text, fontWeight: '700', fontSize: sf(13) }}
                  numberOfLines={1}
                  adjustsFontSizeToFit
                  minimumFontScale={0.72}
                >
                  {formatCurrencyAmount(exp.amount, trip.currency)}
                </Text>
                <Ionicons name="chevron-forward" size={14} color={colors.textMuted} />
              </TouchableOpacity>
            );
          })}

          <TouchableOpacity
            style={[styles.openMapsRow, { borderColor: colors.border }]}
            onPress={() =>
              openInExternalMaps(
                selectedPin.latitude,
                selectedPin.longitude,
                selectedPin.primaryExpense.location || selectedPin.primaryExpense.description
              )
            }
          >
            <Ionicons name="navigate-outline" size={15} color={colors.primary} />
            <Text style={{ color: colors.primary, fontWeight: '600', fontSize: sf(12.5) }}>
              Open Pin in Maps
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Selected Stop Popup Card */}
      {selectedStop && (
        <View style={[styles.detailCard, { backgroundColor: colors.card, borderColor: colors.primary }]}>
          <View style={styles.detailHeader}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.detailTitle, { color: colors.text, fontSize: sf(15) }]} numberOfLines={1}>
                {selectedStop.isPlannedStop ? `Stop #${selectedStop.stopOrder}: ` : ''}
                {selectedStop.name}
              </Text>
              <Text style={[styles.detailSub, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={1}>
                {formatStopDateTime(selectedStop.date, selectedStop.time) || selectedStop.address || 'Route location'}
              </Text>
            </View>
            <Text
              style={[styles.detailAmount, { color: colors.primary, fontSize: sf(15) }]}
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
            >
              {formatCurrencyAmount(selectedStop.totalPaise, trip.currency)}
            </Text>
            <TouchableOpacity onPress={() => setSelectedStopId(null)}>
              <Ionicons name="close" size={18} color={colors.textMuted} />
            </TouchableOpacity>
          </View>
          <Text style={{ color: colors.textSecondary, fontSize: sf(12) }}>
            {selectedStop.expenses.length} {selectedStop.expenses.length === 1 ? 'expense' : 'expenses'} recorded around this location.
          </Text>
          <TouchableOpacity
            style={[styles.openMapsRow, { borderColor: colors.border }]}
            onPress={() => openInExternalMaps(selectedStop.latitude, selectedStop.longitude, selectedStop.name)}
          >
            <Ionicons name="navigate-outline" size={15} color={colors.primary} />
            <Text style={{ color: colors.primary, fontWeight: '600', fontSize: sf(12.5) }}>
              Open Stop in Maps
            </Text>
          </TouchableOpacity>
        </View>
      )}

      {/* Inline Route Editor */}
      {showRouteEditor && !canEditRoute && (
        <Text style={{ color: colors.textSecondary, fontSize: sf(12.5) }}>
          Only trip admins can change the route.
        </Text>
      )}
      {showRouteEditor && (
        <TripRoutePlanner
          stops={stops}
          onChangeStops={next => void onUpdateRouteStops(next)}
          editable={canEditRoute}
          mapHeight={160}
          title={canEditRoute ? 'Manage Trip Route' : 'Trip Route'}
        />
      )}

      {/* Spending Along Route Breakdown */}
      {analysis.stopSummaries.length > 0 && (
        <View style={{ gap: 10 }}>
          <Text style={[styles.sectionTitle, { color: colors.text, fontSize: sf(15) }]}>
            Spending Along Route
          </Text>
          {analysis.stopSummaries.map(stop => {
            const sharePct =
              analysis.totalMappedPaise > 0
                ? Math.round((stop.totalPaise / analysis.totalMappedPaise) * 100)
                : 0;
            const dt = formatStopDateTime(stop.date, stop.time);
            return (
              <TouchableOpacity
                key={stop.id}
                activeOpacity={0.85}
                onPress={() => handleFocusStop(stop)}
                style={[
                  styles.stopSummaryCard,
                  {
                    backgroundColor: colors.card,
                    borderColor: selectedStopId === stop.id ? colors.primary : colors.border,
                  },
                ]}
              >
                <View style={styles.stopSummaryTop}>
                  <View
                    style={[
                      styles.stopBadge,
                      {
                        backgroundColor: stop.isPlannedStop ? colors.primary : '#64748B',
                      },
                    ]}
                  >
                    {stop.isPlannedStop ? (
                      <Text style={styles.stopBadgeText}>{stop.stopOrder}</Text>
                    ) : (
                      <Ionicons name="pin" size={12} color="#FFFFFF" />
                    )}
                  </View>
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.stopName, { color: colors.text, fontSize: sf(14) }]} numberOfLines={1}>
                      {stop.name}
                    </Text>
                    <View style={styles.tagRow}>
                      {!!dt && (
                        <Text style={[styles.stopMeta, { color: colors.primary, fontSize: sf(11) }]}>
                          {dt}
                        </Text>
                      )}
                      <Text style={[styles.stopMeta, { color: colors.textSecondary, fontSize: sf(11) }]}>
                        {stop.expenses.length} {stop.expenses.length === 1 ? 'expense' : 'expenses'}
                        {sharePct > 0 ? ` · ${sharePct}%` : ''}
                      </Text>
                    </View>
                  </View>
                  <Text
                    style={[styles.stopSpendAmt, { color: colors.text, fontSize: sf(14.5) }]}
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                  >
                    {formatCurrencyAmount(stop.totalPaise, trip.currency)}
                  </Text>
                </View>

                <View style={[styles.barTrack, { backgroundColor: colors.inputBackground }]}>
                  <View
                    style={[
                      styles.barFill,
                      {
                        width: `${Math.min(100, sharePct)}%`,
                        backgroundColor: stop.isPlannedStop ? colors.primary : '#64748B',
                      },
                    ]}
                  />
                </View>

                {stop.photoUris.length > 0 && (
                  <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
                    {stop.photoUris.slice(0, 6).map((uri, idx) => (
                      <PrivateImage
                        key={`${stop.id}_img_${idx}`}
                        source={{ uri }}
                        style={styles.stopPhotoThumb}
                        resizeMode="cover"
                      />
                    ))}
                  </ScrollView>
                )}
              </TouchableOpacity>
            );
          })}
        </View>
      )}

      {/* Unmapped Expenses Reminder */}
      {analysis.unmappedExpenses.length > 0 && (
        <View
          style={[
            styles.unmappedCard,
            { backgroundColor: colors.inputBackground, borderColor: colors.border },
          ]}
        >
          <Ionicons name="information-circle-outline" size={18} color={colors.textSecondary} />
          <Text style={[styles.unmappedText, { color: colors.textSecondary, fontSize: sf(12) }]}>
            {analysis.unmappedExpenses.length}{' '}
            {analysis.unmappedExpenses.length === 1 ? 'expense has' : 'expenses have'} no map location yet. Edit an expense to pin its location & receipt photo on this map.
          </Text>
        </View>
      )}

      <View style={{ height: 40 }} />
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    paddingTop: 12,
    paddingBottom: 32,
    gap: 12,
  },
  endedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 14,
    borderWidth: 1,
  },
  endedTitle: {
    fontWeight: '700',
  },
  endedSub: {
    marginTop: 1,
  },
  statsMatrix: {
    flexDirection: 'row',
    gap: 8,
    justifyContent: 'space-between',
  },
  statCard: {
    borderWidth: 1,
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 8,
    alignItems: 'center',
    gap: 2,
  },
  statValue: {
    fontWeight: '800',
  },
  statLabel: {
    fontWeight: '600',
  },
  filterRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  filterPill: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  filterPillText: {
    fontWeight: '700',
  },
  editRouteBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
  },
  editRouteText: {
    fontWeight: '700',
  },
  mapWrapper: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  fitBtn: {
    position: 'absolute',
    left: 8,
    top: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 9,
    borderWidth: 1,
    elevation: 4,
  },
  fitBtnText: {
    fontWeight: '700',
  },
  stopMarkerWrap: {
    position: 'absolute',
  },
  stopMarkerCircle: {
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.35,
    shadowRadius: 3,
    elevation: 6,
  },
  stopMarkerText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '800',
  },
  expensePinAnchor: {
    position: 'absolute',
    alignItems: 'center',
  },
  pinAmountPill: {
    paddingHorizontal: 6,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1,
    marginBottom: 2,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.25,
    shadowRadius: 2,
    elevation: 4,
  },
  pinAmountText: {
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  photoPinFrame: {
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.38,
    shadowRadius: 5,
    elevation: 8,
    overflow: 'visible',
  },
  pinPointer: {
    width: 0,
    height: 0,
    borderLeftWidth: 7,
    borderRightWidth: 7,
    borderTopWidth: 9,
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    marginTop: -2,
  },
  countBadge: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
  },
  countBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  emptyMapCard: {
    borderWidth: 1,
    borderRadius: 16,
    padding: 24,
    alignItems: 'center',
    gap: 8,
  },
  emptyMapTitle: {
    fontWeight: '700',
    textAlign: 'center',
  },
  emptyMapSub: {
    textAlign: 'center',
    maxWidth: 320,
  },
  emptyMapBtn: {
    marginTop: 4,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
  },
  emptyMapBtnText: {
    fontWeight: '700',
  },
  detailCard: {
    borderWidth: 1.5,
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  detailHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  detailThumb: {
    width: 44,
    height: 44,
    borderRadius: 10,
  },
  detailIconBox: {
    width: 42,
    height: 42,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailTitle: {
    fontWeight: '700',
  },
  detailSub: {
    marginTop: 1,
  },
  detailAmount: {
    fontWeight: '800',
  },
  miniExpRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  openMapsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  sectionTitle: {
    fontWeight: '700',
  },
  stopSummaryCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: 12,
    gap: 8,
  },
  stopSummaryTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  stopBadge: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stopBadgeText: {
    color: '#FFFFFF',
    fontSize: 11.5,
    fontWeight: '800',
  },
  stopName: {
    fontWeight: '700',
  },
  tagRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginTop: 1,
  },
  stopMeta: {
    fontWeight: '600',
  },
  stopSpendAmt: {
    fontWeight: '800',
  },
  barTrack: {
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  barFill: {
    height: 6,
    borderRadius: 3,
  },
  stopPhotoThumb: {
    width: 44,
    height: 44,
    borderRadius: 8,
  },
  unmappedCard: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  unmappedText: {
    flex: 1,
  },
});
