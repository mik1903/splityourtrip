import PrivateImage from '../../src/components/PrivateImage';
import ExpenseDirectory from '../../src/components/ExpenseDirectory';
import { searchContacts } from '../../src/services/contactSearch';
import { tripLinkPath } from '../../src/services/tripLinks';
import React, { useEffect, useState, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TouchableOpacity,
  Modal,
  TextInput,
  ActivityIndicator,
  RefreshControl,
  Image,
  ScrollView,
  Alert,
  KeyboardAvoidingView,
  Platform,
  InteractionManager,
  Linking,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { useAuthStore } from '../../src/features/auth/useAuthStore';
import { useTripStore, Trip } from '../../src/features/trips/useTripStore';
import { useContactsStore, normalizePhone } from '../../src/features/contacts/useContactsStore';
import { useTheme } from '../../src/theme/useThemeStore';
import { scaleFont, moderateScale, isSmallDevice } from '../../src/theme/responsive';
import { LinearGradient } from '../../src/components/common/LinearGradient';
import TripCoverBadge from '../../src/components/TripCoverBadge';
import TripsListSkeleton from '../../src/components/TripsListSkeleton';
import LocationMapView from '../../src/components/LocationMapView';
import LocationPickerModal from '../../src/components/LocationPickerModal';
import TripRoutePlanner from '../../src/components/TripRoutePlanner';
import type { TripRouteStop } from '../../src/types/database';
import type { SavedLocationMeta } from '../../src/services/tripRouteService';
import { DraggableBottomSheet } from '../../src/components/DraggableBottomSheet';

const PAGE_SIZE = 10;

const TRIP_PRESET_EMOJIS = ['🏖️', '🏔️', '⛺', '✈️', '🚗', '🌆', '🌴', '🍕'];

export default function MyTripsScreen() {
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user, profile, lastLoginAt } = useAuthStore();
  const { trips, fetchTrips, initTrips, createTrip, addMember, joinTripByCode, isLoading, isHydrated, setVoiceModalOpen } = useTripStore();
  const { contacts, deviceContacts, hasPermission, isLoading: contactsLoading, initContacts } = useContactsStore();
  const { colors, isDark } = useTheme();

  const [kind,setKind] = useState<'group'|'trip'>('trip');
  const label = kind === 'group' ? 'Group' : 'Trip';
  const [createModalVisible, setCreateModalVisible] = useState(false);
  const [joinModalVisible, setJoinModalVisible] = useState(false);
  const [createStep, setCreateStep] = useState<'details' | 'members'>('details');
  const [createdTrip, setCreatedTrip] = useState<Trip | null>(null);
  const [createdTripMembers, setCreatedTripMembers] = useState<{ id: string; name: string; phone?: string | null; isGuest?: boolean }[]>([]);
  const [newTripName, setNewTripName] = useState('');
  const [newTripImage, setNewTripImage] = useState<string | null>(null);
  const [newTripDescription, setNewTripDescription] = useState('');
  const [newTripBudget, setNewTripBudget] = useState('');
  const [newTripDestination, setNewTripDestination] = useState<SavedLocationMeta | null>(null);
  const [newTripRouteStops, setNewTripRouteStops] = useState<TripRouteStop[]>([]);
  const [destPickerVisible, setDestPickerVisible] = useState(false);
  const [inviteCode, setInviteCode] = useState('');
  const [joinErrorMsg, setJoinErrorMsg] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [joining, setJoining] = useState(false);

  // Step 2 Add Members drawer state
  const [contactSearch, setContactSearch] = useState('');
  const [addingMemberId, setAddingMemberId] = useState<string | null>(null);
  const [guestNameInput, setGuestNameInput] = useState('');
  const [guestPhoneInput, setGuestPhoneInput] = useState('');
  const [guestSuccessMsg, setGuestSuccessMsg] = useState<string | null>(null);

  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const { openCreate, openVoice } = useLocalSearchParams<{ openCreate?: string; openVoice?: string }>();

  useEffect(() => {
    if (openCreate === 'true') {
      setKind('trip');
      setCreateStep('details');
      setCreateModalVisible(true);
    }
  }, [openCreate]);

  useEffect(() => {
    if (openVoice === 'true') {
      setTimeout(() => {
        setVoiceModalOpen(true);
      }, 100);
    }
  }, [openVoice, setVoiceModalOpen]);

  // Direct deep link listener for widget voice shortcut
  useEffect(() => {
    const handleVoiceUrl = (event: { url: string }) => {
      if (tripLinkPath(event.url)) return;
      const u = (event?.url || '').toLowerCase();
      if (u.includes('voice-expense') || u.includes('openvoice') || u.includes('fromwidget') || u.includes('copilot')) {
        setTimeout(() => {
          setVoiceModalOpen(true);
        }, 100);
      }
    };
    const sub = Linking.addEventListener('url', handleVoiceUrl);
    Linking.getInitialURL().then(url => {
      if (tripLinkPath(url)) return;
      const u = (url || '').toLowerCase();
      if (u.includes('voice-expense') || u.includes('openvoice') || u.includes('fromwidget') || u.includes('copilot')) {
        setTimeout(() => {
          setVoiceModalOpen(true);
        }, 150);
      }
    }).catch(() => {});
    return () => sub.remove();
  }, [setVoiceModalOpen]);

  // Initial local hydration on mount (instant cache load, matching contacts)
  useEffect(() => {
    initTrips();
  }, [user?.id]);

  const lastFetchRef = useRef<number>(0);

  useFocusEffect(
    useCallback(() => {


      // Only refetch if more than 4 seconds elapsed to eliminate rapid flickering
      if (Date.now() - lastFetchRef.current > 4000) {
        lastFetchRef.current = Date.now();
        const task = InteractionManager.runAfterInteractions(() => {
          fetchTrips(user?.id);
        });
        return () => task.cancel();
      }
    }, [user?.id, fetchTrips])
  );

  const handlePickTripImage = async () => {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ImagePicker.MediaTypeOptions.Images,
        allowsEditing: true,
        aspect: [16, 9],
        quality: 0.8,
      });

      if (!result.canceled && result.assets && result.assets.length > 0) {
        setNewTripImage(result.assets[0].uri);
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not pick image.');
    }
  };

  const handleCreateTripStep1 = async () => {
    if (!newTripName.trim() || creating) return;
    setCreating(true);
    setErrorMsg(null);

    try {
      const activeUser = user || useAuthStore.getState().user;
      const userId = activeUser?.id || '';
      const userName =
        profile?.full_name ||
        profile?.name ||
        activeUser?.email?.split('@')[0] ||
        'Traveler';

      const budgetPaise = newTripBudget.trim()
        ? Math.round(parseFloat(newTripBudget.trim()) * 100)
        : null;

      const effectiveStops: TripRouteStop[] =
        newTripRouteStops.length > 0
          ? newTripRouteStops
          : newTripDestination
          ? [
              {
                id: `stop_${Date.now().toString(36)}`,
                name: newTripDestination.name,
                address: newTripDestination.address || null,
                latitude: newTripDestination.latitude,
                longitude: newTripDestination.longitude,
                order: 0,
              },
            ]
          : [];

      const trip = await createTrip(
        newTripName.trim(),
        userId,
        userName,
        kind,
        undefined,
        newTripImage,
        newTripDescription,
        [],
        budgetPaise,
        newTripDestination || effectiveStops.length > 0
          ? {
              destination_location: newTripDestination?.name ?? effectiveStops[0]?.name ?? null,
              destination_latitude: newTripDestination?.latitude ?? effectiveStops[0]?.latitude ?? null,
              destination_longitude: newTripDestination?.longitude ?? effectiveStops[0]?.longitude ?? null,
              route_stops: effectiveStops,
            }
          : null
      );

      if (trip) {
        setNewTripDestination(null);
        setNewTripRouteStops([]);
        setCreatedTrip(trip);
        setCreatedTripMembers([
          {
            id: userId || 'admin',
            name: `${userName} (You)`,
            phone: profile?.phone_number || null,
            isGuest: false,
          },
        ]);
        setCreateStep('members');
        // Proactively load phonebook contacts for step 2
        initContacts().catch(() => {});
      } else {
        setErrorMsg('Failed to create trip. Please try again.');
      }
    } catch (err: any) {
      console.error('Error creating trip:', err);
      setErrorMsg(err?.message || 'Failed to create trip. Please try again.');
    } finally {
      setCreating(false);
    }
  };

  const handleAddGuestMember = async () => {
    if (!createdTrip) return;
    const name = guestNameInput.trim();
    if (!name) return;
    setAddingMemberId('guest_manual');
    try {
      const added = await addMember({
        tripId: createdTrip.id,
        displayName: name,
        phoneNumber: guestPhoneInput.trim() || undefined,
        isGuest: true,
      });
      if (added) {
        setCreatedTripMembers(prev => [
          ...prev,
          {
            id: added.id,
            name: added.display_name,
            phone: added.phone_number,
            isGuest: true,
          },
        ]);
        setGuestSuccessMsg(`Added "${name}"`);
        setGuestNameInput('');
        setGuestPhoneInput('');
        setTimeout(() => setGuestSuccessMsg(null), 2500);
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not add guest.');
    } finally {
      setAddingMemberId(null);
    }
  };

  const handleAddContactMember = async (contact: any) => {
    if (!createdTrip) return;
    setAddingMemberId(contact.id);
    try {
      const added = await addMember({
        tripId: createdTrip.id,
        displayName: contact.name,
        phoneNumber: contact.phoneNumber || undefined,
        profileId: contact.profileId || undefined,
        isGuest: !contact.profileId,
      });
      if (added) {
        setCreatedTripMembers(prev => [
          ...prev,
          {
            id: added.id,
            name: added.display_name,
            phone: added.phone_number,
            isGuest: added.is_guest,
          },
        ]);
      }
    } catch (e: any) {
      Alert.alert('Error', e?.message || 'Could not add contact to trip.');
    } finally {
      setAddingMemberId(null);
    }
  };

  const handleFinishCreateTrip = () => {
    const tripToOpen = createdTrip;
    setCreateModalVisible(false);
    setCreateStep('details');
    setCreatedTrip(null);
    setNewTripName('');
    setNewTripImage(null);
    setNewTripDescription('');
    setNewTripBudget('');
    setContactSearch('');
    setGuestNameInput('');
    setGuestPhoneInput('');
    if (tripToOpen) {
      router.push(`/trip/${tripToOpen.id}`);
    }
  };

  const filteredContacts = useMemo(() => searchContacts(contacts,deviceContacts,contactSearch).slice(0,30),[contacts,deviceContacts,contactSearch]);

  const handleJoinTrip = async () => {
    const rawCode = inviteCode.trim();
    if (!rawCode) {
      setJoinErrorMsg('Please enter a 6-character invite code.');
      return;
    }
    if (!user) {
      Alert.alert(
        'Sign In Required',
        'Please sign in to your account to join a trip using an invite code.',
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign In', onPress: () => router.push('/(auth)/login') },
        ]
      );
      return;
    }
    setJoining(true);
    setJoinErrorMsg(null);
    try {
      const res = await joinTripByCode(
        rawCode,
        user.id,
        profile?.full_name || profile?.name || 'Traveler'
      );
      setJoining(false);

      if (res.success && res.tripId) {
        setInviteCode('');
        setJoinErrorMsg(null);
        setJoinModalVisible(false);
        if (res.alreadyMember) {
          Alert.alert(
            'Already Joined',
            `You are already a member of "${res.tripName || 'this trip'}". Opening trip!`,
            [
              {
                text: 'Open',
                onPress: () => router.push(`/trip/${res.tripId}`),
              },
            ]
          );
        } else {
          Alert.alert(
            'Trip Joined! 🎉',
            `You have successfully joined "${res.tripName || 'the trip'}"!`,
            [
              {
                text: 'Open Trip',
                onPress: () => router.push(`/trip/${res.tripId}`),
              },
            ]
          );
        }
      } else {
        setJoinErrorMsg(res.error || 'Trip not found. Please check the code and try again.');
      }
    } catch (err: any) {
      setJoining(false);
      setJoinErrorMsg(err?.message || 'Failed to join trip. Please try again.');
    }
  };

  // Only show deduplicated group trips here; 1-on-1 friend splits and personal "You" expenses are managed in Friends tab
  return (
    <View style={[styles.container, { backgroundColor: colors.background }]}>
      <ExpenseDirectory create={k=>{
        setKind(k);
        setCreateStep('details');
        setCreatedTrip(null);
        setNewTripName('');
        setNewTripImage(null);
        setNewTripDescription('');
        setNewTripBudget('');
        setContactSearch('');
        setGuestNameInput('');
        setGuestPhoneInput('');
        setGuestSuccessMsg(null);
        setErrorMsg(null);
        setCreateModalVisible(true);
      }} join={()=>{setInviteCode('');setJoinErrorMsg(null);setJoinModalVisible(true);}}/>

      {/* Create Trip Stepper Modal */}
      {createModalVisible && (
        <DraggableBottomSheet
          visible={createModalVisible}
          onClose={() => {
            setCreateModalVisible(false);
            setCreateStep('details');
          }}
          maxHeight="94%"
          defaultHeight={createStep === 'members' ? '88%' : undefined}
          initialHeight={createStep === 'members' ? '88%' : undefined}
          sheetStyle={{ maxWidth: 640, alignSelf: 'center', width: '100%',
            backgroundColor: colors.card,
            borderTopColor: colors.border,
            height: createStep === 'members' ? '88%' : undefined,
            minHeight: createStep === 'members' ? 520 : undefined,
            paddingBottom: Math.max(insets.bottom, 20) + 12,
            paddingHorizontal: moderateScale(20),
          }}
        >
              {/* Stepper Progress Bar Header */}
              <View style={styles.stepperHeader}>
                <View style={styles.stepIndicatorRow}>
                  <View
                    style={[
                      styles.stepBadge,
                      createStep === 'details'
                        ? { backgroundColor: colors.primary }
                        : { backgroundColor: colors.success },
                    ]}
                  >
                    <Text style={[styles.stepBadgeText, createStep === 'details' && { color: colors.textOnSilver || '#B5504F' }]}>
                      {createStep === 'members' ? '✓' : '1'}
                    </Text>
                  </View>
                  <View
                    style={[
                      styles.stepLine,
                      {
                        backgroundColor:
                          createStep === 'members' ? colors.primary : colors.border,
                      },
                    ]}
                  />
                  <View
                    style={[
                      styles.stepBadge,
                      createStep === 'members'
                        ? { backgroundColor: colors.primary }
                        : {
                            backgroundColor: colors.inputBackground,
                            borderWidth: 1,
                            borderColor: colors.border,
                          },
                    ]}
                  >
                    <Text
                      style={[
                        styles.stepBadgeText,
                        createStep === 'members'
                          ? { color: colors.textOnSilver || '#B5504F' }
                          : { color: colors.textSecondary },
                      ]}
                    >
                      2
                    </Text>
                  </View>
                </View>

                <View style={styles.stepperTitlesRow}>
                  <Text
                    style={[
                      styles.stepTitleLabel,
                      createStep === 'details' && { color: colors.primary, fontWeight: '700' },
                    ]}
                  >
                    1. {label} Details
                  </Text>
                  <Text
                    style={[
                      styles.stepTitleLabel,
                      createStep === 'members' && { color: colors.primary, fontWeight: '700' },
                    ]}
                  >
                    2. Add Members
                  </Text>
                </View>
              </View>

              {createStep === 'details' ? (
                /* STEP 1: TRIP DETAILS */
                <ScrollView
                  bounces={false}
                  keyboardShouldPersistTaps="handled"
                  showsVerticalScrollIndicator={false}
                  contentContainerStyle={{ paddingBottom: 16 }}
                >
                  <Text style={[styles.modalTitle, { color: colors.text }]}>Create New {label}</Text>
                  <Text style={[styles.modalDesc, { color: colors.textSecondary }]}>
                    {kind === 'group' ? 'Add members once, then plan trips together.' : 'Give this trip a name, then add the people going.'}
                  </Text>

                  {errorMsg && (
                    <View style={[styles.errorModalBanner, { backgroundColor: colors.dangerBg }]}>
                      <Text style={[styles.errorModalText, { color: colors.danger }]}>{errorMsg}</Text>
                    </View>
                  )}

                  <Text style={[styles.modalLabel, { color: colors.textSecondary }]}>{label} Name *</Text>
                  <TextInput
                    style={[
                      styles.modalInput,
                      {
                        backgroundColor: colors.inputBackground,
                        borderColor: colors.border,
                        color: colors.text,
                      },
                    ]}
                    placeholder="e.g. Manali 2026"
                    placeholderTextColor={colors.textMuted}
                    value={newTripName}
                    onChangeText={text => {
                      setNewTripName(text);
                      if (errorMsg) setErrorMsg(null);
                    }}
                  />

                  <Text style={[styles.modalLabel, { color: colors.textSecondary, marginTop: 8 }]}>
                    {label} Cover Image / Icon (Optional)
                  </Text>

                  {newTripImage ? (
                    <View
                      style={[
                        styles.newTripImagePreview,
                        { backgroundColor: colors.inputBackground, borderColor: colors.border },
                      ]}
                    >
                      {newTripImage.startsWith('emoji:') ? (
                        <Text style={{ fontSize: 32 }}>{newTripImage.replace('emoji:', '')}</Text>
                      ) : (
                        <PrivateImage source={{ uri: newTripImage }} style={styles.previewThumb} />
                      )}
                      <View style={{ flex: 1, marginLeft: 10 }}>
                        <Text style={[styles.previewLabel, { color: colors.text }]}>Selected {label} Cover</Text>
                        <Text style={[styles.previewSub, { color: colors.textSecondary }]}>
                          Will appear on trip & chat headers
                        </Text>
                      </View>
                      <TouchableOpacity onPress={() => setNewTripImage(null)}>
                        <Ionicons name="close-circle" size={22} color={colors.textMuted} />
                      </TouchableOpacity>
                    </View>
                  ) : (
                    <View style={{ marginBottom: 6 }}>
                      <TouchableOpacity
                        style={[
                          styles.uploadImageBtn,
                          { backgroundColor: colors.inputBackground, borderColor: colors.border },
                        ]}
                        onPress={handlePickTripImage}
                      >
                        <Ionicons name="image-outline" size={18} color={colors.primary} />
                        <Text style={[styles.uploadImageText, { color: colors.primary }]}>
                          Upload Cover Photo
                        </Text>
                      </TouchableOpacity>

                      <ScrollView
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        style={styles.emojiRow}
                      >
                        {TRIP_PRESET_EMOJIS.map((emoji, idx) => (
                          <TouchableOpacity
                            key={idx}
                            style={[
                              styles.emojiBtn,
                              { backgroundColor: colors.inputBackground, borderColor: colors.border },
                            ]}
                            onPress={() => setNewTripImage(`emoji:${emoji}`)}
                          >
                            <Text style={{ fontSize: 20 }}>{emoji}</Text>
                          </TouchableOpacity>
                        ))}
                      </ScrollView>
                    </View>
                  )}

                  <Text style={[styles.modalLabel, { color: colors.textSecondary, marginTop: 8 }]}>
                    Description / Notes (Optional)
                  </Text>
                  <TextInput
                    style={[
                      styles.modalInput,
                      {
                        backgroundColor: colors.inputBackground,
                        borderColor: colors.border,
                        color: colors.text,
                      },
                    ]}
                    placeholder="e.g. Flight booked, staying in Calangute"
                    placeholderTextColor={colors.textMuted}
                    value={newTripDescription}
                    onChangeText={setNewTripDescription}
                  />

                  <Text style={[styles.modalLabel, { color: colors.textSecondary, marginTop: 8 }]}>
                    Budget Per Person (₹) (Optional)
                  </Text>
                  <TextInput
                    style={[
                      styles.modalInput,
                      {
                        backgroundColor: colors.inputBackground,
                        borderColor: colors.border,
                        color: colors.text,
                      },
                    ]}
                    placeholder="e.g. 5000 (We'll alert when exceeded)"
                    placeholderTextColor={colors.textMuted}
                    value={newTripBudget}
                    onChangeText={setNewTripBudget}
                    keyboardType="numeric"
                  />

                  {/* Destination Location on Map */}
                  <View style={{ marginTop: 10, gap: 6 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                      <Text style={[styles.modalLabel, { color: colors.textSecondary, marginTop: 0, marginBottom: 0 }]}>
                        Destination on Map (Optional)
                      </Text>
                      {newTripDestination && (
                        <TouchableOpacity onPress={() => setNewTripDestination(null)}>
                          <Text style={{ color: colors.danger, fontSize: scaleFont(12), fontWeight: '600' }}>Remove</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                    {newTripDestination ? (
                      <View
                        style={{
                          borderRadius: 12,
                          borderWidth: 1,
                          borderColor: colors.border,
                          backgroundColor: colors.inputBackground,
                          padding: 10,
                          gap: 8,
                        }}
                      >
                        <LocationMapView
                          latitude={newTripDestination.latitude}
                          longitude={newTripDestination.longitude}
                          markerCoords={{
                            latitude: newTripDestination.latitude,
                            longitude: newTripDestination.longitude,
                          }}
                          zoom={13}
                          height={110}
                          borderRadius={10}
                          showControls={false}
                          onPress={() => setDestPickerVisible(true)}
                        />
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                          <Ionicons name="location" size={16} color={colors.primary} />
                          <View style={{ flex: 1 }}>
                            <Text style={{ color: colors.text, fontWeight: '700', fontSize: scaleFont(13.5) }} numberOfLines={1}>
                              {newTripDestination.name}
                            </Text>
                            {!!newTripDestination.address && (
                              <Text style={{ color: colors.textSecondary, fontSize: scaleFont(11.5) }} numberOfLines={1}>
                                {newTripDestination.address}
                              </Text>
                            )}
                          </View>
                          <TouchableOpacity onPress={() => setDestPickerVisible(true)}>
                            <Text style={{ color: colors.primary, fontWeight: '600', fontSize: scaleFont(12) }}>Change</Text>
                          </TouchableOpacity>
                        </View>
                      </View>
                    ) : (
                      <TouchableOpacity
                        style={[
                          styles.uploadImageBtn,
                          { backgroundColor: colors.inputBackground, borderColor: colors.border },
                        ]}
                        onPress={() => setDestPickerVisible(true)}
                      >
                        <Ionicons name="map-outline" size={18} color={colors.primary} />
                        <Text style={[styles.uploadImageText, { color: colors.primary }]}>
                          Select Destination on Map
                        </Text>
                      </TouchableOpacity>
                    )}
                  </View>

                  {/* Trip Route & Schedule Planner */}
                  {kind === 'trip' && (
                    <View style={{ marginTop: 12 }}>
                      <TripRoutePlanner
                        stops={newTripRouteStops}
                        onChangeStops={setNewTripRouteStops}
                        compact
                        mapHeight={135}
                        title="Plan Full Route (Optional)"
                      />
                    </View>
                  )}

                  <View style={styles.modalActions}>
                    <TouchableOpacity
                      style={[styles.cancelBtn, { borderColor: colors.border }]}
                      onPress={() => setCreateModalVisible(false)}
                    >
                      <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Cancel</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[
                        styles.submitBtn,
                        {
                          backgroundColor: newTripName.trim() ? colors.primary : colors.border,
                        },
                      ]}
                      onPress={handleCreateTripStep1}
                      disabled={!newTripName.trim() || creating}
                    >
                      {creating ? (
                        <ActivityIndicator color={colors.textOnSilver || '#B5504F'} />
                      ) : (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                          <Text style={[styles.submitBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Next: Add Members</Text>
                          <Ionicons name="arrow-forward" size={16} color={colors.textOnSilver || '#B5504F'} />
                        </View>
                      )}
                    </TouchableOpacity>
                  </View>
                </ScrollView>
              ) : (
                /* STEP 2: ADD MEMBERS (DRAWER REUSED) */
                <View style={{ flex: 1, minHeight: 460 }}>
                  <View style={styles.step2HeaderRow}>
                    <Text style={[styles.modalTitle, { color: colors.text }]}>Add Members</Text>
                    <Text style={[styles.modalDesc, { color: colors.textSecondary }]} numberOfLines={1}>
                      {label} "{createdTrip?.name || newTripName}" created! Add companions from contacts.
                    </Text>
                  </View>

                  <ScrollView
                    style={{ flex: 1 }}
                    contentContainerStyle={{ paddingBottom: 24 }}
                    keyboardShouldPersistTaps="handled"
                    showsVerticalScrollIndicator={false}
                  >
                    {/* Add Member as Guest Card */}
                    <View
                      style={[
                        styles.manualAddCard,
                        {
                          backgroundColor: isDark ? 'rgba(99, 102, 241, 0.12)' : '#F5F7FF',
                          borderColor: isDark ? colors.border : '#E0E7FF',
                          marginBottom: 12,
                        },
                      ]}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Ionicons name="person-add" size={16} color={colors.primary} />
                        <Text style={[styles.manualAddTitle, { color: colors.text }]}>
                          Add Member as Guest
                        </Text>
                      </View>
                      <Text style={[styles.manualAddDesc, { color: colors.textSecondary }]}>
                        Add by name if they are not in your phone contacts.
                      </Text>

                      {guestSuccessMsg && (
                        <View
                          style={{
                            backgroundColor: colors.successBg,
                            paddingVertical: 5,
                            paddingHorizontal: 10,
                            borderRadius: 8,
                            marginTop: 6,
                          }}
                        >
                          <Text style={{ color: colors.success, fontWeight: '700', fontSize: 12 }}>
                            ✓ {guestSuccessMsg}
                          </Text>
                        </View>
                      )}

                      <View style={{ flexDirection: 'row', gap: 8, marginTop: 8 }}>
                        <TextInput
                          style={[
                            styles.manualPhoneInput,
                            {
                              flex: 1,
                              backgroundColor: colors.inputBackground,
                              borderColor: colors.border,
                              color: colors.text,
                            },
                          ]}
                          placeholder="Guest Name (e.g. Rahul)"
                          placeholderTextColor={colors.textMuted}
                          value={guestNameInput}
                          onChangeText={setGuestNameInput}
                        />
                        <TextInput
                          style={[
                            styles.manualPhoneInput,
                            {
                              flex: 1,
                              backgroundColor: colors.inputBackground,
                              borderColor: colors.border,
                              color: colors.text,
                            },
                          ]}
                          placeholder="Phone (Optional)"
                          placeholderTextColor={colors.textMuted}
                          keyboardType="phone-pad"
                          value={guestPhoneInput}
                          onChangeText={setGuestPhoneInput}
                        />
                      </View>

                      <TouchableOpacity
                        style={[
                          styles.manualAddBtn,
                          {
                            backgroundColor: guestNameInput.trim() ? colors.primary : colors.border,
                            marginTop: 8,
                          },
                        ]}
                        disabled={!guestNameInput.trim() || addingMemberId === 'guest_manual'}
                        onPress={handleAddGuestMember}
                      >
                        {addingMemberId === 'guest_manual' ? (
                          <ActivityIndicator size="small" color={colors.textOnSilver || '#B5504F'} />
                        ) : (
                          <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}>
                            <Ionicons name="add" size={16} color={colors.textOnSilver || '#B5504F'} />
                            <Text style={[styles.manualAddBtnText, { color: colors.textOnSilver || '#B5504F' }]}>
                              {guestNameInput.trim()
                                ? `+ Add "${guestNameInput.trim()}"`
                                : '+ Add Guest Member'}
                            </Text>
                          </View>
                        )}
                      </TouchableOpacity>
                    </View>

                    {/* Added Members Chips Row */}
                    <View style={{ marginBottom: 12 }}>
                      <Text style={[styles.sectionHeading, { color: colors.primary, marginBottom: 8 }]}>
                        {label.toUpperCase()} MEMBERS ({createdTripMembers.length})
                      </Text>
                      <View style={styles.membersChipContainer}>
                        {createdTripMembers.map((m, idx) => (
                          <View
                            key={idx}
                            style={[
                              styles.memberChip,
                              idx === 0
                                ? { backgroundColor: colors.primary + '18', borderColor: colors.primary }
                                : { backgroundColor: colors.inputBackground, borderColor: colors.border },
                            ]}
                          >
                            <Ionicons
                              name={idx === 0 ? 'person' : 'person-outline'}
                              size={13}
                              color={idx === 0 ? colors.primary : colors.textSecondary}
                              style={{ marginRight: 4 }}
                            />
                            <Text
                              style={[
                                styles.memberChipText,
                                idx === 0 && { color: colors.primary, fontWeight: '700' },
                              ]}
                            >
                              {m.name}
                            </Text>
                          </View>
                        ))}
                      </View>
                    </View>

                    {/* Search Phone Contacts */}
                    <Text style={[styles.sectionHeading, { color: colors.textSecondary, marginBottom: 6 }]}>
                      ADD FROM CONTACTS
                    </Text>

                    <View
                      style={[
                        styles.searchBar,
                        {
                          backgroundColor: colors.inputBackground,
                          borderColor: colors.border,
                          marginBottom: 10,
                        },
                      ]}
                    >
                      <Ionicons
                        name="search"
                        size={18}
                        color={colors.textSecondary}
                        style={{ marginRight: 8 }}
                      />
                      <TextInput
                        style={[styles.searchInput, { color: colors.text }]}
                        placeholder="Search phone contacts..."
                        placeholderTextColor={colors.textMuted}
                        value={contactSearch}
                        onChangeText={setContactSearch}
                        autoCorrect={false}
                      />
                      {contactSearch.length > 0 && (
                        <TouchableOpacity onPress={() => setContactSearch('')}>
                          <Ionicons name="close-circle" size={18} color={colors.textSecondary} />
                        </TouchableOpacity>
                      )}
                    </View>

                    {!hasPermission && !contactsLoading && (
                      <TouchableOpacity
                        style={[
                          styles.importContactsBtn,
                          {
                            borderColor: colors.primary,
                            backgroundColor: isDark ? 'rgba(99, 102, 241, 0.15)' : '#EEF2FF',
                            marginBottom: 12,
                          },
                        ]}
                        onPress={() => initContacts(true)}
                      >
                        <Ionicons name="book-outline" size={18} color={colors.primary} />
                        <Text style={[styles.importContactsText, { color: colors.primary }]}>
                          Sync Phone Contacts
                        </Text>
                      </TouchableOpacity>
                    )}

                    {contactsLoading && (
                      <View
                        style={{
                          flexDirection: 'row',
                          alignItems: 'center',
                          justifyContent: 'center',
                          paddingVertical: 12,
                          gap: 8,
                        }}
                      >
                        <ActivityIndicator size="small" color={colors.primary} />
                        <Text style={{ fontSize: 12, color: colors.textSecondary }}>
                          Loading contacts...
                        </Text>
                      </View>
                    )}

                    {/* Contact Rows */}
                    {filteredContacts.map(contact => {
                      const isAlreadyAdded = createdTripMembers.some(
                        m =>
                          m.name.toLowerCase() === contact.name.toLowerCase() ||
                          (contact.cleanPhone &&
                            m.phone &&
                            normalizePhone(m.phone) === contact.cleanPhone)
                      );
                      const isAddingThis = addingMemberId === contact.id;

                      return (
                        <View
                          key={contact.id}
                          style={[
                            styles.contactRowItem,
                            {
                              backgroundColor: colors.card,
                              borderColor: colors.border,
                            },
                          ]}
                        >
                          <View
                            style={[
                              styles.contactAvatarCircle,
                              { backgroundColor: colors.primaryLight },
                            ]}
                          >
                            <Text style={[styles.contactAvatarText, { color: colors.primary }]}>
                              {contact.name.charAt(0).toUpperCase()}
                            </Text>
                          </View>

                          <View style={{ flex: 1, marginHorizontal: 10 }}>
                            <Text
                              style={[styles.contactRowName, { color: colors.text }]}
                              numberOfLines={1}
                            >
                              {contact.name}
                            </Text>
                            <Text
                              style={[styles.contactRowPhone, { color: colors.textSecondary }]}
                              numberOfLines={1}
                            >
                              {contact.phoneNumber || 'Phone contact'}
                            </Text>
                          </View>

                          {isAlreadyAdded ? (
                            <View
                              style={[styles.addedBadge, { backgroundColor: colors.successBg }]}
                            >
                              <Ionicons name="checkmark" size={13} color={colors.success} />
                              <Text style={[styles.addedBadgeText, { color: colors.success }]}>
                                Added
                              </Text>
                            </View>
                          ) : (
                            <TouchableOpacity
                              style={[
                                styles.addContactBtn,
                                { backgroundColor: colors.primary },
                              ]}
                              disabled={isAddingThis}
                              onPress={() => handleAddContactMember(contact)}
                            >
                              {isAddingThis ? (
                                <ActivityIndicator size="small" color={colors.textOnSilver || '#B5504F'} />
                              ) : (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                  <Ionicons name="add" size={14} color={colors.textOnSilver || '#B5504F'} />
                                  <Text style={[styles.addContactBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Add</Text>
                                </View>
                              )}
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })}
                  </ScrollView>

                  {/* Bottom Completion Actions */}
                  <View
                    style={[
                      styles.modalActions,
                      {
                        marginTop: 12,
                        borderTopWidth: 1,
                        borderTopColor: colors.border,
                        paddingTop: 12,
                      },
                    ]}
                  >
                    <TouchableOpacity
                      style={[styles.cancelBtn, { borderColor: colors.border }]}
                      onPress={handleFinishCreateTrip}
                    >
                      <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>
                        Skip for now
                      </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                      style={[styles.submitBtn, { backgroundColor: colors.primary }]}
                      onPress={handleFinishCreateTrip}
                    >
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name="checkmark-circle" size={18} color={colors.textOnSilver || '#B5504F'} />
                        <Text style={[styles.submitBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Done & Open {label}</Text>
                      </View>
                    </TouchableOpacity>
                  </View>
                </View>
              )}
        </DraggableBottomSheet>
      )}

      {destPickerVisible && (
        <LocationPickerModal
          visible={destPickerVisible}
          onClose={() => setDestPickerVisible(false)}
          mode="location"
          title={`Select ${label} Destination`}
          initialLocation={newTripDestination}
          onConfirmLocation={sel => {
            if (sel.latitude === null || sel.longitude === null) return;
            const meta: SavedLocationMeta = {
              name: sel.title || sel.label,
              address: sel.subtitle || null,
              latitude: sel.latitude,
              longitude: sel.longitude,
            };
            setNewTripDestination(meta);
          }}
        />
      )}

      {/* Join Trip Modal */}
      {joinModalVisible && (
        <DraggableBottomSheet
          visible={joinModalVisible}
          onClose={() => {
            setJoinModalVisible(false);
            setJoinErrorMsg(null);
          }}
          maxHeight="85%"
          sheetStyle={{ maxWidth: 640, alignSelf: 'center', width: '100%',
            backgroundColor: colors.card,
            borderTopColor: colors.border,
            paddingBottom: Math.max(insets.bottom, 24) + 16,
            paddingHorizontal: 20,
          }}
        >
          <ScrollView
            bounces={false}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{ flexGrow: 1 }}
          >
            <View>
              <Text style={[styles.modalTitle, { color: colors.text }]}>Join a Trip</Text>
              <Text style={[styles.modalDesc, { color: colors.textSecondary }]}>
                Paste the 6-character invite code shared by your trip admin.
              </Text>

              {joinErrorMsg && (
                <View style={[styles.errorModalBanner, { backgroundColor: colors.dangerBg }]}>
                  <Text style={[styles.errorModalText, { color: colors.danger }]}>
                    {joinErrorMsg}
                  </Text>
                </View>
              )}

              <Text style={[styles.modalLabel, { color: colors.textSecondary }]}>Invite Code</Text>
              <View style={{ position: 'relative', width: '100%' }}>
                <TextInput
                  style={[
                    styles.modalInput,
                    styles.codeText,
                    {
                      backgroundColor: colors.inputBackground,
                      borderColor: joinErrorMsg ? colors.danger : colors.border,
                      color: colors.text,
                      paddingRight: inviteCode ? 40 : 12,
                    },
                  ]}
                  placeholder="e.g. 6VF0WT"
                  placeholderTextColor={colors.textMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  value={inviteCode}
                  onChangeText={(val) => {
                    setInviteCode(val.toUpperCase());
                    if (joinErrorMsg) setJoinErrorMsg(null);
                  }}
                />
                {inviteCode.length > 0 && (
                  <TouchableOpacity
                    style={{
                      position: 'absolute',
                      right: 12,
                      top: 14,
                      padding: 4,
                    }}
                    onPress={() => {
                      setInviteCode('');
                      if (joinErrorMsg) setJoinErrorMsg(null);
                    }}
                  >
                    <Ionicons name="close-circle" size={18} color={colors.textMuted} />
                  </TouchableOpacity>
                )}
              </View>

              <View style={styles.modalActions}>
                <TouchableOpacity
                  style={[styles.cancelBtn, { borderColor: colors.border }]}
                  onPress={() => {
                    setJoinModalVisible(false);
                    setJoinErrorMsg(null);
                  }}
                >
                  <Text style={[styles.cancelBtnText, { color: colors.textSecondary }]}>Cancel</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={[styles.submitBtn, { backgroundColor: colors.primary }]}
                  onPress={handleJoinTrip}
                  disabled={joining}
                >
                  {joining ? (
                    <ActivityIndicator color={colors.textOnSilver || '#B5504F'} />
                  ) : (
                    <Text style={[styles.submitBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Join Trip</Text>
                  )}
                </TouchableOpacity>
              </View>
            </View>
          </ScrollView>
        </DraggableBottomSheet>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  userGreetingHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: moderateScale(16),
    paddingTop: moderateScale(16),
    paddingBottom: moderateScale(4),
  },
  greetingSub: {
    fontSize: scaleFont(11),
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 2,
  },
  greetingName: {
    fontSize: scaleFont(24),
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  profileAvatarMini: {
    width: moderateScale(40),
    height: moderateScale(40),
    borderRadius: moderateScale(20),
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#4A85B6',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  avatarMiniText: {
    color: '#B5504F',
    fontSize: scaleFont(16),
    fontWeight: '700',
  },
  topActions: {
    flexDirection: 'row',
    paddingHorizontal: moderateScale(16),
    paddingTop: moderateScale(14),
    paddingBottom: moderateScale(10),
    gap: moderateScale(10),
  },
  createBtnWrapper: {
    flex: 1,
    borderRadius: 14,
    overflow: 'hidden',
  },
  createBtnGradient: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: moderateScale(13),
    borderRadius: 14,
    gap: 6,
  },
  createBtnText: {
    color: '#B5504F',
    fontWeight: '700',
    fontSize: scaleFont(14),
  },
  joinBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.2,
    paddingVertical: moderateScale(12),
    borderRadius: 14,
    gap: 6,
  },
  joinBtnText: {
    fontWeight: '700',
    fontSize: scaleFont(14),
  },
  voiceWidgetCard: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginHorizontal: moderateScale(16),
    marginBottom: moderateScale(8),
    paddingHorizontal: moderateScale(12),
    paddingVertical: moderateScale(8.5),
    borderRadius: 13,
    borderWidth: 1.1,
  },
  voiceWidgetLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 10,
  },
  voiceMicCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
    elevation: 3,
  },
  voiceWidgetTextCol: {
    flex: 1,
  },
  voiceWidgetTitle: {
    fontSize: scaleFont(13.5),
    fontWeight: '700',
  },
  voicePill: {
    paddingHorizontal: 6,
    paddingVertical: 1.5,
    borderRadius: 5,
  },
  voicePillText: {
    fontSize: scaleFont(9.5),
    fontWeight: '800',
  },
  voiceWidgetSub: {
    fontSize: scaleFont(11.5),
    marginTop: 1.5,
  },
  loadingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: moderateScale(16),
    marginBottom: 8,
    paddingVertical: 8,
    borderRadius: 10,
    gap: 8,
  },
  loadingBannerText: {
    fontSize: scaleFont(12),
    fontWeight: '600',
  },
  listContent: {
    paddingHorizontal: moderateScale(16),
    paddingTop: moderateScale(4),
    paddingBottom: moderateScale(100),
  },
  tripCardItem: {
    borderRadius: 13,
    borderWidth: 1.1,
    marginBottom: moderateScale(6),
    overflow: 'hidden',
  },
  tripRowContainer: {
    overflow: 'hidden',
  },
  tripRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: moderateScale(8),
    paddingHorizontal: moderateScale(12),
  },
  tripBadge: {
    width: moderateScale(38),
    height: moderateScale(38),
    borderRadius: 10,
    justifyContent: 'center',
    alignItems: 'center',
    overflow: 'hidden',
  },
  tripBadgeImage: {
    width: '100%',
    height: '100%',
  },
  tripBadgeText: {
    fontSize: scaleFont(18),
  },
  tripInfo: {
    flex: 1,
    marginLeft: moderateScale(10),
    marginRight: moderateScale(6),
  },
  tripName: {
    fontSize: scaleFont(15),
    fontWeight: '700',
    letterSpacing: -0.2,
  },
  tripSubRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  tripDates: {
    fontSize: scaleFont(11.5),
  },
  tripRightCol: {
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  tripStatusChevronRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  quickAddBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    marginRight: 4,
  },
  statusTag: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
    gap: 4,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusTagText: {
    fontSize: scaleFont(10),
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  rowDivider: {
    height: StyleSheet.hairlineWidth,
    marginLeft: moderateScale(60),
  },
  paginationFooter: {
    paddingVertical: 14,
    alignItems: 'center',
  },
  footerLoadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  footerLoadingText: {
    fontSize: scaleFont(13),
    fontWeight: '600',
  },
  loadMoreBtn: {
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
  },
  loadMoreBtnText: {
    fontSize: scaleFont(13),
    fontWeight: '700',
  },
  emptyContainer: {
    alignItems: 'center',
    paddingVertical: moderateScale(48),
  },
  emptyIconCircle: {
    width: 64,
    height: 64,
    borderRadius: 32,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  emptyTitle: {
    fontSize: scaleFont(18),
    fontWeight: '700',
  },
  emptySubtitle: {
    fontSize: scaleFont(13),
    textAlign: 'center',
    marginTop: 6,
    maxWidth: moderateScale(280),
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.6)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: moderateScale(24),
    borderTopWidth: 1,
  },
  modalTitle: {
    fontSize: scaleFont(20),
    fontWeight: '700',
  },
  modalDesc: {
    fontSize: scaleFont(13),
    marginTop: 4,
    marginBottom: moderateScale(16),
  },
  modalLabel: {
    fontSize: 13,
    fontWeight: '600',
    marginBottom: 6,
  },
  modalInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
    marginBottom: 24,
  },
  codeText: {
    letterSpacing: 2,
    fontWeight: '700',
  },
  modalActions: {
    flexDirection: 'row',
    gap: 12,
  },
  cancelBtn: {
    flex: 1,
    paddingVertical: 14,
    alignItems: 'center',
    borderRadius: 12,
    borderWidth: 1,
  },
  cancelBtnText: {
    fontWeight: '600',
    fontSize: scaleFont(14),
  },
  submitBtn: {
    flex: 1,
    paddingVertical: 14,
    alignItems: 'center',
    borderRadius: 12,
  },
  submitBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: scaleFont(14),
  },
  errorModalBanner: {
    borderRadius: 6,
    padding: 10,
    marginBottom: 8,
  },
  errorModalText: {
    fontSize: 13,
  },
  offlineBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    marginHorizontal: 16,
    marginBottom: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: 12,
    borderWidth: 1,
    gap: 8,
  },
  offlineBannerText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
  },
  newTripImagePreview: {
    flexDirection: 'row',
    alignItems: 'center',
    padding: 10,
    borderRadius: 12,
    borderWidth: 1,
    marginBottom: 12,
  },
  previewThumb: {
    width: 48,
    height: 48,
    borderRadius: 8,
  },
  previewLabel: {
    fontSize: 13,
    fontWeight: '700',
  },
  previewSub: {
    fontSize: 11,
    marginTop: 2,
  },
  uploadImageBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 8,
  },
  uploadImageText: {
    fontSize: 13,
    fontWeight: '600',
  },
  emojiRow: {
    flexDirection: 'row',
    marginBottom: 12,
  },
  emojiBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    marginRight: 8,
  },
  memberInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  memberInput: {
    flex: 1,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
  },
  addMemberChipBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 14,
    paddingVertical: 11,
    borderRadius: 12,
    gap: 4,
  },
  addMemberChipBtnText: {
    color: '#B5504F',
    fontWeight: '700',
    fontSize: 13,
  },
  membersChipContainer: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginBottom: 12,
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 20,
    borderWidth: 1,
  },
  memberChipText: {
    fontSize: 13,
    fontWeight: '600',
  },
  stepperHeader: {
    marginBottom: 14,
    paddingBottom: 10,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(150, 150, 150, 0.15)',
  },
  stepIndicatorRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 6,
  },
  stepBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  stepBadgeText: {
    color: '#B5504F',
    fontSize: 12,
    fontWeight: '700',
  },
  stepLine: {
    width: 80,
    height: 3,
    borderRadius: 2,
    marginHorizontal: 8,
  },
  stepperTitlesRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: 36,
  },
  stepTitleLabel: {
    fontSize: 12,
    fontWeight: '600',
    color: '#8E8E93',
  },
  step2HeaderRow: {
    marginBottom: 10,
  },
  manualAddCard: {
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
  },
  manualAddTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  manualAddDesc: {
    fontSize: 12,
    marginTop: 2,
  },
  manualPhoneInput: {
    height: 42,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
    fontSize: 13,
  },
  manualAddBtn: {
    paddingVertical: 10,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  manualAddBtnText: {
    color: '#B5504F',
    fontWeight: '700',
    fontSize: 13,
  },
  sectionHeading: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  searchBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 10,
    borderWidth: 1,
  },
  searchInput: {
    flex: 1,
    fontSize: 14,
    padding: 0,
  },
  importContactsBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingVertical: 10,
    borderRadius: 10,
    borderWidth: 1,
  },
  importContactsText: {
    fontSize: 13,
    fontWeight: '700',
  },
  contactRowItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 9,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderWidth: 1,
    marginBottom: 6,
  },
  contactAvatarCircle: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  contactAvatarText: {
    fontSize: 15,
    fontWeight: '700',
  },
  contactRowName: {
    fontSize: 14,
    fontWeight: '600',
  },
  contactRowPhone: {
    fontSize: 12,
    marginTop: 1,
  },
  addedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    gap: 3,
  },
  addedBadgeText: {
    fontSize: 12,
    fontWeight: '700',
  },
  addContactBtn: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 8,
  },
  addContactBtnText: {
    color: '#B5504F',
    fontSize: 12,
    fontWeight: '700',
  },
});
