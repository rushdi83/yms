import type { ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, TextInput, View, type TextInputProps, type ViewStyle } from 'react-native';

export const C = {
  ink: '#14171C',
  ink2: '#3A414C',
  muted: '#5B6472',
  line: '#E2E5EA',
  line2: '#C9CED6',
  ground: '#F3F4F6',
  blue: '#1F5FD1',
  amber: '#F59E0B',
  red: '#9B1C1C',
  redTint: '#FEF2F2',
  green: '#166534',
  greenTint: '#DCFCE7',
  orangeTint: '#FDECD8',
  orange: '#9A4409',
};

type Variant = 'primary' | 'dark' | 'amber' | 'outline' | 'danger';
export function Button({ title, onPress, variant = 'primary', disabled, busy, style }: { title: string; onPress: () => void; variant?: Variant; disabled?: boolean; busy?: boolean; style?: ViewStyle }) {
  const v = {
    primary: { bg: C.blue, fg: '#fff', bd: C.blue },
    dark: { bg: C.ink, fg: '#fff', bd: C.ink },
    amber: { bg: C.amber, fg: C.ink, bd: C.amber },
    outline: { bg: '#fff', fg: C.ink, bd: C.line2 },
    danger: { bg: '#fff', fg: C.red, bd: C.red },
  }[variant];
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled: disabled || busy }}
      disabled={disabled || busy}
      onPress={onPress}
      style={({ pressed }) => [s.btn, { backgroundColor: v.bg, borderColor: v.bd, opacity: disabled ? 0.5 : pressed ? 0.85 : 1 }, style]}
    >
      {busy ? <ActivityIndicator color={v.fg} /> : <Text style={[s.btnText, { color: v.fg }]}>{title}</Text>}
    </Pressable>
  );
}

export function Field({ label, ...props }: TextInputProps & { label: string }) {
  return (
    <View style={{ gap: 6 }}>
      <Text style={s.label}>{label}</Text>
      <TextInput placeholderTextColor="#8A93A0" {...props} accessibilityLabel={label} style={[s.input, props.style]} />
    </View>
  );
}

export function Banner({ kind, children }: { kind: 'error' | 'ok' | 'info'; children: ReactNode }) {
  const c = kind === 'error' ? { bg: C.redTint, fg: C.red } : kind === 'ok' ? { bg: C.greenTint, fg: C.green } : { bg: '#E8F0FD', fg: '#123E8F' };
  return (
    <View accessibilityRole="alert" style={[s.banner, { backgroundColor: c.bg }]}>
      <Text style={{ color: c.fg, fontWeight: '600', fontSize: 14 }}>{children}</Text>
    </View>
  );
}

export const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: C.ground },
  pad: { padding: 20, gap: 14 },
  h1: { fontSize: 26, fontWeight: '700', color: C.ink },
  h2: { fontSize: 18, fontWeight: '600', color: C.ink },
  body: { fontSize: 15, color: C.ink2, lineHeight: 22 },
  muted: { fontSize: 13, color: C.muted },
  mono: { fontFamily: 'Courier', fontSize: 15, color: C.ink },
  label: { fontSize: 13, color: C.ink2 },
  input: { minHeight: 48, borderWidth: 1, borderColor: C.line2, borderRadius: 10, paddingHorizontal: 14, fontSize: 16, backgroundColor: '#fff', color: C.ink },
  btn: { minHeight: 52, borderRadius: 12, borderWidth: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  btnText: { fontSize: 16, fontWeight: '700' },
  card: { backgroundColor: '#fff', borderRadius: 12, borderWidth: 1, borderColor: C.line, padding: 16, gap: 4 },
  banner: { borderRadius: 10, padding: 12 },
  header: { backgroundColor: C.ink, paddingHorizontal: 20, paddingBottom: 18, gap: 4 },
});
