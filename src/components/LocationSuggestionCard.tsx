import React, { useState } from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import LocationMapView from './LocationMapView';
import LocationPickerModal from './LocationPickerModal';
import { openInExternalMaps } from '../services/tripRouteService';
import type { LocationSuggestionCategory, LocationSuggestionData } from '../types/database';

const CATEGORY_META: Record<
  LocationSuggestionCategory,
  { label: string; icon: keyof typeof Ionicons.glyphMap; color: string }
> = {
  place: { label: 'Place Suggestion', icon: 'location', color: '#3B82F6' },
  stay: { label: 'Stay Suggestion', icon: 'bed', color: '#8B5CF6' },
  food: { label: 'Food Suggestion', icon: 'restaurant', color: '#F97316' },
  stop: { label: 'Route Stop Idea', icon: 'flag', color: '#10B981' },
  meetup: { label: 'Meetup Point', icon: 'people', color: '#EC4899' },
};

export interface LocationSuggestionCardProps {
  data: LocationSuggestionData;
  isMine: boolean;
  isGroup: boolean;
  senderName?: string;
  timeText: string;
  ticks?: React.ReactNode;
  canAddToRoute?: boolean;
  onAddToRoute?: (data: LocationSuggestionData) => Promise<void> | void;
}

export default function LocationSuggestionCard({
  data,
  isMine,
  isGroup,
  senderName,
  timeText,
  ticks,
  canAddToRoute = true,
  onAddToRoute,
}: LocationSuggestionCardProps) {
  const { colors, isDark } = useTheme();
  const { isSmall, scaleFont: sf } = useResponsive();
  const [viewerOpen, setViewerOpen] = useState(false);
  const [added, setAdded] = useState(false);
  const [adding, setAdding] = useState(false);

  const cat = CATEGORY_META[data.category || 'place'] || CATEGORY_META.place;
  const primaryFg = isDark ? (colors.textOnSilver || '#B5504F') : '#FFFFFF';

  const handleAdd = async () => {
    if (!onAddToRoute || added || adding) return;
    setAdding(true);
    try {
      await onAddToRoute(data);
      setAdded(true);
    } finally {
      setAdding(false);
    }
  };

  return (
    <View
      style={[
        styles.wrapper,
        isMine ? styles.alignRight : styles.alignLeft,
      ]}
    >
      <View
        style={[
          styles.card,
          {
            width: isSmall ? '92%' : '82%',
            maxWidth: 320,
            backgroundColor: colors.card,
            borderColor: isMine ? colors.primary : colors.border,
            borderWidth: isMine ? 1.5 : 1,
          },
        ]}
      >
        {isGroup && !isMine && !!senderName && (
          <Text style={[styles.senderName, { color: colors.primary, fontSize: sf(11.5) }]} numberOfLines={1}>
            {senderName}
          </Text>
        )}

        {/* Category Header Badge */}
        <View style={styles.badgeRow}>
          <View style={[styles.catBadge, { backgroundColor: `${cat.color}1F` }]}>
            <Ionicons name={cat.icon} size={12} color={cat.color} />
            <Text style={[styles.catBadgeText, { color: cat.color, fontSize: sf(11) }]}>
              {cat.label}
            </Text>
          </View>
        </View>

        {/* Mini Map Preview */}
        <TouchableOpacity activeOpacity={0.88} onPress={() => setViewerOpen(true)}>
          <LocationMapView
            latitude={data.latitude}
            longitude={data.longitude}
            markerCoords={{ latitude: data.latitude, longitude: data.longitude }}
            zoom={14}
            height={118}
            borderRadius={11}
            showControls={false}
          />
        </TouchableOpacity>

        {/* Location Details */}
        <View style={styles.infoBlock}>
          <Text style={[styles.placeName, { color: colors.text, fontSize: sf(14.5) }]} numberOfLines={2}>
            {data.name}
          </Text>
          {!!data.address && (
            <Text style={[styles.address, { color: colors.textSecondary, fontSize: sf(12) }]} numberOfLines={2}>
              {data.address}
            </Text>
          )}
          {!!data.note && (
            <View style={[styles.noteBox, { backgroundColor: colors.inputBackground }]}>
              <Text style={[styles.noteText, { color: colors.text, fontSize: sf(12.5) }]}>
                "{data.note}"
              </Text>
            </View>
          )}
        </View>

        {/* Actions */}
        <View style={styles.actionsRow}>
          <TouchableOpacity
            style={[styles.secondaryBtn, { borderColor: colors.border, backgroundColor: colors.inputBackground }]}
            onPress={() => openInExternalMaps(data.latitude, data.longitude, data.name)}
          >
            <Ionicons name="navigate-outline" size={14} color={colors.primary} />
            <Text style={[styles.secondaryBtnText, { color: colors.primary, fontSize: sf(12) }]} numberOfLines={1}>
              Maps
            </Text>
          </TouchableOpacity>

          {canAddToRoute && onAddToRoute && (
            <TouchableOpacity
              style={[
                styles.primaryBtn,
                { backgroundColor: added ? colors.success : colors.primary },
              ]}
              onPress={handleAdd}
              disabled={added || adding}
            >
              <Ionicons
                name={added ? 'checkmark-circle' : 'add-circle-outline'}
                size={14}
                color={added ? '#FFFFFF' : primaryFg}
              />
              <Text
                style={[styles.primaryBtnText, { color: added ? '#FFFFFF' : primaryFg, fontSize: sf(12) }]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.75}
              >
                {added ? 'Added to Route' : 'Add to Route'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {/* Footer Time + Ticks */}
        <View style={styles.footerRow}>
          <TouchableOpacity onPress={() => setViewerOpen(true)}>
            <Text style={[styles.viewMapLink, { color: colors.primary, fontSize: sf(11) }]}>
              Expand map
            </Text>
          </TouchableOpacity>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Text style={[styles.timeText, { color: colors.textMuted, fontSize: sf(10.5) }]}>
              {timeText}
            </Text>
            {ticks}
          </View>
        </View>
      </View>

      {viewerOpen && (
        <LocationPickerModal
          visible={viewerOpen}
          onClose={() => setViewerOpen(false)}
          mode="viewer"
          initialLocation={{
            name: data.name,
            address: data.address,
            latitude: data.latitude,
            longitude: data.longitude,
            note: data.note,
            category: data.category,
          }}
          viewerActionLabel={canAddToRoute && onAddToRoute && !added ? 'Add to Route' : undefined}
          onViewerAction={
            canAddToRoute && onAddToRoute && !added
              ? async () => {
                  await handleAdd();
                  setViewerOpen(false);
                }
              : undefined
          }
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: '100%',
    marginVertical: 5,
    paddingHorizontal: 2,
  },
  alignRight: {
    alignItems: 'flex-end',
  },
  alignLeft: {
    alignItems: 'flex-start',
  },
  card: {
    borderRadius: 16,
    padding: 10,
    gap: 8,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 4,
    elevation: 2,
  },
  senderName: {
    fontWeight: '700',
    paddingHorizontal: 2,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  catBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 999,
  },
  catBadgeText: {
    fontWeight: '700',
  },
  infoBlock: {
    gap: 3,
    paddingHorizontal: 2,
  },
  placeName: {
    fontWeight: '700',
  },
  address: {},
  noteBox: {
    marginTop: 4,
    paddingHorizontal: 9,
    paddingVertical: 6,
    borderRadius: 9,
  },
  noteText: {
    fontStyle: 'italic',
  },
  actionsRow: {
    flexDirection: 'row',
    gap: 8,
  },
  secondaryBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  secondaryBtnText: {
    fontWeight: '700',
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderRadius: 10,
  },
  primaryBtnText: {
    fontWeight: '700',
  },
  footerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  viewMapLink: {
    fontWeight: '600',
  },
  timeText: {},
});
