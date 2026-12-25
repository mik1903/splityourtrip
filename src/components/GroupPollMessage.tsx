import React, { useState } from 'react';
import { Alert, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../theme/useThemeStore';
import { useResponsive } from '../theme/responsive';
import type { TripMember } from '../types/database';
import type { ChatPoll } from '../features/trips/groupPollUtils';
import { StandardBottomSheet } from './StandardBottomSheet';

export type { ChatPoll };

type Props = {
  poll: ChatPoll;
  me: string;
  members: TripMember[];
  active: boolean;
  time: string;
  submit: (action: string, params: Record<string, unknown>) => Promise<void>;
};

export default function GroupPollMessage({ poll, me, members, active, time, submit }: Props) {
  const { colors: c } = useTheme();
  const { scaleFont, isSmall } = useResponsive();
  const [sheet, setSheet] = useState<'details' | 'create'>();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
  const editable = active && !poll.converted && Boolean(me);
  const heading = { fontSize: scaleFont(17), fontWeight: '700', color: c.text } as const;
  const small = { fontSize: scaleFont(13), color: c.textSecondary };
  const row = { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' } as const;

  async function run(action: string, params: Record<string, unknown>) {
    if (busy || !editable) return;
    setBusy(true);
    setError('');
    try {
      await submit(action, { poll: poll.id, ...params });
      if (action === 'create') setSheet(undefined);
    } catch {
      setError(
        action === 'create'
          ? 'Could not create trip. Check the latest attendance and try again.'
          : 'Vote could not be saved. Please try again.'
      );
    } finally {
      setBusy(false);
    }
  }

  function vote(index: number) {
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

  const dismiss = () => {
    if (!busy) {
      setSheet(undefined);
      setError('');
    }
  };

  const authorPrefix = poll.author ? `${names(poll.author)} · ` : '';
  const pollLabel = poll.attendance ? 'Trip poll' : 'Poll';
  const voteSummary = `${voters.length} ${voters.length === 1 ? 'vote' : 'votes'}`;
  const subLabel = poll.converted
    ? `Trip created · Voting closed · ${voteSummary}`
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
      </View>

      <Text style={heading}>{poll.question}</Text>
      <Text style={small}>{subLabel}</Text>

      {poll.options.map((label, i) => {
        const checked = own.includes(i);
        return (
          <Pressable
            key={i}
            accessibilityRole={poll.multiple ? 'checkbox' : 'radio'}
            accessibilityState={{ checked, disabled: busy || !editable }}
            disabled={busy || !editable}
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
          editable &&
          action(
            'Create trip',
            () => {
              if (!yes.includes(me)) {
                return Alert.alert(
                  'Vote Yes first',
                  'Only someone attending can create this trip.'
                );
              }
              setError('');
              setSheet('create');
            },
            true,
            busy
          )}
      </View>

      {sheet && (
        <StandardBottomSheet
          visible
          onClose={dismiss}
          sheetStyle={{ maxWidth: 640, width: '100%', alignSelf: 'center' }}
          contentStyle={{ gap: 14, maxWidth: 840, width: '100%', alignSelf: 'center' }}
        >
          <Text style={heading}>{sheet === 'create' ? 'Create trip' : 'Poll details'}</Text>
          <Text style={{ color: c.text, fontSize: scaleFont(16) }}>{poll.question}</Text>
          {sheet === 'create' ? (
            <>
              <TextInput
                accessibilityLabel="Trip name"
                placeholder="Trip name"
                placeholderTextColor={c.textMuted}
                style={{
                  color: c.text,
                  backgroundColor: c.inputBackground,
                  borderRadius: 12,
                  padding: 14,
                  fontSize: scaleFont(16),
                }}
                maxLength={100}
                editable={!busy}
                value={title}
                onChangeText={setTitle}
              />
              <Text style={small}>Going · {yes.length}</Text>
              {yes.map(id => (
                <Text key={id} style={{ color: c.text }}>
                  {names(id)}
                </Text>
              ))}
              {!!error && <Text style={{ color: c.danger }}>{error}</Text>}
              {action(
                'Create trip',
                () => void run('create', { title: title.trim(), roster: yes }),
                true,
                busy || !title.trim() || !yes.includes(me) || !editable
              )}
            </>
          ) : (
            <>
              <Text style={small}>
                {poll.author ? `Posted by ${names(poll.author)} · ` : ''}
                {voters.length} voted
              </Text>
              {poll.options.map((label, i) => (
                <View key={i} style={{ gap: 5 }}>
                  <Text style={{ fontWeight: '600', color: c.text }}>
                    {label} · {answers[i].length}
                  </Text>
                  <Text style={small}>{answers[i].map(names).join(', ') || 'No votes'}</Text>
                </View>
              ))}
            </>
          )}
          {action(sheet === 'create' ? 'Cancel' : 'Done', dismiss, false, busy)}
        </StandardBottomSheet>
      )}
    </View>
  );
}
