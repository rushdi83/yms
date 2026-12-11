import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Text, View } from 'react-native';
import { StatusBar } from 'expo-status-bar';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import * as LocalAuthentication from 'expo-local-authentication';
import * as ScreenCapture from 'expo-screen-capture';
import NetInfo from '@react-native-community/netinfo';
import { api, hasStoredSession, refresh, setSignedOutHandler, signOut, type User } from './lib/api';
import { LOCK_AFTER_MS } from './lib/config';
import { setupPinning } from './lib/pinning';
import { clearQueue, flush } from './lib/queue';
import { LoginScreen } from './screens/Login';
import { HomeScreen, type Task } from './screens/Home';
import { ScanScreen } from './screens/Scan';
import { VehicleScreen, type Outcome } from './screens/Vehicle';
import { GateInScreen } from './screens/GateIn';
import { Banner, Button, C, s } from './ui';

type Route =
  | { name: 'home' }
  | { name: 'scan'; purpose: 'task'; task: Task }
  | { name: 'scan'; purpose: 'lookup' | 'gateIn' }
  | { name: 'vehicle'; vin: string; task?: Task }
  | { name: 'gateIn'; vin: string }
  | { name: 'done'; outcome: Outcome };

type Phase = { kind: 'boot' } | { kind: 'fatal'; message: string } | { kind: 'login' } | { kind: 'locked' } | { kind: 'app'; user: User };

export default function App() {
  const [phase, setPhase] = useState<Phase>({ kind: 'boot' });
  const [route, setRoute] = useState<Route>({ name: 'home' });
  const backgroundAt = useRef<number | null>(null);
  const userRef = useRef<User | null>(null);

  const goLogin = useCallback(async () => {
    await clearQueue();
    userRef.current = null;
    setRoute({ name: 'home' });
    setPhase({ kind: 'login' });
  }, []);

  // ---------------------------------------------------------------- start-up
  useEffect(() => {
    void ScreenCapture.preventScreenCaptureAsync().catch(() => undefined);
    setSignedOutHandler(() => void goLogin());
    (async () => {
      try {
        await setupPinning();
      } catch (e) {
        return setPhase({ kind: 'fatal', message: (e as Error).message });
      }
      if (await hasStoredSession()) setPhase({ kind: 'locked' });
      else setPhase({ kind: 'login' });
    })();
  }, [goLogin]);

  // ---------------------------------------------------------------- lock after time in background
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'background' || state === 'inactive') backgroundAt.current ??= Date.now();
      if (state === 'active') {
        const away = backgroundAt.current ? Date.now() - backgroundAt.current : 0;
        backgroundAt.current = null;
        if (away > LOCK_AFTER_MS && userRef.current) setPhase({ kind: 'locked' });
      }
    });
    return () => sub.remove();
  }, []);

  // ---------------------------------------------------------------- send queued actions when signal returns
  useEffect(
    () =>
      NetInfo.addEventListener((n) => {
        if (n.isConnected && userRef.current) void flush();
      }),
    [],
  );

  // Keeps the access token fresh while signed in and open (tokens last 15 minutes).
  useEffect(() => {
    if (phase.kind !== 'app') return;
    const t = setInterval(() => void api('/auth/me').catch(() => undefined), 10 * 60_000);
    return () => clearInterval(t);
  }, [phase.kind]);

  const enter = (user: User) => {
    userRef.current = user;
    setPhase({ kind: 'app', user });
  };

  async function unlock() {
    // A phone with no screen lock is not trusted to keep a session: sign in again.
    const level = await LocalAuthentication.getEnrolledLevelAsync();
    if (level === LocalAuthentication.SecurityLevel.NONE) return void doSignOut();
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: 'Unlock AHM Yard', disableDeviceFallback: false, cancelLabel: 'Cancel' });
    if (!r.success) return;
    const user = await refresh();
    if (user) enter(user);
    else void goLogin();
  }

  async function doSignOut() {
    await signOut();
    await goLogin();
  }

  // ---------------------------------------------------------------- render
  let body: React.ReactNode;
  if (phase.kind === 'boot') body = <View style={{ flex: 1, backgroundColor: C.ink }} />;
  else if (phase.kind === 'fatal')
    body = (
      <View style={[s.screen, s.pad, { justifyContent: 'center' }]}>
        <Banner kind="error">This copy of the app cannot run safely: {phase.message}. Install the official version.</Banner>
      </View>
    );
  else if (phase.kind === 'login') body = <LoginScreen onSignedIn={enter} />;
  else if (phase.kind === 'locked')
    body = (
      <View style={[s.screen, s.pad, { justifyContent: 'center', backgroundColor: C.ink }]}>
        <Text style={[s.h1, { color: '#fff' }]}>AHM Yard is locked</Text>
        <Button title="Unlock" variant="amber" onPress={() => void unlock()} />
        <Button title="Sign out" variant="outline" onPress={() => void doSignOut()} />
      </View>
    );
  else {
    const user = phase.user;
    const home = () => setRoute({ name: 'home' });
    if (route.name === 'home')
      body = (
        <HomeScreen
          user={user}
          onOpenTask={(task) => setRoute({ name: 'scan', purpose: 'task', task })}
          onScan={() => setRoute({ name: 'scan', purpose: 'lookup' })}
          onGateIn={() => setRoute({ name: 'scan', purpose: 'gateIn' })}
          onSignOut={() => void doSignOut()}
        />
      );
    else if (route.name === 'scan')
      body = (
        <ScanScreen
          title={route.purpose === 'task' ? route.task.title : route.purpose === 'gateIn' ? 'Scan the car arriving at the gate' : 'Scan any car to see it and act on it'}
          expectedVin={route.purpose === 'task' ? route.task.vin : undefined}
          onBack={home}
          onVin={(vin) => setRoute(route.purpose === 'task' ? { name: 'vehicle', vin, task: route.task } : route.purpose === 'gateIn' ? { name: 'gateIn', vin } : { name: 'vehicle', vin })}
        />
      );
    else if (route.name === 'vehicle') body = <VehicleScreen user={user} vin={route.vin} task={route.task} onBack={home} onDone={(outcome) => setRoute({ name: 'done', outcome })} />;
    else if (route.name === 'gateIn') body = <GateInScreen user={user} vin={route.vin} onBack={home} onDone={(outcome) => setRoute({ name: 'done', outcome })} />;
    else
      body = (
        <View style={[s.screen, s.pad, { justifyContent: 'center', alignItems: 'center', backgroundColor: '#fff' }]}>
          <Text style={{ fontSize: 56, color: C.green }} accessibilityElementsHidden>
            ✓
          </Text>
          <Text style={[s.h1, { fontSize: 24, textAlign: 'center' }]}>{route.outcome.title}</Text>
          <Text style={[s.body, { textAlign: 'center' }]}>{route.outcome.detail}</Text>
          {route.outcome.warn && <Banner kind="error">{route.outcome.warn}</Banner>}
          <Button title="Back to tasks" variant="dark" onPress={home} style={{ alignSelf: 'stretch', marginTop: 8 }} />
        </View>
      );
  }

  return (
    <SafeAreaProvider>
      <StatusBar style={phase.kind === 'app' && route.name !== 'home' && route.name !== 'scan' ? 'dark' : 'light'} />
      {body}
    </SafeAreaProvider>
  );
}
