import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { CameraView, useCameraPermissions } from 'expo-camera';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { extractVin, isVin } from '../lib/vin';
import { Banner, Button, C, Field, s } from '../ui';

export function ScanScreen({ title, expectedVin, onVin, onBack }: { title: string; expectedVin?: string; onVin: (vin: string) => void; onBack: () => void }) {
  const insets = useSafeAreaInsets();
  const [permission, requestPermission] = useCameraPermissions();
  const [manual, setManual] = useState(false);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  const handled = useRef(false);

  const accept = (vin: string) => {
    if (expectedVin && vin !== expectedVin) {
      setError(`Wrong car: scanned ${vin}, the task is for ${expectedVin}.`);
      handled.current = false;
      return;
    }
    onVin(vin);
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#0B0D10', paddingTop: insets.top + 8, paddingBottom: insets.bottom + 16, paddingHorizontal: 20, gap: 14 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={onBack} style={{ minWidth: 44, minHeight: 44, justifyContent: 'center' }}>
          <Text style={{ color: '#fff', fontSize: 28 }}>‹</Text>
        </Pressable>
        <Text style={{ color: '#fff', fontSize: 18, fontWeight: '600' }}>Scan VIN</Text>
      </View>
      <Text style={{ color: '#C9CED6', fontSize: 14 }}>{title}</Text>
      {error && <Banner kind="error">{error}</Banner>}

      {manual ? (
        <View style={[s.card, { gap: 12 }]}>
          <Field label="VIN (17 characters)" value={typed} onChangeText={(t) => setTyped(t.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 17))} autoCapitalize="characters" autoCorrect={false} style={s.mono} />
          <Button title="Continue" onPress={() => (isVin(typed) ? accept(typed) : setError('That is not a valid VIN (no I, O or Q; 17 characters).'))} disabled={typed.length !== 17} />
        </View>
      ) : !permission ? (
        <View style={{ flex: 1 }} />
      ) : !permission.granted ? (
        <View style={[s.card, { gap: 12 }]}>
          <Text style={s.body}>The camera is needed to scan VIN barcodes.</Text>
          <Button title="Allow camera" onPress={() => void requestPermission()} />
        </View>
      ) : (
        <View style={{ flex: 1, borderRadius: 16, overflow: 'hidden', backgroundColor: '#1A1E24' }}>
          <CameraView
            style={{ flex: 1 }}
            facing="back"
            barcodeScannerSettings={{ barcodeTypes: ['code39', 'code128', 'datamatrix', 'qr', 'pdf417'] }}
            onBarcodeScanned={({ data }) => {
              if (handled.current) return;
              const vin = extractVin(data);
              if (!vin) return;
              handled.current = true;
              accept(vin);
            }}
          />
          <View pointerEvents="none" style={{ position: 'absolute', top: '38%', left: 20, right: 20, height: 110, borderWidth: 3, borderColor: C.amber, borderRadius: 10 }} />
          <Text style={{ position: 'absolute', bottom: 16, alignSelf: 'center', color: '#C9CED6', fontSize: 13 }}>Align the VIN barcode inside the frame</Text>
        </View>
      )}

      <Button title={manual ? 'Use camera' : 'Enter VIN manually'} variant="outline" onPress={() => setManual(!manual)} />
    </View>
  );
}
