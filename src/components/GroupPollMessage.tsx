import React, { useEffect, useRef, useState } from 'react';
import { Keyboard, Pressable, Share, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import type { TripMember } from '../types/database';
import { formatPollShareText, type ChatPoll } from '../features/trips/groupPollUtils';
import { StandardBottomSheet } from './StandardBottomSheet';
import LocationMapView from './LocationMapView';
import LocationPickerModal from './LocationPickerModal';
import {
  getPollLocationMeta,
  type TripRouteMeta,
  type SavedLocationMeta,
} from '../services/tripRouteService';

export type { ChatPoll };

type SheetMode = 'menu' | 'details' | 'create' | 'edit' | 'confirm_delete';
type PickerMode = 'edit' | 'create' | 'viewer' | null;
type EditOption = { label: string; sourceIndex: number };

type Props = {
  poll: ChatPoll;
  me: string;
  members: TripMember[];
  active: boolean;
  isAdmin?: boolean;
  time: string;
  submit: (
    action: string,
    params: Record<string, unknown>,
    route?: TripRouteMeta,
    pollLocationUpdate?: SavedLocationMeta | null
  ) => Promise<void>;
};

const MANAGE_ACTIONS = new Set(['edit_poll', 'close_poll', 'reopen_poll', 'delete_poll']);

export default function GroupPollMessage({
  poll,
  me,
  members,
  active,
  isAdmin: isAdminProp,
  time,
  submit,
}: Props) {
  const { colors: c } = useTheme();
  const { scaleFont, isSmall } = useResponsive();
  const [sheet, setSheet] = useState<SheetMode>();
  const [title, setTitle] = useState('');
  const [editQuestion, setEditQuestion] = useState('');
  const [editOptions, setEditOptions] = useState<EditOption[]>([]);
  const [editMultiple, setEditMultiple] = useState(false);
  const [editResetVotes, setEditResetVotes] = useState(false);
  const [editLocation, setEditLocation] = useState<SavedLocationMeta | null>(null);
  const [editLocationDirty, setEditLocationDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollLocation, setPollLocation] = useState<SavedLocationMeta | null>(
    poll.location || null
  );
  const [tripLocation, setTripLocation] = useState<SavedLocationMeta | null>(null);
  const [pickerMode, setPickerMode] = useState<PickerMode>(null);
  const suspendedSheetRef = useRef<SheetMode | undefined>(undefined);
  const modalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (modalTimerRef.current) {
        clearTimeout(modalTimerRef.current);
        modalTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    let mounted = true;
    setPollLocation(poll.location || null);
    void getPollLocationMeta(poll.id).then(location => {
      if (!mounted) return;
      if (location) setPollLocation(location);
      else if (poll.location) setPollLocation(poll.location);
    });
    return () => {
      mounted = false;
    };
  }, [poll.id, poll.location]);

  const own = me ? poll.votes[me] || [] : [];
  const voters = Object.keys(poll.votes).filter(
    id => Array.isArray(poll.votes[id]) && poll.votes[id].length > 0
  );
  const names = (id: string) => {
    if (!id) return 'Group';
    if (me && id === me) return 'You';
    return members.find(m => m.id === id)?.display_name || 'Member';
  };
  const answers = poll.options.map((_, i) => voters.filter(id => poll.votes[id].includes(i)));
  const yes = answers[0] || [];
  const mine = Boolean(me && poll.author === me);
  const myRecord = me ? members.find(m => m.id === me) : undefined;
  const hasAdminRole = Boolean(isAdminProp || myRecord?.role === 'admin');
  const isClosed = Boolean(poll.closed);

  const canVote = active && !poll.converted && !isClosed && Boolean(me);
  const canManage = Boolean(me && active && (mine || hasAdminRole));
  const canEdit = canManage && !poll.converted;
  const canToggleClose = canManage && !poll.converted;
  const canDelete = canManage;
  const canClearVote = canVote && own.length > 0;

  const heading = { fontSize: scaleFont(17), fontWeight: '700', color: c.text } as const;
  const small = { fontSize: scaleFont(13), color: c.textSecondary };
  const row = { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' } as const;
  const inputStyle = {
    color: c.text,
    backgroundColor: c.inputBackground,
    borderRadius: 12,
    padding: 14,
    fontSize: scaleFont(16),
  };

  function getErrorMessage(action: string, err: unknown): string {
    const raw = err instanceof Error ? err.message : '';
    if (/invalid action/i.test(raw)) {
      return 'Server update needed: run the latest poll migration SQL in Supabase SQL Editor.';
    }
    if (action === 'create') {
      return raw || 'Could not create trip. Check the latest attendance and try again.';
    }
    if (action === 'edit_poll') return raw || 'Could not update poll. Please try again.';
    if (action === 'delete_poll') return raw || 'Could not delete poll. Please try again.';
    if (action === 'close_poll' || action === 'reopen_poll') {
      return raw || 'Could not change poll status. Please try again.';
    }
    if (action === 'clear_vote') return raw || 'Could not clear your vote. Please try again.';
    return raw || 'Vote could not be saved. Please try again.';
  }

  async function run(
    action: string,
    params: Record<string, unknown>,
    route?: TripRouteMeta,
    pollLocationUpdate?: SavedLocationMeta | null
  ) {
    if (busy || !active || !me) return;
    if (MANAGE_ACTIONS.has(action)) {
      if (!canManage) return;
      if (action !== 'delete_poll' && poll.converted) return;
    } else if (!canVote) {
      return;
    }

    setBusy(true);
    setError('');
    try {
      await submit(action, { poll: poll.id, ...params }, route, pollLocationUpdate);
      if (action === 'edit_poll' && pollLocationUpdate !== undefined) {
        setPollLocation(pollLocationUpdate);
      }
      if (
        action === 'create' ||
        action === 'edit_poll' ||
        action === 'delete_poll' ||
        action === 'close_poll' ||
        action === 'reopen_poll' ||
        action === 'clear_vote' ||
        (action === 'pick' && Array.isArray(params.selected) && params.selected.length === 0)
      ) {
        setSheet(undefined);
      }
    } catch (err) {
      setError(getErrorMessage(action, err));
    } finally {
      setBusy(false);
    }
  }

  function vote(index: number) {
    if (!canVote) return;
    if (poll.attendance) {
      if (!own.includes(index)) void run('vote', { answer: index === 0 });
      return;
    }
    const selected = own.includes(index)
      ? own.filter(i => i !== index)
      : poll.multiple
      ? [...own, index]
      : [index];
    void run('pick', { selected });
  }

  function openEditSheet() {
    setEditQuestion(poll.question);
    setEditOptions(poll.options.map((label, sourceIndex) => ({ label, sourceIndex })));
    setEditMultiple(poll.multiple);
    setEditResetVotes(false);
    setEditLocation(pollLocation);
    setEditLocationDirty(false);
    setError('');
    setSheet('edit');
  }

  function openCreateSheet() {
    if (!yes.includes(me)) {
      setError('Vote Yes first — only someone attending can create this trip.');
      return;
    }
    setTripLocation(pollLocation);
    setError('');
    setSheet('create');
  }

  function openMapPickerFromSheet(mode: 'edit' | 'create') {
    Keyboard.dismiss();
    suspendedSheetRef.current = sheet;
    setSheet(undefined);
    if (modalTimerRef.current) clearTimeout(modalTimerRef.current);
    modalTimerRef.current = setTimeout(() => {
      modalTimerRef.current = null;
      setPickerMode(mode);
    }, 150);
  }

  function closeMapPicker() {
    const returnTo = suspendedSheetRef.current;
    suspendedSheetRef.current = undefined;
    setPickerMode(null);
    if (returnTo) {
      if (modalTimerRef.current) clearTimeout(modalTimerRef.current);
      modalTimerRef.current = setTimeout(() => {
        modalTimerRef.current = null;
        setSheet(returnTo);
      }, 150);
    }
  }

  function moveEditOption(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= editOptions.length) return;
    setEditOptions(old => {
      const next = [...old];
      const [moved] = next.splice(index, 1);
      next.splice(target, 0, moved);
      return next;
    });
  }

  async function handleSharePoll() {
    setSheet(undefined);
    try {
      await Share.share({ message: formatPollShareText(poll) });
    } catch {
      // User cancelled share sheet or platform unavailable
    }
  }

  const action = (
    label: string,
    press: () => void,
    variant: 'secondary' | 'primary' | 'danger' = 'secondary',
    disabled = false,
    inRow = false
  ) => {
    const bg =
      variant === 'primary'
        ? c.primary
        : variant === 'danger'
        ? c.danger
        : c.cardSecondary;
    const fg = variant === 'secondary' ? c.text : '#FFFFFF';
    return (
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        accessibilityState={{ disabled }}
        onPress={press}
        style={{
          ...(inRow ? { flex: 1, minWidth: 110 } : { width: '100%' }),
          alignItems: 'center',
          justifyContent: 'center',
          minHeight: 44,
          paddingHorizontal: 14,
          paddingVertical: 10,
          borderRadius: 12,
          backgroundColor: bg,
          opacity: disabled ? 0.55 : 1,
        }}
      >
        <Text
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.72}
          style={{ color: fg, fontWeight: '600', fontSize: scaleFont(14) }}
        >
          {label}
        </Text>
      </Pressable>
    );
  };

  const menuItem = (
    icon: keyof typeof Ionicons.glyphMap,
    label: string,
    onPress: () => void,
    options?: { danger?: boolean; subtitle?: string }
  ) => (
    <Pressable
      key={label}
      accessibilityRole="button"
      disabled={busy}
      onPress={onPress}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        minHeight: 48,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor: c.cardSecondary,
        opacity: busy ? 0.55 : 1,
      }}
    >
      <Ionicons name={icon} size={20} color={options?.danger ? c.danger : c.text} />
      <View style={{ flex: 1 }}>
        <Text
          style={{
            color: options?.danger ? c.danger : c.text,
            fontSize: scaleFont(15),
            fontWeight: '600',
          }}
        >
          {label}
        </Text>
        {!!options?.subtitle && <Text style={small}>{options.subtitle}</Text>}
      </View>
      <Ionicons name="chevron-forward" size={16} color={c.textMuted} />
    </Pressable>
  );

  const errorBanner = error ? (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        padding: 10,
        borderRadius: 10,
        backgroundColor: c.inputBackground,
        borderWidth: 1,
        borderColor: c.danger,
      }}
    >
      <Ionicons name="alert-circle-outline" size={18} color={c.danger} />
      <Text style={{ flex: 1, color: c.danger, fontSize: scaleFont(13), fontWeight: '500' }}>
        {error}
      </Text>
    </View>
  ) : null;

  const dismiss = () => {
    if (!busy) {
      Keyboard.dismiss();
      setSheet(undefined);
      setError('');
    }
  };

  const trimmedEditOptions = editOptions
    .map(o => ({
      label: o.label.trim(),
      sourceIndex: o.sourceIndex,
    }))
    .filter(o => o.label.length > 0);
  const editDuplicate =
    new Set(trimmedEditOptions.map(o => o.label.toLowerCase())).size !== trimmedEditOptions.length;

  let editValidationError = '';
  if (!editQuestion.trim()) {
    editValidationError = 'Enter a poll question.';
  } else if (!poll.attendance && trimmedEditOptions.length < 2) {
    editValidationError = 'Enter at least 2 poll options.';
  } else if (!poll.attendance && editDuplicate) {
    editValidationError = 'Each option needs a different name.';
  }
  const editInvalid = Boolean(editValidationError);

  const authorPrefix = poll.author ? `${names(poll.author)} · ` : '';
  const pollLabel = poll.attendance ? 'Trip poll' : 'Poll';
  const voteSummary = `${voters.length} ${voters.length === 1 ? 'vote' : 'votes'}`;
  const subLabel = poll.converted
    ? `Trip created · Voting closed · ${voteSummary}`
    : isClosed
    ? `Poll closed · ${voteSummary}`
    : !active
    ? `Voting closed · ${voteSummary}`
    : `${poll.multiple ? 'Select one or more' : 'Select one'} · ${voteSummary}`;

  return (
    <View
      style={{
        width: isSmall ? '100%' : '90%',
        maxWidth: 420,
        alignSelf: mine ? 'flex-end' : 'flex-start',
        padding: 14,
        gap: 10,
        marginVertical: 6,
        borderRadius: 18,
        backgroundColor: c.card,
        borderColor: c.border,
        borderWidth: 1,
      }}
    >
      <View style={row}>
        <Ionicons name="bar-chart-outline" size={17} color={c.textSecondary} />
        <Text style={[small, { flex: 1 }]} numberOfLines={1}>
          {authorPrefix}
          {pollLabel}
        </Text>
        <Text style={small} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}>
          {time}
        </Text>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Poll options"
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
          onPress={() => {
            setError('');
            setSheet('menu');
          }}
          style={{
            width: 28,
            height: 28,
            borderRadius: 14,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Ionicons name="ellipsis-vertical" size={17} color={c.textSecondary} />
        </Pressable>
      </View>

      <Text style={heading}>{poll.question}</Text>
      {pollLocation && (
        <Pressable
          accessibilityRole="button"
          onPress={() => setPickerMode('viewer')}
          style={{
            borderRadius: 12,
            overflow: 'hidden',
            borderWidth: 1,
            borderColor: c.border,
            backgroundColor: c.inputBackground,
          }}
        >
          <LocationMapView
            latitude={pollLocation.latitude}
            longitude={pollLocation.longitude}
            markerCoords={{ latitude: pollLocation.latitude, longitude: pollLocation.longitude }}
            zoom={13}
            height={92}
            borderRadius={0}
            showControls={false}
            style={{ borderWidth: 0 }}
          />
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 6,
              paddingHorizontal: 10,
              paddingVertical: 7,
            }}
          >
            <Ionicons name="location" size={14} color={c.primary} />
            <View style={{ flex: 1 }}>
              <Text
                style={{ color: c.text, fontWeight: '700', fontSize: scaleFont(12.5) }}
                numberOfLines={1}
              >
                {pollLocation.name}
              </Text>
              {!!pollLocation.address && (
                <Text
                  style={{ color: c.textSecondary, fontSize: scaleFont(11) }}
                  numberOfLines={1}
                >
                  {pollLocation.address}
                </Text>
              )}
              <Text style={{ color: c.textSecondary, fontSize: scaleFont(11) }}>This device only</Text>
            </View>
            <Text style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(11.5) }}>
              View map
            </Text>
          </View>
        </Pressable>
      )}
      <View style={row}>
        <Text style={[small, { flexShrink: 1 }]}>{subLabel}</Text>
        {isClosed && !poll.converted && (
          <View
            style={{
              paddingHorizontal: 8,
              paddingVertical: 2,
              borderRadius: 8,
              backgroundColor: c.cardSecondary,
            }}
          >
            <Text
              numberOfLines={1}
              adjustsFontSizeToFit
              minimumFontScale={0.72}
              style={{ fontSize: scaleFont(11), fontWeight: '600', color: c.textSecondary }}
            >
              Closed
            </Text>
          </View>
        )}
      </View>

      {poll.options.map((label, i) => {
        const checked = own.includes(i);
        return (
          <Pressable
            key={i}
            accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
            accessibilityState={{ checked, disabled: busy || !canVote }}
            disabled={busy || !canVote}
            onPress={() => vote(i)}
            style={{ gap: 7, minHeight: 44, paddingVertical: 5 }}
          >
            <View style={row}>
              <Ionicons
                name={checked ? 'checkmark-circle' : 'ellipse-outline'}
                size={21}
                color={checked ? c.success : c.textMuted}
              />
              <Text style={{ flex: 1, color: c.text, fontSize: scaleFont(15) }}>{label}</Text>
              <Text style={small} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}>
                {answers[i].length}
              </Text>
            </View>
            <View style={{ height: 5, marginLeft: 29, borderRadius: 4, backgroundColor: c.border }}>
              <View
                style={{
                  height: 5,
                  borderRadius: 4,
                  backgroundColor: checked ? c.success : c.textSecondary,
                  width: `${(100 * answers[i].length) / Math.max(1, voters.length)}%`,
                }}
              />
            </View>
          </Pressable>
        );
      })}

      {!!error && !sheet && <Text style={{ color: c.danger }}>{error}</Text>}

      <View style={row}>
        {action('More details', () => setSheet('details'), 'secondary', false, true)}
        {poll.attendance &&
          canVote &&
          action('Create trip', openCreateSheet, 'primary', busy, true)}
      </View>

      {sheet && (
        <StandardBottomSheet
          visible
          onClose={dismiss}
          sheetStyle={{ maxWidth: 640, width: '100%', alignSelf: 'center' }}
          contentStyle={{ gap: 12, maxWidth: 840, width: '100%', alignSelf: 'center' }}
        >
          {sheet === 'menu' && (
            <>
              <Text style={heading}>Poll options</Text>
              <Text style={{ color: c.text, fontSize: scaleFont(15) }} numberOfLines={2}>
                {poll.question}
              </Text>
              <Text style={small}>
                {poll.author ? `Posted by ${names(poll.author)} · ` : ''}
                {voteSummary}
              </Text>
              {errorBanner}
              <View style={{ gap: 8 }}>
                {menuItem('bar-chart-outline', 'View votes & details', () => setSheet('details'), {
                  subtitle: 'See who voted for each option',
                })}
                {canEdit &&
                  menuItem('pencil-outline', 'Edit poll', openEditSheet, {
                    subtitle: poll.attendance
                      ? 'Update question, location, or reset votes'
                      : 'Update question, options, order, location, or settings',
                  })}
                {canToggleClose &&
                  menuItem(
                    isClosed ? 'lock-open-outline' : 'lock-closed-outline',
                    isClosed ? 'Reopen poll' : 'Close poll',
                    () => void run(isClosed ? 'reopen_poll' : 'close_poll', {}),
                    {
                      subtitle: isClosed
                        ? 'Allow members to vote again'
                        : 'Stop new votes on this poll',
                    }
                  )}
                {canClearVote &&
                  menuItem(
                    'refresh-outline',
                    'Clear my vote',
                    () =>
                      void run(
                        poll.attendance ? 'clear_vote' : 'pick',
                        poll.attendance ? {} : { selected: [] }
                      ),
                    { subtitle: 'Remove your current selection' }
                  )}
                {poll.attendance &&
                  canVote &&
                  menuItem('airplane-outline', 'Create trip', openCreateSheet, {
                    subtitle: `Start trip with ${yes.length} Yes ${yes.length === 1 ? 'voter' : 'voters'}`,
                  })}
                {menuItem('share-social-outline', 'Share poll', () => void handleSharePoll(), {
                  subtitle: 'Send poll summary outside chat',
                })}
                {canDelete &&
                  menuItem(
                    'trash-outline',
                    'Delete poll',
                    () => {
                      setError('');
                      setSheet('confirm_delete');
                    },
                    {
                      danger: true,
                      subtitle: 'Remove this poll for everyone',
                    }
                  )}
              </View>
              {action('Cancel', dismiss, 'secondary', busy)}
            </>
          )}

          {sheet === 'confirm_delete' && (
            <>
              <Text style={heading}>Delete poll?</Text>
              <Text style={{ color: c.text, fontSize: scaleFont(15) }} numberOfLines={3}>
                {poll.question}
              </Text>
              <Text style={small}>
                This permanently deletes the poll and all {voteSummary} for everyone in this chat.
              </Text>
              {errorBanner}
              <View style={row}>
                {action('Cancel', () => setSheet('menu'), 'secondary', busy, true)}
                {action(
                  busy ? 'Deleting…' : 'Delete poll',
                  () => void run('delete_poll', {}),
                  'danger',
                  busy,
                  true
                )}
              </View>
            </>
          )}

          {sheet === 'edit' && (
            <>
              <Text style={heading}>Edit poll</Text>
              {errorBanner}
              <Text style={{ color: c.textSecondary, fontWeight: '600' }}>Question</Text>
              <TextInput
                accessibilityLabel="Edit poll question"
                value={editQuestion}
                onChangeText={setEditQuestion}
                editable={!busy}
                maxLength={160}
                multiline
                style={inputStyle}
                placeholder="Ask a question"
                placeholderTextColor={c.textMuted}
              />

              {poll.attendance ? (
                <View style={{ gap: 8 }}>
                  <Text style={{ color: c.textSecondary, fontWeight: '600' }}>
                    Trip attendance options
                  </Text>
                  <View style={row}>
                    {['Yes', 'No'].map(v => (
                      <View
                        key={v}
                        style={{
                          paddingHorizontal: 14,
                          paddingVertical: 8,
                          borderRadius: 10,
                          backgroundColor: c.cardSecondary,
                        }}
                      >
                        <Text style={{ color: c.text, fontWeight: '600' }}>{v}</Text>
                      </View>
                    ))}
                  </View>
                  <Text style={small}>
                    Trip polls keep Yes / No options so member attendance stays intact when creating a trip.
                  </Text>
                </View>
              ) : (
                <>
                  <Text style={{ color: c.textSecondary, fontWeight: '600' }}>
                    Options ({editOptions.length}/12)
                  </Text>
                  {editOptions.map((opt, i) => (
                    <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                      <TextInput
                        accessibilityLabel={`Edit option ${i + 1}`}
                        style={[inputStyle, { flex: 1 }]}
                        value={opt.label}
                        placeholder={`Option ${i + 1}`}
                        placeholderTextColor={c.textMuted}
                        maxLength={80}
                        editable={!busy}
                        onChangeText={text =>
                          setEditOptions(old =>
                            old.map((entry, j) => (j === i ? { ...entry, label: text } : entry))
                          )
                        }
                      />
                      <Pressable
                        accessibilityLabel={`Move option ${i + 1} up`}
                        accessibilityRole="button"
                        disabled={busy || i === 0}
                        onPress={() => moveEditOption(i, -1)}
                        style={{ padding: 6, opacity: i === 0 ? 0.3 : 1 }}
                      >
                        <Ionicons name="arrow-up-outline" size={19} color={c.textSecondary} />
                      </Pressable>
                      <Pressable
                        accessibilityLabel={`Move option ${i + 1} down`}
                        accessibilityRole="button"
                        disabled={busy || i === editOptions.length - 1}
                        onPress={() => moveEditOption(i, 1)}
                        style={{ padding: 6, opacity: i === editOptions.length - 1 ? 0.3 : 1 }}
                      >
                        <Ionicons name="arrow-down-outline" size={19} color={c.textSecondary} />
                      </Pressable>
                      {editOptions.length > 2 && (
                        <Pressable
                          accessibilityLabel={`Remove option ${i + 1}`}
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() =>
                            setEditOptions(old => old.filter((_, j) => j !== i))
                          }
                          style={{ padding: 6 }}
                        >
                          <Ionicons name="remove-circle-outline" size={21} color={c.danger} />
                        </Pressable>
                      )}
                    </View>
                  ))}
                  {editOptions.length < 12 &&
                    action(
                      '+ Add option',
                      () => setEditOptions(old => [...old, { label: '', sourceIndex: -1 }]),
                      'secondary',
                      busy
                    )}
                  <Pressable
                    accessibilityRole="checkbox"
                    accessibilityLabel="Allow multiple answers"
                    accessibilityState={{ checked: editMultiple }}
                    disabled={busy}
                    onPress={() => {
                      Keyboard.dismiss();
                      setEditMultiple(v => !v);
                    }}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
                  >
                    <Ionicons
                      name={editMultiple ? 'checkbox' : 'square-outline'}
                      size={24}
                      color={editMultiple ? c.success : c.textSecondary}
                    />
                    <Text style={{ color: c.text, fontSize: scaleFont(15), flex: 1 }}>
                      Allow multiple answers
                    </Text>
                  </Pressable>
                </>
              )}

              {/* Map Location Editor */}
              <View style={{ gap: 8 }}>
                <View
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 6,
                  }}
                >
                  <Text style={{ color: c.textSecondary, fontWeight: '600' }}>
                    Map location (Optional)
                  </Text>
                  {editLocation && (
                    <Pressable
                      disabled={busy}
                      onPress={() => {
                        setEditLocation(null);
                        setEditLocationDirty(true);
                      }}
                    >
                      <Text
                        style={{ color: c.danger, fontSize: scaleFont(13), fontWeight: '600' }}
                      >
                        Remove
                      </Text>
                    </Pressable>
                  )}
                </View>
                {editLocation ? (
                  <View
                    style={{
                      gap: 8,
                      borderRadius: 12,
                      padding: 10,
                      backgroundColor: c.inputBackground,
                      borderWidth: 1,
                      borderColor: c.border,
                    }}
                  >
                    <LocationMapView
                      latitude={editLocation.latitude}
                      longitude={editLocation.longitude}
                      markerCoords={{
                        latitude: editLocation.latitude,
                        longitude: editLocation.longitude,
                      }}
                      zoom={14}
                      height={96}
                      borderRadius={10}
                      showControls={false}
                      onPress={() => openMapPickerFromSheet('edit')}
                    />
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                      <Ionicons name="location" size={16} color={c.primary} />
                      <View style={{ flex: 1 }}>
                        <Text
                          style={{ color: c.text, fontWeight: '700', fontSize: scaleFont(14) }}
                          numberOfLines={1}
                        >
                          {editLocation.name}
                        </Text>
                        {!!editLocation.address && (
                          <Text
                            style={{ color: c.textSecondary, fontSize: scaleFont(12) }}
                            numberOfLines={1}
                          >
                            {editLocation.address}
                          </Text>
                        )}
                      </View>
                      <Pressable
                        disabled={busy}
                        onPress={() => openMapPickerFromSheet('edit')}
                        style={{
                          paddingHorizontal: 10,
                          paddingVertical: 6,
                          borderRadius: 8,
                          backgroundColor: c.cardSecondary,
                        }}
                      >
                        <Text
                          style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(12) }}
                        >
                          Change
                        </Text>
                      </Pressable>
                    </View>
                  </View>
                ) : (
                  <Pressable
                    accessibilityRole="button"
                    disabled={busy}
                    onPress={() => openMapPickerFromSheet('edit')}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 8,
                      minHeight: 44,
                      borderRadius: 12,
                      backgroundColor: c.inputBackground,
                      borderWidth: 1,
                      borderColor: c.border,
                    }}
                  >
                    <Ionicons name="map-outline" size={18} color={c.primary} />
                    <Text
                      style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(14) }}
                    >
                      Add location on map
                    </Text>
                  </Pressable>
                )}
              </View>

              {voters.length > 0 && (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityLabel="Reset existing votes"
                  accessibilityState={{ checked: editResetVotes }}
                  disabled={busy}
                  onPress={() => {
                    Keyboard.dismiss();
                    setEditResetVotes(v => !v);
                  }}
                  style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
                >
                  <Ionicons
                    name={editResetVotes ? 'checkbox' : 'square-outline'}
                    size={24}
                    color={editResetVotes ? c.danger : c.textSecondary}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={{ color: c.text, fontSize: scaleFont(15) }}>
                      Reset existing votes ({voters.length})
                    </Text>
                    <Text style={small}>
                      Clear current votes so members vote again on the updated poll
                    </Text>
                  </View>
                </Pressable>
              )}

              {!!editValidationError && (
                <Text style={{ color: c.danger, fontSize: scaleFont(13) }}>
                  {editValidationError}
                </Text>
              )}

              <View style={row}>
                {action('Cancel', () => setSheet('menu'), 'secondary', busy, true)}
                {action(
                  busy ? 'Saving…' : 'Save changes',
                  () => {
                    Keyboard.dismiss();
                    void run(
                      'edit_poll',
                      poll.attendance
                        ? { title: editQuestion.trim(), answer: editResetVotes }
                        : {
                            title: editQuestion.trim(),
                            labels: trimmedEditOptions.map(o => o.label),
                            multi: editMultiple,
                            selected: trimmedEditOptions.map(o => o.sourceIndex),
                            answer: editResetVotes,
                          },
                      undefined,
                      editLocationDirty ? editLocation : undefined
                    );
                  },
                  'primary',
                  busy || editInvalid,
                  true
                )}
              </View>
            </>
          )}

          {sheet === 'create' && (
            <>
              <Text style={heading}>Create trip</Text>
              {errorBanner}
              <Text style={{ color: c.text, fontSize: scaleFont(16) }}>{poll.question}</Text>
              <TextInput
                accessibilityLabel="Trip name"
                placeholder="Trip name"
                placeholderTextColor={c.textMuted}
                style={inputStyle}
                maxLength={100}
                editable={!busy}
                value={title}
                onChangeText={setTitle}
              />
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={() => openMapPickerFromSheet('create')}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 8,
                  padding: 12,
                  borderRadius: 12,
                  backgroundColor: c.inputBackground,
                  borderWidth: 1,
                  borderColor: c.border,
                }}
              >
                <Ionicons
                  name={tripLocation ? 'location' : 'map-outline'}
                  size={18}
                  color={c.primary}
                />
                <Text
                  style={{
                    flex: 1,
                    color: tripLocation ? c.text : c.primary,
                    fontWeight: '600',
                    fontSize: scaleFont(14),
                  }}
                  numberOfLines={1}
                >
                  {tripLocation ? tripLocation.name : 'Select destination on map (Optional)'}
                </Text>
                {tripLocation && (
                  <Pressable
                    hitSlop={8}
                    onPress={e => {
                      e.stopPropagation?.();
                      setTripLocation(null);
                    }}
                  >
                    <Ionicons name="close-circle" size={18} color={c.textMuted} />
                  </Pressable>
                )}
              </Pressable>
              <Text style={small}>Going · {yes.length}</Text>
              {yes.map(id => (
                <Text key={id} style={{ color: c.text }}>
                  {names(id)}
                </Text>
              ))}
              <View style={row}>
                {action('Cancel', dismiss, 'secondary', busy, true)}
                {action(
                  busy ? 'Creating…' : 'Create trip',
                  () => {
                    Keyboard.dismiss();
                    void run(
                      'create',
                      { title: title.trim(), roster: yes },
                      tripLocation
                        ? {
                            destination_location: tripLocation.name,
                            destination_latitude: tripLocation.latitude,
                            destination_longitude: tripLocation.longitude,
                            route_stops: [
                              { ...tripLocation, id: 'destination_' + poll.id, order: 0 },
                            ],
                          }
                        : undefined
                    );
                  },
                  'primary',
                  busy || !title.trim() || !yes.includes(me) || !canVote,
                  true
                )}
              </View>
            </>
          )}

          {sheet === 'details' && (
            <>
              <Text style={heading}>Poll details</Text>
              <Text style={{ color: c.text, fontSize: scaleFont(16) }}>{poll.question}</Text>
              <Text style={small}>
                {poll.author ? `Posted by ${names(poll.author)} · ` : ''}
                {voters.length} voted
                {isClosed ? ' · Closed' : ''}
              </Text>
              {poll.options.map((label, i) => (
                <View key={i} style={{ gap: 5 }}>
                  <Text style={{ fontWeight: '600', color: c.text }}>
                    {label} · {answers[i].length}
                  </Text>
                  <Text style={small}>{answers[i].map(names).join(', ') || 'No votes'}</Text>
                </View>
              ))}
              {action('Done', dismiss, 'secondary', busy)}
            </>
          )}
        </StandardBottomSheet>
      )}

      {pickerMode === 'viewer' && pollLocation && (
        <LocationPickerModal
          visible
          onClose={() => setPickerMode(null)}
          mode="viewer"
          initialLocation={pollLocation}
        />
      )}

      {(pickerMode === 'edit' || pickerMode === 'create') && (
        <LocationPickerModal
          visible
          onClose={closeMapPicker}
          mode="location"
          title={pickerMode === 'edit' ? 'Select Poll Location' : 'Select Trip Destination'}
          initialLocation={pickerMode === 'edit' ? editLocation : tripLocation}
          onConfirmLocation={sel => {
            if (sel.latitude === null || sel.longitude === null) return;
            const meta: SavedLocationMeta = {
              name: sel.title || sel.label,
              address: sel.subtitle || null,
              latitude: sel.latitude,
              longitude: sel.longitude,
            };
            if (pickerMode === 'edit') {
              setEditLocation(meta);
              setEditLocationDirty(true);
            } else {
              setTripLocation(meta);
            }
          }}
        />
      )}
    </View>
  );
}
