import React, { useCallback, useRef, useState } from 'react';
import { Ionicons } from '@expo/vector-icons';
import { Keyboard, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { Trip, TripMember } from '../types/database';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import LocationMapView from './LocationMapView';
import LocationPickerModal from './LocationPickerModal';
import {
  savePollLocationMeta,
  saveTripRouteMeta,
  type SavedLocationMeta,
} from '../services/tripRouteService';

type Poll = { id: string; question: string; votes: Record<string, boolean> };
type Choice = {
  id: string;
  question: string;
  options: string[];
  multiple: boolean;
  votes: Record<string, number[]>;
};
type Plan = { me: string; polls: Poll[]; choices?: Choice[] };
type Props = {
  onPosted?: (data?: Plan) => void;
  compose?: boolean;
  allowTripPoll?: boolean;
  close?: () => void;
  back?: () => void;
  id: string;
  active: boolean;
  people: TripMember[];
  myId?: string;
  trips: Trip[];
  request: (action: string, params: Record<string, unknown>) => Promise<Plan & { trip?: string }>;
  open: (trip: string, info?: boolean) => void;
};

export default function GroupPlanner({
  id,
  active,
  allowTripPoll = true,
  people,
  myId,
  trips,
  request,
  open,
  compose,
  close,
  back,
  onPosted,
}: Props) {
  const { colors: c } = useTheme();
  const { scaleFont, height } = useResponsive();
  const [plan, setPlan] = useState<Plan>();
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [error, setError] = useState('');
  const [tripFirst, setTripFirst] = useState(false);
  const [composing, setComposing] = useState(!!compose);
  const [forTrip, setForTrip] = useState(false);
  const [multiple, setMultiple] = useState(true);
  const [options, setOptions] = useState(['', '']);
  const [question, setQuestion] = useState('');
  const [name, setName] = useState('');
  const [selection, setSelection] = useState<string[]>([]);
  const [source, setSource] = useState<string>();
  const [editing, setEditing] = useState(false);
  const [pollLocation, setPollLocation] = useState<SavedLocationMeta | null>(null);
  const [tripLocation, setTripLocation] = useState<SavedLocationMeta | null>(null);
  const [locationPickerTarget, setLocationPickerTarget] = useState<'poll' | 'trip' | null>(null);
  const scroll = useRef<ScrollView>(null);

  const run = useCallback(
    async (action: string, params: Record<string, unknown> = {}) => {
      if (lock.current || !id) return;
      lock.current = true;
      setBusy(true);
      setError('');
      try {
        const data = await request(action, params);
        if (action === 'create' && data.trip) {
          if (tripLocation) {
            await saveTripRouteMeta(data.trip, {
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
          setEditing(false);
          setName('');
          setTripLocation(null);
          open(data.trip);
        } else {
          setPlan(data);
          if (action === 'ask' || action === 'post_choice') {
            if (pollLocation) {
              const titleText = String(params.title || '').trim();
              const matchedPoll =
                action === 'ask'
                  ? (data.polls || []).find(p => p.question === titleText)
                  : (data.choices || []).find(ch => ch.question === titleText);
              if (matchedPoll?.id) {
                await savePollLocationMeta(matchedPoll.id, pollLocation);
              }
              if (titleText) {
                await savePollLocationMeta(`${id}:q:${titleText.toLowerCase()}`, pollLocation);
              }
            }
            setTripFirst(action === 'ask');
            resetDraft();
            onPosted?.(data);
            close?.();
          }
        }
      } catch {
        setError(
          action === 'list'
            ? 'Could not load polls. Check your connection and group membership.'
            : action === 'create'
            ? 'Could not create the trip. Refresh to check attendance.'
            : 'Could not save your poll or vote. Check your connection and retry.'
        );
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [id, request, open, onPosted, close, pollLocation, tripLocation]
  );

  React.useEffect(() => {
    // When opening directly in compose mode with a known member, don't block typing/posting on `list`.
    if (compose && myId) return;
    void run('list');
  }, [run, compose, myId]);

  const button = (text: string, onPress: () => void, selected = false, disabled = false) => (
    <Pressable
      key={text}
      accessibilityRole="button"
      accessibilityState={{ disabled, selected }}
      disabled={disabled}
      onPress={onPress}
      style={{
        paddingVertical: 12,
        paddingHorizontal: 14,
        borderRadius: 14,
        backgroundColor: selected ? c.primary : c.cardSecondary,
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Text
        numberOfLines={1}
        adjustsFontSizeToFit
        minimumFontScale={0.72}
        style={{ fontWeight: '600', color: selected ? c.card : c.text, fontSize: scaleFont(14) }}
      >
        {text}
      </Text>
    </Pressable>
  );

  const row = { flexDirection: 'row', flexWrap: 'wrap', gap: 8 } as const;
  const heading = { color: c.text, fontSize: scaleFont(18), fontWeight: '700' } as const;
  const input = {
    backgroundColor: c.inputBackground,
    color: c.text,
    borderRadius: 12,
    padding: 14,
    fontSize: scaleFont(16),
  };
  const effectiveForTrip = allowTripPoll && forTrip;
  const ready = (Boolean(plan?.me) || (composing && Boolean(myId))) && active && !busy;
  const rosterReady = Boolean(plan?.me) && active && !busy && plan?.me === myId;

  function start(p?: Poll) {
    const ids = people.filter(m => !p || p.votes[m.id] === true).map(m => m.id);
    if (!plan || !ids.includes(plan.me)) {
      return Alert.alert(
        'Only attendees can start this trip',
        'Vote Yes or ask a Yes voter to create it.'
      );
    }
    setSelection(ids);
    setSource(p?.id);
    setName('');
    setTripLocation(null);
    setEditing(true);
    scroll.current?.scrollTo({ y: 0 });
  }

  const choices = options.map(label => label.trim()).filter(Boolean);
  const duplicate = new Set(choices.map(label => label.toLowerCase())).size !== choices.length;
  const invalid = !question.trim() || (!effectiveForTrip && (choices.length < 2 || duplicate));

  const toggle = (label: string, value: boolean, change: (v: boolean) => void) => (
    <Pressable
      accessibilityRole="checkbox"
      accessibilityLabel={label}
      accessibilityState={{ checked: value }}
      disabled={busy}
      onPress={() => {
        Keyboard.dismiss();
        change(!value);
      }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}
    >
      <Ionicons
        name={value ? 'checkbox' : 'square-outline'}
        size={24}
        color={value ? c.success : c.textSecondary}
      />
      <Text style={{ color: c.text, fontSize: scaleFont(16), flex: 1 }}>{label}</Text>
    </Pressable>
  );

  function resetDraft() {
    Keyboard.dismiss();
    setComposing(false);
    setForTrip(false);
    setMultiple(true);
    setOptions(['', '']);
    setQuestion('');
    setPollLocation(null);
    setError('');
    scroll.current?.scrollTo({ y: 0 });
  }

  const unavailable = !active ? 'This group is inactive.' : error;
  const composer = (
    <>
      <Text style={{ color: c.textSecondary, fontWeight: '600' }}>Question</Text>
      <TextInput
        accessibilityLabel="Poll question"
        value={question}
        onChangeText={setQuestion}
        editable={!busy}
        maxLength={160}
        multiline
        style={input}
        placeholder="Ask a question"
        placeholderTextColor={c.textMuted}
      />
      {allowTripPoll && toggle('For a trip', forTrip, setForTrip)}
      {effectiveForTrip ? (
        <View style={{ gap: 10 }}>
          <Text style={{ color: c.textSecondary }}>
            Members choose one answer. Only Yes voters will be included when you create the trip.
          </Text>
          <View style={row}>
            {['Yes', 'No'].map(v => (
              <Text key={v} style={input}>
                {v}
              </Text>
            ))}
          </View>
        </View>
      ) : (
        <>
          <Text style={{ color: c.textSecondary, fontWeight: '600' }}>Options</Text>
          {options.map((value, i) => (
            <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <TextInput
                accessibilityLabel={`Option ${i + 1}`}
                style={[input, { flex: 1 }]}
                value={value}
                placeholder={`Option ${i + 1}`}
                placeholderTextColor={c.textMuted}
                maxLength={80}
                editable={!busy}
                onChangeText={text => setOptions(old => old.map((s, j) => (j === i ? text : s)))}
              />
              {options.length > 2 && (
                <Pressable
                  accessibilityLabel={`Remove option ${i + 1}`}
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => setOptions(old => old.filter((_, j) => j !== i))}
                  style={{ padding: 10 }}
                >
                  <Ionicons name="remove-circle-outline" size={22} color={c.danger} />
                </Pressable>
              )}
            </View>
          ))}
          {duplicate && <Text style={{ color: c.danger }}>Each option needs a different name.</Text>}
          {options.length < 12 &&
            button('+ Add option', () => setOptions(old => [...old, '']), false, busy)}
          {toggle('Allow multiple answers', multiple, setMultiple)}
        </>
      )}

      {/* Optional Map Location Picker for Poll */}
      <View style={{ gap: 8, marginTop: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
          <Text style={{ color: c.textSecondary, fontWeight: '600' }}>Location on Map (Optional)</Text>
          {pollLocation && (
            <Pressable onPress={() => setPollLocation(null)}>
              <Text style={{ color: c.danger, fontSize: scaleFont(13), fontWeight: '600' }}>Remove</Text>
            </Pressable>
          )}
        </View>
        {pollLocation ? (
          <View style={{ gap: 8, borderRadius: 12, padding: 10, backgroundColor: c.inputBackground, borderWidth: 1, borderColor: c.border }}>
            <LocationMapView
              latitude={pollLocation.latitude}
              longitude={pollLocation.longitude}
              markerCoords={{ latitude: pollLocation.latitude, longitude: pollLocation.longitude }}
              zoom={14}
              height={110}
              borderRadius={10}
              showControls={false}
              onPress={() => setLocationPickerTarget('poll')}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <Ionicons name="location" size={16} color={c.primary} />
              <View style={{ flex: 1 }}>
                <Text style={{ color: c.text, fontWeight: '700', fontSize: scaleFont(14) }} numberOfLines={1}>
                  {pollLocation.name}
                </Text>
                {!!pollLocation.address && (
                  <Text style={{ color: c.textSecondary, fontSize: scaleFont(12) }} numberOfLines={1}>
                    {pollLocation.address}
                  </Text>
                )}
              </View>
              <Pressable onPress={() => setLocationPickerTarget('poll')} style={{ paddingHorizontal: 10, paddingVertical: 6, borderRadius: 8, backgroundColor: c.cardSecondary }}>
                <Text style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(12) }}>Change</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() => {
              Keyboard.dismiss();
              setLocationPickerTarget('poll');
            }}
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
            <Text style={{ color: c.primary, fontWeight: '600', fontSize: scaleFont(14) }}>
              Select Location on Map
            </Text>
          </Pressable>
        )}
      </View>
    </>
  );

  const choiceCards = (
    <>
      {plan?.choices?.map(p => (
        <View key={p.id} style={{ gap: 8, borderRadius: 16, backgroundColor: c.card, padding: 14 }}>
          <Text style={heading}>{p.question}</Text>
          <Text style={{ color: c.textSecondary }}>
            {p.multiple ? 'Select one or more' : 'Select one'}
          </Text>
          {p.options.map((label, i) => {
            const own = p.votes[plan.me] || [];
            const checked = own.includes(i);
            const voters = Object.keys(p.votes).filter(id => p.votes[id].includes(i));
            const selected = checked
              ? own.filter(j => j !== i)
              : p.multiple
              ? [...own, i]
              : [i];
            return (
              <Pressable
                key={i}
                accessibilityRole={p.multiple ? 'checkbox' : 'radio'}
                accessibilityState={{ checked, disabled: !ready }}
                disabled={!ready}
                onPress={() => void run('pick', { poll: p.id, selected })}
                style={{
                  borderRadius: 10,
                  padding: 12,
                  gap: 5,
                  backgroundColor: checked ? c.successBg : c.inputBackground,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <Ionicons
                    name={checked ? 'checkmark-circle' : 'ellipse-outline'}
                    size={20}
                    color={checked ? c.success : c.textMuted}
                  />
                  <Text style={{ flex: 1, color: c.text, fontSize: scaleFont(15) }}>{label}</Text>
                  <Text
                    numberOfLines={1}
                    adjustsFontSizeToFit
                    minimumFontScale={0.72}
                    style={{ color: c.text }}
                  >
                    {voters.length}
                  </Text>
                </View>
                {voters.length > 0 && (
                  <Text style={{ color: c.textSecondary }}>
                    {voters
                      .map(id =>
                        id === plan.me
                          ? 'You'
                          : people.find(m => m.id === id)?.display_name || 'Member'
                      )
                      .join(', ')}
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      ))}
    </>
  );

  const tripCards = (
    <>
      {!!plan?.polls.length && <Text style={heading}>Trip polls</Text>}
      {plan?.polls.map(p => {
        const yes = Object.values(p.votes).filter(Boolean).length;
        return (
          <View
            key={p.id}
            style={{ gap: 10, borderTopWidth: 1, borderColor: c.border, paddingVertical: 14 }}
          >
            <Text style={heading}>{p.question}</Text>
            <View style={row}>
              {[true, false].map(a =>
                button(
                  `${a ? 'Yes' : 'No'} · ${a ? yes : Object.keys(p.votes).length - yes}`,
                  () => void run('vote', { poll: p.id, answer: a }),
                  p.votes[plan.me] === a,
                  !rosterReady || editing
                )
              )}
            </View>
            <Text style={{ color: c.textSecondary }}>
              {people
                .filter(m => p.votes[m.id])
                .map(m => (m.id === plan.me ? 'You' : m.display_name))
                .join(', ') || 'No Yes votes yet'}
            </Text>
            {button(
              'Create trip with Yes voters',
              () => start(p),
              false,
              !rosterReady || !yes || editing
            )}
          </View>
        );
      })}
    </>
  );

  return (
    <View style={close ? { height: Math.min(height * 0.72, 620), flexShrink: 1 } : { flex: 1 }}>
      {composing && (
        <View
          style={{
            ...row,
            alignItems: 'center',
            maxWidth: 840,
            width: '100%',
            alignSelf: 'center',
            paddingHorizontal: 16,
            paddingVertical: 8,
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Cancel poll"
            disabled={busy}
            style={{ width: 40, height: 44, justifyContent: 'center' }}
            onPress={() => {
              resetDraft();
              back?.();
            }}
          >
            <Ionicons name="chevron-back" size={24} color={c.text} />
          </Pressable>
          <Text
            style={[heading, { flex: 1 }]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.72}
          >
            Create poll
          </Text>
          {button(
            busy ? 'Please wait…' : 'Post poll',
            () => {
              Keyboard.dismiss();
              void run(
                effectiveForTrip ? 'ask' : 'post_choice',
                effectiveForTrip
                  ? { title: question.trim() }
                  : { title: question.trim(), labels: choices, multi: multiple }
              );
            },
            true,
            !ready || invalid
          )}
        </View>
      )}
      <ScrollView
        ref={scroll}
        style={{ backgroundColor: close ? c.card : c.background, flex: 1 }}
        automaticallyAdjustKeyboardInsets={!close}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          maxWidth: 840,
          width: '100%',
          alignSelf: 'center',
          gap: 12,
          padding: 18,
          paddingBottom: close ? 12 : 100,
        }}
      >
        {!!unavailable && <Text style={{ color: c.danger }}>{unavailable}</Text>}
        {!!error && (!composing || !myId) && button('Retry sync', () => void run('list'), false, busy)}
        {composing ? (
          composer
        ) : (
          <>
            <View style={{ ...row, alignItems: 'center', justifyContent: 'space-between' }}>
              <Text style={heading}>Group trips</Text>
              {close && button('Done', close)}
            </View>
            <View style={row}>
              {!editing &&
                button(
                  'Create poll',
                  () => {
                    scroll.current?.scrollTo({ y: 0 });
                    setComposing(true);
                  },
                  true,
                  !active || busy
                )}
              {!editing &&
                allowTripPoll &&
                button('+ Create trip', () => start(), false, !rosterReady)}
              {button(
                busy ? 'Syncing…' : 'Refresh',
                () => {
                  setEditing(false);
                  void run('list');
                },
                false,
                busy
              )}
            </View>
            {editing && (
              <>
                <Text style={heading}>{source ? 'Yes voters' : 'Who’s going?'}</Text>
                <TextInput
                  style={input}
                  value={name}
                  maxLength={100}
                  placeholder="Trip name"
                  placeholderTextColor={c.textMuted}
                  onChangeText={setName}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={busy}
                  onPress={() => setLocationPickerTarget('trip')}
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
                {people
                  .filter(m => !source || selection.includes(m.id))
                  .map(m => {
                    const chosen = selection.includes(m.id);
                    const me = m.id === plan?.me;
                    return (
                      <Pressable
                        key={m.id}
                        accessibilityRole="checkbox"
                        accessibilityState={{ checked: chosen }}
                        disabled={me || !!source || busy}
                        style={{ paddingVertical: 9 }}
                        onPress={() =>
                          setSelection(
                            chosen ? selection.filter(v => v !== m.id) : [...selection, m.id]
                          )
                        }
                      >
                        <Text style={{ color: c.text, fontSize: scaleFont(16) }}>
                          {chosen ? '✓  ' : '○  '}
                          {me ? 'You' : m.display_name}
                        </Text>
                      </Pressable>
                    );
                  })}
                <View style={row}>
                  {button(
                    `Create trip · ${selection.length}`,
                    () =>
                      void run('create', {
                        title: name.trim(),
                        poll: source || null,
                        roster: selection,
                      }),
                    true,
                    !rosterReady || !name.trim()
                  )}
                  {button('Cancel', () => setEditing(false), false, busy)}
                </View>
              </>
            )}
            {!editing && (
              <>
                {onPosted ? (
                  <Text style={{ color: c.textSecondary }}>
                    Vote, see details and create trips from polls in the group chat.
                  </Text>
                ) : (
                  <>
                    {plan && !plan.polls.length && !plan.choices?.length && (
                      <Text style={{ color: c.textSecondary }}>No polls yet</Text>
                    )}
                    {tripFirst ? tripCards : choiceCards}
                    {tripFirst ? choiceCards : tripCards}
                  </>
                )}
                {allowTripPoll && (
                  <>
                    <Text style={heading}>Your trips in this group</Text>
                    {trips
                      .filter(t => t.parent_group_id === id && t.trip_type === 'trip')
                      .map(t => (
                        <View key={t.id}>{button(t.name, () => open(t.id))}</View>
                      ))}
                    {!trips.some(t => t.parent_group_id === id) && (
                      <Text style={{ color: c.textSecondary }}>No trips yet</Text>
                    )}
                  </>
                )}
                <View style={row}>
                  {!close && button('Group chat & expenses', () => open(id))}
                  {button('Members', () => open(id, true))}
                </View>
              </>
            )}
          </>
        )}
      </ScrollView>
      {locationPickerTarget && (
        <LocationPickerModal
          visible
          onClose={() => setLocationPickerTarget(null)}
          mode="location"
          title={locationPickerTarget === 'trip' ? 'Select Trip Destination' : 'Select Poll Location'}
          initialLocation={locationPickerTarget === 'trip' ? tripLocation : pollLocation}
          onConfirmLocation={sel => {
            if (sel.latitude === null || sel.longitude === null) return;
            const meta: SavedLocationMeta = {
              name: sel.title || sel.label,
              address: sel.subtitle || null,
              latitude: sel.latitude,
              longitude: sel.longitude,
            };
            if (locationPickerTarget === 'trip') setTripLocation(meta);
            else setPollLocation(meta);
          }}
        />
      )}
    </View>
  );
}
