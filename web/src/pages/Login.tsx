import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { api, setSession, type User } from '../lib/api';
import { ErrorBox } from '../components/ui';

type Step = { kind: 'password' } | { kind: 'mfa'; token: string } | { kind: 'enroll'; token: string; secret: string; qr: string };

export function LoginPage() {
  const [step, setStep] = useState<Step>({ kind: 'password' });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const [ssoEnabled, setSsoEnabled] = useState(false);
  const ssoFailed = new URLSearchParams(window.location.search).get('sso') === 'failed';

  useEffect(() => {
    api<{ enabled: boolean }>('/auth/sso/enabled').then((r) => setSsoEnabled(r.enabled)).catch(() => undefined);
  }, []);

  async function run(fn: () => Promise<void>) {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  }

  const submitPassword = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      const r = await api<{ next: 'mfa' | 'enroll'; mfaToken: string }>('/auth/login', { method: 'POST', body: { email, password } });
      setPassword('');
      if (r.next === 'mfa') return setStep({ kind: 'mfa', token: r.mfaToken });
      const en = await api<{ secret: string; otpauthUri: string }>('/auth/mfa/enroll', { method: 'POST', body: { mfaToken: r.mfaToken } });
      setStep({ kind: 'enroll', token: r.mfaToken, secret: en.secret, qr: await QRCode.toDataURL(en.otpauthUri, { margin: 1, width: 200 }) });
    });
  };

  const submitCode = (e: FormEvent) => {
    e.preventDefault();
    if (step.kind === 'password') return;
    void run(async () => {
      const r = await api<{ accessToken: string; user: User }>('/auth/mfa/verify', { method: 'POST', body: { mfaToken: step.token, code } });
      setSession(r.accessToken, r.user);
    });
  };

  return (
    <div className="login">
      <div className="card">
        <h1>R.A Shihab Yard Management</h1>
        {ssoFailed && <div className="alert error">Company sign-in did not complete. Try again.</div>}
        <ErrorBox error={error} />

        {step.kind === 'password' && (
          <>
            {ssoEnabled && (
              <>
                <a className="btn dark" href="/api/v1/auth/sso/start?client=web" style={{ display: 'grid', placeItems: 'center', textDecoration: 'none' }}>
                  Sign in with company account
                </a>
                <div className="divider">3PL or transporter</div>
              </>
            )}
            <form onSubmit={submitPassword} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <label className="field">
                Work e-mail
                <input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label className="field">
                Password
                <input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              <button className="btn primary" disabled={busy}>
                Continue
              </button>
            </form>
          </>
        )}

        {step.kind !== 'password' && (
          <form onSubmit={submitCode} style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {step.kind === 'enroll' ? (
              <>
                <p style={{ margin: 0 }}>Set up two-step sign-in. Scan this code with Microsoft or Google Authenticator, then enter the 6-digit code it shows.</p>
                <img src={step.qr} alt="Authenticator QR code" width={200} height={200} style={{ alignSelf: 'center' }} />
                <p className="muted mono" style={{ margin: 0, wordBreak: 'break-all' }}>
                  Can’t scan? Enter this key: {step.secret}
                </p>
              </>
            ) : (
              <p style={{ margin: 0 }}>Enter the 6-digit code from your authenticator app.</p>
            )}
            <label className="field">
              Code
              <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
            </label>
            <button className="btn primary" disabled={busy || code.length !== 6}>
              Verify
            </button>
            <button type="button" className="btn" onClick={() => setStep({ kind: 'password' })}>
              Back
            </button>
          </form>
        )}
      </div>
    </div>
  );
}
