import { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, RefreshControl, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, type User } from '../lib/api';
import { flush, pendingCount } from '../lib/queue';
import { Banner, Button, C, s } from '../ui';

export interface Task { id: string; ref: string; type: 'PDI' | 'MAINTENANCE' | 'MOVE'; title: string; status: string; vin: string; brand: string; model: string; fromBay: string | null; toBay: string | null; vehicleId: string; dueAt: string | null }
interface Appt { id: string; dock: number; startsAt: string; endsAt: string; direction: 'IN' | 'OUT'; units: number; status: string; site: string }

const TAG: Record<string, { bg: string; fg: string; label: string }> = {
  MOVE: { bg: '#E8F0FD', fg: '#123E8F', label: 'Move' },
  PDI: { bg: C.orangeTint, fg: C.orange, label: 'PDI' },
  MAINTENANCE: { bg: C.greenTint, fg: C.green, label: 'Maintenance' },
};

export function HomeScreen({ user, onOpenTask, onScan, onGateIn, onSignOut }: { user: User; onOpenTask: (t: Task) => void; onScan: () => void; onGateIn: () => void; onSignOut: () => void }) {
  const insets = useSafeAreaInsets();
  const [tasks, setTasks] = useState<Task[]>([]);
  const [appts, setAppts] = useState<Appt[]>([]);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'ok' | 'info'; text: string } | null>(null);
  const [pending, setPending] = useState(0);
  const [synced, setSynced] = useState<string | null>(null);
  const isTransporter = user.role === 'TRANSPORTER';

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const f = await flush();
      if (f.sent) setMessage({ kind: 'ok', text: `${f.sent} saved action(s) sent.` });
      if (f.failed.length) setMessage({ kind: 'error', text: `Not applied: ${f.failed.map((x) => `${x.label} (${x.reason})`).join('; ')}` });
      if (isTransporter) setAppts(await api<Appt[]>('/appointments'));
      else setTasks(await api<Task[]>('/tasks?status=ACTIVE'));
      setSynced(new Date().toTimeString().slice(0, 5));
    } catch (e) {
      setMessage({ kind: 'error', text: e instanceof ApiError ? e.message : 'Offline — showing the last list. Actions will be sent when you are back online.' });
    } finally {
      setPending(await pendingCount());
      setLoading(false);
    }
  }, [isTransporter]);

  useEffect(() => {
    void load();
  }, [load]);

  return (
    <View style={s.screen}>
      <View style={[s.header, { paddingTop: insets.top + 16 }]}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text style={{ color: '#C9CED6', fontSize: 13, flex: 1 }}>
            {user.name} · {user.siteName ?? user.company}
          </Text>
          <Pressable accessibilityRole="button" onPress={onSignOut} hitSlop={12} style={{ minHeight: 44, justifyContent: 'center' }}>
            <Text style={{ color: '#fff', fontSize: 14 }}>Sign out</Text>
          </Pressable>
        </View>
        <Text style={[s.h1, { color: '#fff', fontSize: 24 }]}>{isTransporter ? 'My bookings' : 'My tasks'}</Text>
        <Text style={{ alignSelf: 'flex-start', fontSize: 12, backgroundColor: pending ? '#5A3A0A' : '#0F3D2E', color: pending ? '#FDE68A' : '#A7F3D0', paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, overflow: 'hidden', marginTop: 4 }}>
          {pending ? `${pending} action(s) waiting for signal` : synced ? `Online · synced ${synced}` : 'Connecting…'}
        </Text>
      </View>

      {message && (
        <View style={{ padding: 16, paddingBottom: 0 }}>
          <Banner kind={message.kind}>{message.text}</Banner>
        </View>
      )}

      {isTransporter ? (
        <FlatList
          data={appts}
          keyExtractor={(a) => a.id}
          contentContainerStyle={{ padding: 16, gap: 10 }}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
          ListEmptyComponent={<Text style={[s.muted, { textAlign: 'center', marginTop: 24 }]}>No bookings this week. Book slots on the web portal.</Text>}
          renderItem={({ item: a }) => (
            <View style={s.card}>
              <Text style={s.muted}>
                {new Date(a.startsAt).toLocaleString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })} · Dock {a.dock}
              </Text>
              <Text style={{ fontSize: 16, fontWeight: '600', color: C.ink }}>
                {a.direction === 'IN' ? 'Inbound' : 'Outbound'} · {a.units} units · {a.site}
              </Text>
              <Text style={s.muted}>{a.status.toLowerCase()}</Text>
              {a.status === 'BOOKED' && (
                <Button
                  title="Cancel booking"
                  variant="danger"
                  style={{ marginTop: 8, minHeight: 44 }}
                  onPress={() => void api(`/appointments/${a.id}`, { method: 'PATCH', body: { status: 'CANCELLED' } }).then(load, (e) => setMessage({ kind: 'error', text: (e as Error).message }))}
                />
              )}
            </View>
          )}
        />
      ) : (
        <FlatList
          data={tasks}
          keyExtractor={(t) => t.id}
          contentContainerStyle={{ padding: 16, gap: 10 }}
          refreshControl={<RefreshControl refreshing={loading} onRefresh={load} />}
          ListEmptyComponent={<Text style={[s.muted, { textAlign: 'center', marginTop: 24 }]}>{loading ? 'Loading…' : 'All tasks done for now.'}</Text>}
          renderItem={({ item: t }) => {
            const tag = TAG[t.type]!;
            return (
              <Pressable accessibilityRole="button" onPress={() => onOpenTask(t)} style={({ pressed }) => [s.card, { opacity: pressed ? 0.8 : 1 }]}>
                <Text style={{ alignSelf: 'flex-start', fontSize: 11, fontWeight: '700', backgroundColor: tag.bg, color: tag.fg, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, overflow: 'hidden' }}>
                  {tag.label} · {t.ref}
                </Text>
                <Text style={{ fontSize: 16, fontWeight: '600', color: C.ink }}>{t.type === 'MOVE' ? `Move ${t.fromBay ?? '—'} → ${t.toBay}` : t.title}</Text>
                <Text style={s.muted}>
                  {t.brand} {t.model} · {t.fromBay ?? 'no bay'} · {t.status === 'IN_PROGRESS' ? 'in progress' : 'open'}
                </Text>
              </Pressable>
            );
          }}
        />
      )}

      {!isTransporter && (
        <View style={{ padding: 16, paddingBottom: insets.bottom + 16, backgroundColor: '#fff', borderTopWidth: 1, borderColor: C.line, flexDirection: 'row', gap: 10 }}>
          <Button title="Scan a VIN" variant="amber" onPress={onScan} style={{ flex: 1 }} />
          {user.role !== 'STAFF' && <Button title="Receive car" variant="dark" onPress={onGateIn} style={{ flex: 1 }} />}
        </View>
      )}
    </View>
  );
}
