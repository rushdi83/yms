import { useEffect, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, ApiError, uploadPhoto, type User } from '../lib/api';
import { DamageInput, type Damage } from '../components/DamageInput';
import type { Outcome } from './Vehicle';
import { Banner, Button, C, Field, s } from '../ui';

/** Gate-in needs signal: it checks the VIN, parks the car and opens a damage claim when needed. */
export function GateInScreen({ user, vin, onDone, onBack }: { user: User; vin: string; onDone: (o: Outcome) => void; onBack: () => void }) {
  const insets = useSafeAreaInsets();
  const [siteId, setSiteId] = useState<string | null>(user.siteId);
  const [known, setKnown] = useState<boolean | null>(null);
  const [details, setDetails] = useState({ entity: 'AHM' as 'AHM' | 'AFM', brand: '', model: '' });
  const [bay, setBay] = useState('');
  const [plate, setPlate] = useState('');
  const [damage, setDamage] = useState<Damage>({ damaged: false, notes: '', photos: [] });
  const [brands, setBrands] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ name: string }[]>('/brands').then((b) => setBrands(b.map((x) => x.name)), () => undefined);
    if (!siteId) api<{ id: string }[]>('/sites').then((s) => setSiteId(s[0]?.id ?? null), () => setError('No connection. Gate-in needs signal.'));
    api(`/vehicles/by-vin/${vin}`).then(
      () => setKnown(true),
      (e) => (e instanceof ApiError && e.status === 404 ? setKnown(false) : setError(e instanceof ApiError ? e.message : 'No connection. Gate-in needs signal.')),
    );
  }, [vin, siteId]);

  async function save() {
    if (damage.damaged && !damage.notes.trim()) return setError('Describe the damage first.');
    if (known === false && (!details.brand || !details.model.trim())) return setError('Choose the brand and enter the model for a car that was not pre-registered.');
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ gateEventId: string; vehicleId: string; status: string; bay: string | null }>('/gate-events', {
        method: 'POST',
        body: {
          siteId,
          vin,
          direction: 'IN',
          condition: damage.damaged ? 'DAMAGE' : 'OK',
          ...(bay && { toBay: bay }),
          ...(plate && { truckPlate: plate }),
          ...(damage.damaged && { notes: damage.notes.trim() }),
          ...(known === false && { vehicle: { ...details, model: details.model.trim() } }),
        },
      });
      let warn: string | undefined;
      try {
        for (const p of damage.photos) await uploadPhoto(r.vehicleId, p.uri, p.size, r.gateEventId);
      } catch {
        warn = 'Photos could not be uploaded. Add them from the vehicle screen.';
      }
      onDone({ title: 'Gate-in recorded', detail: `${vin} is ${r.status === 'ON_HOLD' ? 'on hold for damage' : 'in the yard'}${r.bay ? `, bay ${r.bay}` : ''}.`, warn });
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No connection. Gate-in needs signal.');
    } finally {
      setBusy(false);
    }
  }

  const chip = (on: boolean) => ({ minHeight: 44, paddingHorizontal: 14, borderRadius: 999, borderWidth: 1, borderColor: on ? C.ink : C.line2, backgroundColor: on ? C.ink : '#fff', justifyContent: 'center' as const });

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: '#fff' }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={{ paddingTop: insets.top + 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center' }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ fontSize: 28, color: C.ink }}>‹</Text>
        </Pressable>
        <Text style={s.h2}>Receive car</Text>
      </View>
      <ScrollView contentContainerStyle={[s.pad, { paddingBottom: insets.bottom + 24 }]} keyboardShouldPersistTaps="handled">
        {error && <Banner kind="error">{error}</Banner>}
        <Text style={s.mono}>{vin}</Text>
        {known === false && (
          <View style={{ gap: 10 }}>
            <Banner kind="info">Not pre-registered. Add its details.</Banner>
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['AHM', 'AFM'] as const).map((e) => (
                <Pressable key={e} accessibilityRole="radio" accessibilityState={{ checked: details.entity === e }} onPress={() => setDetails({ ...details, entity: e })} style={chip(details.entity === e)}>
                  <Text style={{ color: details.entity === e ? '#fff' : C.ink2, fontWeight: '600' }}>{e}</Text>
                </Pressable>
              ))}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {brands.map((b) => (
                <Pressable key={b} accessibilityRole="radio" accessibilityState={{ checked: details.brand === b }} onPress={() => setDetails({ ...details, brand: b })} style={chip(details.brand === b)}>
                  <Text style={{ color: details.brand === b ? '#fff' : C.ink2, fontWeight: '600' }}>{b}</Text>
                </Pressable>
              ))}
            </View>
            <Field label="Model" value={details.model} onChangeText={(model) => setDetails({ ...details, model })} />
          </View>
        )}
        <Field label="Park in bay (optional)" placeholder="e.g. A-01-1" value={bay} onChangeText={(t) => setBay(t.toUpperCase())} autoCapitalize="characters" />
        <Field label="Truck plate (optional)" value={plate} onChangeText={setPlate} autoCapitalize="characters" />
        <DamageInput value={damage} onChange={setDamage} onError={setError} />
        <Button title="Confirm gate-in" busy={busy} disabled={known === null || !siteId} onPress={() => void save()} style={{ marginTop: 8 }} />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}
