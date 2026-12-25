import React, { useEffect, useState } from 'react';
import { Alert, Keyboard, Pressable, Share, Text, TextInput, View } from 'react-native';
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
  saveTripRouteMeta,
  type SavedLocationMeta,
} from '../services/tripRouteService';

export type { ChatPoll };

type SheetMode = 'menu' | 'details' | 'create' | 'edit';
type EditOption = { label: string; sourceIndex: number };

type Props = {
  poll: ChatPoll;
  me: string;
  members: TripMember[];
  active: boolean;
  time: string;
  submit: (action: string, params: Record<string, unknown>) => Promise<void>;
};

const MANAGE_ACTIONS = new Set(['edit_poll', 'close_poll', 'reopen_poll', 'delete_poll']);

export default function GroupPollMessage({ poll, me, members, active, time, submit }: Props) {
  const { colors: c } = useTheme();
  const { scaleFont, isSmall } = useResponsive();
  const [sheet, setSheet] = useState<SheetMode>();
  const [title, setTitle] = useState('');
  const [editQuestion, setEditQuestion] = useState('');
  const [editOptions, setEditOptions] = useState<EditOption[]>([]);
  const [editMultiple, setEditMultiple] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pollLocation, setPollLocation] = useState<SavedLocationMeta | null>(null);
  const [tripLocation, setTripLocation] = useState<SavedLocationMeta | null>(null);
  const [showMapViewer, setShowMapViewer] = useState(false);
  const [showTripLocPicker, setShowTripLocPicker] = useState(false);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const byId = await getPollLocationMeta(poll.id);
      if (mounted && byId) {
        setPollLocation(byId);
        return;
      }
      if (poll.question) {
        const byQuestion = await getPollLocationMeta(
          `${members[0]?.trip_id || ''}:q:${poll.question.trim().toLowerCase()}`
        );
        if (mounted && byQuestion) setPollLocation(byQuestion);
      }
    })();
    return () => {
      mounted = false;
    };
  }, [poll.id, poll.question, members]);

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
  const isAdmin = myRecord?.role === 'admin';
  const isClosed = Boolean(poll.closed);

  const canVote = active && !poll.converted && !isClosed && Boolean(me);
  const canManage = Boolean(me && active && (mine || isAdmin));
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
      return 'Poll actions require the latest database migration to be applied in Supabase.';
    }
    if (action === 'create') {
      return 'Could not create trip. Check the latest attendance and try again.';
    }
    if (action === 'edit_poll') return raw || 'Could not update poll. Please try again.';
    if (action === 'delete_poll') return raw || 'Could not delete poll. Please try again.';
    if (action === 'close_poll' || action === 'reopen_poll') {
      return raw || 'Could not change poll status. Please try again.';
    }
    if (action === 'clear_vote') return raw || 'Could not clear your vote. Please try again.';
    return 'Vote could not be saved. Please try again.';
  }

  async function run(action: string, params: Record<string, unknown>) {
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
      await submit(action, { poll: poll.id, ...params });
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
    setError('');
    setSheet('edit');
  }

  function openCreateSheet() {
    if (!yes.includes(me)) {
      Alert.alert('Vote Yes first', 'Only someone attending can create this trip.');
      return;
    }
    setTripLocation(pollLocation);
    setError('');
    setSheet('create');
  }

  function confirmDelete() {
    setSheet(undefined);
    Alert.alert('Delete Poll', 'Are you sure you want to delete this poll for everyone?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: () => void run('delete_poll', {}),
      },
    ]);
  }

  async function handleSharePoll() {
    setSheet(undefined);
    try {
      await Share.share({ message: formatPollShareText(poll) });
    } catch {
      // User cancelled share sheet or platform unavailable
    }
  }

  const action = (label: string, press: () => void, primary = false, disabled = false) => (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      accessibilityState={{ disabled }}
      onPress={press}
      style={{
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        minHeight: 44,
        paddingHorizontal: 10,
        borderRadius: 12,
        backgroundColor: primary ? c.primary : c.cardSecondary,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.72}
        style={{ color: primary ? c.card : c.text, fontWeight: '600', fontSize: scaleFont(14) }}
      >
        {label}
      </Text>
    </Pressable>
  );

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

  const dismiss = () => {
    if (!busy) {
      Keyboard.dismiss();
      setSheet(undefined);
      setError('');
    }
  };

  const trimmedEditOptions = editOptions.map(o => ({
    label: o.label.trim(),
    sourceIndex: o.sourceIndex,
  })).filter(o => o.label.length > 0);
  const editDuplicate =
    new Set(trimmedEditOptions.map(o => o.label.toLowerCase())).size !== trimmedEditOptions.length;
  const editInvalid =
    !editQuestion.trim() ||
    (!poll.attendance && (trimmedEditOptions.length < 2 || editDuplicate));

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
          onPress={() => setShowMapViewer(true)}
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
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 7 }}>
            <Ionicons name="location" size={14} color={c.primary} />
            <View style={{ flex: 1 }}>
              <Text style={{ color: c.text, fontWeight: '700', fontSize: scaleFont(12.5) }} numberOfLines={1}>
                {pollLocation.name}
              </Text>
              {!!pollLocation.address && (
                <Text style={{ color: c.textSecondary, fontSize: scaleFont(11) }} numberOfLines={1}>
                  {pollLocation.address}
                </Text>
              )}
            </View>
            <Text style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(11.5) }}>View map</Text>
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
        {action('More details', () => setSheet('details'))}
        {poll.attendance &&
          canVote &&
          action('Create trip', openCreateSheet, true, busy)}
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
              <View style={{ gap: 8 }}>
                {menuItem('bar-chart-outline', 'View votes & details', () => setSheet('details'), {
                  subtitle: 'See who voted for each option',
                })}
                {canEdit &&
                  menuItem('pencil-outline', 'Edit poll', openEditSheet, {
                    subtitle: poll.attendance
                      ? 'Update poll question'
                      : 'Update question, options, or multi-select',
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
                  menuItem('trash-outline', 'Delete poll', confirmDelete, {
                    danger: true,
                    subtitle: 'Remove this poll for everyone',
                  })}
              </View>
              {!!error && <Text style={{ color: c.danger }}>{error}</Text>}
              {action('Cancel', dismiss, false, busy)}
            </>
          )}

          {sheet === 'edit' && (
            <>
              <Text style={heading}>Edit poll</Text>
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
                <Text style={small}>
                  Trip polls keep Yes / No options so member attendance responses stay intact.
                </Text>
              ) : (
                <>
                  <Text style={{ color: c.textSecondary, fontWeight: '600' }}>Options</Text>
                  {editOptions.map((opt, i) => (
                    <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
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
                      {editOptions.length > 2 && (
                        <Pressable
                          accessibilityLabel={`Remove option ${i + 1}`}
                          accessibilityRole="button"
                          disabled={busy}
                          onPress={() =>
                            setEditOptions(old => old.filter((_, j) => j !== i))
                          }
                          style={{ padding: 10 }}
                        >
                          <Ionicons name="remove-circle-outline" size={22} color={c.danger} />
                        </Pressable>
                      )}
                    </View>
                  ))}
                  {editDuplicate && (
                    <Text style={{ color: c.danger }}>Each option needs a different name.</Text>
                  )}
                  {editOptions.length < 12 &&
                    action(
                      '+ Add option',
                      () => setEditOptions(old => [...old, { label: '', sourceIndex: -1 }]),
                      false,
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
                    <Text style={{ color: c.text, fontSize: scaleFont(16), flex: 1 }}>
                      Allow multiple answers
                    </Text>
                  </Pressable>
                </>
              )}
              {!!error && <Text style={{ color: c.danger }}>{error}</Text>}
              <View style={row}>
                {action('Cancel', () => setSheet('menu'), false, busy)}
                {action(
                  busy ? 'Saving…' : 'Save changes',
                  () => {
                    Keyboard.dismiss();
                    void run(
                      'edit_poll',
                      poll.attendance
                        ? { title: editQuestion.trim() }
                        : {
                            title: editQuestion.trim(),
                            labels: trimmedEditOptions.map(o => o.label),
                            multi: editMultiple,
                            selected: trimmedEditOptions.map(o => o.sourceIndex),
                          }
                    );
                  },
                  true,
                  busy || editInvalid
                )}
              </View>
            </>
          )}

          {sheet === 'create' && (
            <>
              <Text style={heading}>Create trip</Text>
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
                onPress={() => setShowTripLocPicker(true)}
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
                <Ionicons name={tripLocation ? 'location' : 'map-outline'} size={18} color={c.primary} />
                <Text style={{ flex: 1, color: tripLocation ? c.text : c.primary, fontWeight: '600', fontSize: scaleFont(14) }} numberOfLines={1}>
                  {tripLocation ? tripLocation.name : 'Select destination on map (Optional)'}
                </Text>
                {tripLocation && (
                  <Pressable onPress={() => setTripLocation(null)}>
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
              {!!error && <Text style={{ color: c.danger }}>{error}</Text>}
              {action(
                'Create trip',
                () => {
                  Keyboard.dismiss();
                  void (async () => {
                    if (tripLocation) {
                      await saveTripRouteMeta(`pending_poll_${poll.id}`, {
                        destination_location: tripLocation.name,
                        destination_latitude: tripLocation.latitude,
                        destination_longitude: tripLocation.longitude,
                        route_stops: [
                          {
                            id: `stop_${Date.now().toString(36)}`,
                            name: tripLocation.name,
                            address: tripLocation.address || null,
                            latitude: tripLocation.latitude,
                            longitude: tripLocation.longitude,
                            order: 0,
                          },
                        ],
                      });
                    }
                    await run('create', { title: title.trim(), roster: yes });
                  })();
                },
                true,
                busy || !title.trim() || !yes.includes(me) || !canVote
              )}
              {action('Cancel', dismiss, false, busy)}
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
              {action('Done', dismiss, false, busy)}
            </>
          )}
        </StandardBottomSheet>
      )}

      {showMapViewer && pollLocation && (
        <LocationPickerModal
          visible
          onClose={() => setShowMapViewer(false)}
          mode="viewer"
          initialLocation={pollLocation}
        />
      )}

      {showTripLocPicker && (
        <LocationPickerModal
          visible
          onClose={() => setShowTripLocPicker(false)}
          mode="location"
          title="Select Trip Destination"
          initialLocation={tripLocation}
          onConfirmLocation={sel => {
            if (sel.latitude === null || sel.longitude === null) return;
            setTripLocation({
              name: sel.title || sel.label,
              address: sel.subtitle || null,
              latitude: sel.latitude,
              longitude: sel.longitude,
            });
          }}
        />
      )}
    </View>
  );
}
