import { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, ScrollView, Text, View } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import { api, ApiError, storeSession, type User } from '../lib/api';
import { API_URL, REDIRECT_URI } from '../lib/config';
import { Banner, Button, C, Field, s } from '../ui';

type Step = { kind: 'password' } | { kind: 'mfa'; token: string } | { kind: 'enroll'; token: string; secret: string; uri: string };

export function LoginScreen({ onSignedIn }: { onSignedIn: (u: User) => void }) {
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No connection to the yard system. Check the network and try again.');
    } finally {
      setBusy(false);
    }
  }

  const sso = () =>
    run(async () => {
      const res = await WebBrowser.openAuthSessionAsync(`${API_URL}/api/v1/auth/sso/start?client=mobile`, REDIRECT_URI, { preferEphemeralSession: true });
      if (res.type !== 'success') return;
      const c = new URL(res.url).searchParams.get('code');
      if (!c) throw new ApiError(400, 'Company sign-in did not complete');
      onSignedIn(await storeSession(await api('/auth/sso/exchange', { method: 'POST', body: { code: c } })));
    });

  const submitPassword = () =>
    run(async () => {
      const r = await api<{ next: 'mfa' | 'enroll'; mfaToken: string }>('/auth/login', { method: 'POST', body: { email: email.trim(), password } });
      setPassword('');
      if (r.next === 'mfa') return setStep({ kind: 'mfa', token: r.mfaToken });
      const en = await api<{ secret: string; otpauthUri: string }>('/auth/mfa/enroll', { method: 'POST', body: { mfaToken: r.mfaToken } });
      setStep({ kind: 'enroll', token: r.mfaToken, secret: en.secret, uri: en.otpauthUri });
    });

  const submitCode = () =>
    run(async () => {
      if (step.kind === 'password') return;
      onSignedIn(await storeSession(await api('/auth/mfa/verify', { method: 'POST', body: { mfaToken: step.token, code } })));
    });

  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: C.ink }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={[s.pad, { paddingTop: 80, gap: 18 }]} keyboardShouldPersistTaps="handled">
        <Text style={[s.h1, { color: '#fff', fontSize: 30 }]}>AHM Yard{'\n'}Management</Text>
        {error && <Banner kind="error">{error}</Banner>}

        {step.kind === 'password' ? (
          <>
            <Text style={{ color: '#C9CED6', fontSize: 15 }}>Sign in to see your yard tasks.</Text>
            <Button title="Sign in with company account" variant="outline" onPress={sso} disabled={busy} />
            <Text style={{ color: '#8A93A0', textAlign: 'center', fontSize: 13 }}>— 3PL or transporter —</Text>
            <Field label="Work e-mail" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="username" style={dark} />
            <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete="password" textContentType="password" style={dark} />
            <Button title="Continue" variant="amber" onPress={submitPassword} busy={busy} disabled={!email || !password} />
          </>
        ) : (
          <View style={[s.card, { gap: 14, padding: 20 }]}>
            {step.kind === 'enroll' ? (
              <>
                <Text style={s.h2}>Set up two-step sign-in</Text>
                <Text style={s.body}>Add this account to Microsoft or Google Authenticator, then enter the 6-digit code it shows.</Text>
                <Button title="Open authenticator app" variant="outline" onPress={() => void Linking.openURL(step.uri).catch(() => setError('No authenticator app found. Enter the key below by hand.'))} />
                <Text style={s.muted}>Key: {step.secret}</Text>
              </>
            ) : (
              <>
                <Text style={s.h2}>Verify it’s you</Text>
                <Text style={s.body}>Enter the 6-digit code from your authenticator app.</Text>
              </>
            )}
            <Field label="Code" value={code} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 6))} keyboardType="number-pad" textContentType="oneTimeCode" autoComplete="one-time-code" maxLength={6} style={{ fontSize: 24, letterSpacing: 8, textAlign: 'center' }} />
            <Button title="Verify" onPress={submitCode} busy={busy} disabled={code.length !== 6} />
            <Button title="Back" variant="outline" onPress={() => setStep({ kind: 'password' })} />
            <Text style={s.muted}>After 5 wrong attempts the account locks for 15 minutes.</Text>
          </View>
        )}
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const dark = { backgroundColor: '#222831', borderColor: '#3A414C', color: '#fff' };
