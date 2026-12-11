import { Pressable, Text, View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import { C, Field, s } from '../ui';

export interface Photo { uri: string; size: number }
export interface Damage { damaged: boolean; notes: string; photos: Photo[] }

/** Condition toggle + damage notes + up to 4 photos (resized to 1600 px JPEG, EXIF dropped). */
export function DamageInput({ value, onChange, onError }: { value: Damage; onChange: (d: Damage) => void; onError: (msg: string) => void }) {
  const pill = (on: boolean, col: string) => ({ flex: 1, minHeight: 48, borderRadius: 10, borderWidth: 2, alignItems: 'center' as const, justifyContent: 'center' as const, borderColor: on ? col : C.line2, backgroundColor: on ? col : '#fff' });

  async function addPhoto() {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) return onError('Camera permission is needed for damage photos.');
    const shot = await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.8, exif: false, allowsEditing: false });
    if (shot.canceled || !shot.assets[0]) return;
    const small = await manipulateAsync(shot.assets[0].uri, [{ resize: { width: 1600 } }], { compress: 0.7, format: SaveFormat.JPEG });
    const size = (await (await fetch(small.uri)).blob()).size;
    onChange({ ...value, photos: [...value.photos, { uri: small.uri, size }] });
  }

  return (
    <View style={{ gap: 10 }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: C.ink }}>Vehicle condition</Text>
      <View style={{ flexDirection: 'row', gap: 8 }}>
        <Pressable accessibilityRole="radio" accessibilityState={{ checked: !value.damaged }} style={pill(!value.damaged, C.green)} onPress={() => onChange({ damaged: false, notes: '', photos: [] })}>
          <Text style={{ fontWeight: '600', color: !value.damaged ? '#fff' : C.ink2 }}>No damage</Text>
        </Pressable>
        <Pressable accessibilityRole="radio" accessibilityState={{ checked: value.damaged }} style={pill(value.damaged, C.red)} onPress={() => onChange({ ...value, damaged: true })}>
          <Text style={{ fontWeight: '600', color: value.damaged ? '#fff' : C.ink2 }}>Report damage</Text>
        </Pressable>
      </View>
      {value.damaged && (
        <>
          <Field label="What is damaged? (required)" value={value.notes} onChangeText={(notes) => onChange({ ...value, notes })} multiline maxLength={300} style={{ minHeight: 70, paddingTop: 12 }} />
          <Pressable
            accessibilityRole="button"
            disabled={value.photos.length >= 4}
            onPress={() => void addPhoto().catch(() => onError('Could not take the photo.'))}
            style={{ minHeight: 48, borderRadius: 10, borderWidth: 1, borderStyle: 'dashed', borderColor: C.red, backgroundColor: C.redTint, alignItems: 'center', justifyContent: 'center' }}
          >
            <Text style={{ color: C.red, fontWeight: '600' }}>Add damage photo ({value.photos.length} of 4)</Text>
          </Pressable>
          <Text style={s.muted}>Photos upload only with a connection. The car goes on hold.</Text>
        </>
      )}
    </View>
  );
}
