import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, uploadPhoto, type User } from '../lib/api';
import { submit } from '../lib/queue';
import { DamageInput, type Damage } from '../components/DamageInput';
import type { Task } from './Home';
import { Banner, Button, C, Field, s } from '../ui';

interface Vehicle { id: string; vin: string; brand: string; model: string; entity: string; status: string; bay: string | null; siteId: string | null }
export interface Outcome { title: string; detail: string; warn?: string }

const STATUS_LABEL: Record<string, string> = { IN_YARD: 'In storage', PDI: 'Awaiting PDI', READY: 'Ready for delivery', ON_HOLD: 'On hold', EXPECTED: 'Expected', DELIVERED: 'Delivered' };

/** Confirms a task on a scanned car, or offers the free actions for a looked-up car. */
export function VehicleScreen({ user, vin, task, onDone, onBack }: { user: User; vin: string; task?: Task; onDone: (o: Outcome) => void; onBack: () => void }) {
  const insets = useSafeAreaInsets();
  const [v, setV] = useState<Vehicle | null>(null);
  const [offline, setOffline] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [damage, setDamage] = useState<Damage>({ damaged: false, notes: '', photos: [] });
  const [toBay, setToBay] = useState('');
  const isOperator = user.role === 'OPERATOR' || user.role === 'MANAGER' || user.role === 'ADMIN';

  useEffect(() => {
    api<Vehicle>(`/vehicles/by-vin/${vin}`)
      .then(setV)
      .catch((e) => {
        if (e instanceof ApiError) setError(e.status === 404 ? `${vin} is not in this yard.` : e.message);
        else if (task) setOffline(true); // no signal: the task holds enough to confirm it offline
        else setError('No connection. Looking up a car needs signal.');
      });
  }, [vin, task]);

  const vehicleId = v?.id ?? task?.vehicleId;

  async function go(actions: { label: string; path: string; method: 'POST' | 'PATCH'; body: unknown }[], outcome: Outcome, holdOnDamage = true) {
    if (damage.damaged && !damage.notes.trim()) return setError('Describe the damage first.');
    setBusy(true);
    setError(null);
    try {
      let queued = false;
      const all = holdOnDamage && damage.damaged && vehicleId
        ? [{ label: `Hold ${vin}`, path: `/vehicles/${vehicleId}/status`, method: 'POST' as const, body: { status: 'ON_HOLD', reason: damage.notes.trim() } }, ...actions]
        : actions;
      for (const a of all) queued = (await submit(a)) === 'queued' || queued;
      let warn: string | undefined;
      if (damage.photos.length && vehicleId) {
        try {
          for (const p of damage.photos) await uploadPhoto(vehicleId, p.uri, p.size);
        } catch {
          warn = 'Photos could not be uploaded. Take them again when you have signal.';
        }
      }
      onDone(queued ? { ...outcome, title: 'Saved on this phone', detail: 'No signal: it will be sent automatically when the phone is back online.', warn } : { ...outcome, warn });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not save. Try again.');
    } finally {
      setBusy(false);
    }
  }

  const header = task ? (task.type === 'MOVE' ? 'Confirm move' : task.title) : 'Vehicle';

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: '#fff' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ fontSize: 28, color: C.ink }}>‹</Text>
        </Pressable>
        <Text style={s.h2}>{header}</Text>
      </View>
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        {error && <Banner kind="error">{error}</Banner>}
        {offline && <Banner kind="info">No signal. You can still confirm; it will be sent later.</Banner>}
        {(v || task) && (
          <>
            <Banner kind="ok">VIN matched{task ? ' to the task' : ''}</Banner>
            <Text style={s.mono}>{vin}</Text>
            <Text style={{ fontSize: 16, fontWeight: '600', color: C.ink }}>
              {v?.brand ?? task?.brand} {v?.model ?? task?.model}
              {v ? ` · ${STATUS_LABEL[v.status] ?? v.status}` : ''}
            </Text>

            {task?.type === 'MOVE' && (
              <View style={{ flexDirection: 'row', alignItems: 'center', backgroundColor: C.ground, borderRadius: 12, padding: 14 }}>
                <View style={{ flex: 1 }}>
                  <Text style={s.muted}>From</Text>
                  <Text style={{ fontSize: 24, fontWeight: '700', color: C.ink }}>{v?.bay ?? task.fromBay ?? '—'}</Text>
                </View>
                <Text style={{ fontSize: 22, color: C.muted }}>→</Text>
                <View style={{ flex: 1, alignItems: 'flex-end' }}>
                  <Text style={s.muted}>To</Text>
                  <Text style={{ fontSize: 24, fontWeight: '700', color: C.ink }}>{task.toBay}</Text>
                </View>
              </View>
            )}
            {!task && v && <Text style={s.body}>Current bay: {v.bay ?? 'not parked'}</Text>}

            {isOperator && <DamageInput value={damage} onChange={setDamage} onError={setError} />}

            {task && isOperator && (
              <View style={{ gap: 10, marginTop: 8 }}>
                {task.type !== 'MOVE' && task.status === 'OPEN' && (
                  <Button title="Start task" variant="outline" busy={busy} onPress={() => void go([{ label: `${task.ref} started`, path: `/tasks/${task.id}`, method: 'PATCH', body: { status: 'IN_PROGRESS' } }], { title: `${task.ref} started`, detail: 'Logged with your name and time.' })} />
                )}
                <Button
                  title={task.type === 'MOVE' ? 'Confirm move' : 'Complete task'}
                  busy={busy}
                  onPress={() =>
                    void go([{ label: `${task.ref} done`, path: `/tasks/${task.id}`, method: 'PATCH', body: { status: 'DONE' } }], {
                      title: task.type === 'MOVE' ? `Moved to ${task.toBay}` : `${task.ref} completed`,
                      detail: 'Saved with your name and time. The yard map updates for everyone.',
                    })
                  }
                />
              </View>
            )}

            {!task && v && (
              <View style={{ gap: 10, marginTop: 8 }}>
                <Field label={isOperator ? 'Move to bay' : 'Request move to bay'} placeholder="e.g. C-02-1" value={toBay} onChangeText={(t) => setToBay(t.toUpperCase())} autoCapitalize="characters" />
                <Button
                  title={isOperator ? 'Move' : 'Request move'}
                  variant="dark"
                  busy={busy}
                  disabled={!/^[A-Z]-\d{2}-\d{1,2}$/.test(toBay)}
                  onPress={() =>
                    void go(
                      [{ label: `Move ${vin} to ${toBay}`, path: `/vehicles/${v.id}/${isOperator ? 'move' : 'move-request'}`, method: 'POST', body: { toBay } }],
                      { title: isOperator ? `Moved to ${toBay}` : 'Move requested', detail: isOperator ? 'The yard map updates for everyone.' : 'The yard team will move it.' },
                    )
                  }
                />
                {isOperator && v.status === 'READY' && v.siteId && (
                  <Button
                    title="Release to transporter (gate-out)"
                    variant="amber"
                    busy={busy}
                    onPress={() =>
                      void go(
                        [{ label: `Gate-out ${vin}`, path: '/gate-events', method: 'POST', body: { siteId: v.siteId, vin, direction: 'OUT', condition: damage.damaged ? 'DAMAGE' : 'OK', ...(damage.damaged && { notes: damage.notes.trim() }) } }],
                        { title: 'Gate-out recorded', detail: `${vin} has left the yard.` },
                        false,
                      )
                    }
                  />
                )}
                {isOperator && damage.damaged && v.status !== 'ON_HOLD' && (
                  <Button title="Place on hold" variant="danger" busy={busy} onPress={() => void go([], { title: 'Placed on hold', detail: 'Managers can see the damage report and photos.' })} />
                )}
              </View>
            )}
          </>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
