import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'kysely';
import { login, PASSWORD, setup, type World } from './helpers.js';
import { totp, verifyTotp, base32Encode, hotp } from '../src/lib/totp.js';
import { decryptField, encryptField } from '../src/lib/crypto.js';

let w: World;
beforeAll(async () => {
  w = await setup();
}, 60_000);
afterAll(async () => w?.close());

describe('crypto primitives', () => {
  it('matches the RFC 4226 HOTP test vectors', () => {
    const key = Buffer.from('12345678901234567890');
    expect([0, 1, 2, 9].map((c) => hotp(key, c))).toEqual(['755224', '287082', '359152', '520489']);
  });
  it('verifies TOTP within ±1 step only', () => {
    const s = base32Encode(Buffer.from('12345678901234567890'));
    const t = Date.UTC(2026, 0, 1);
    expect(verifyTotp(s, totp(s, t), t)).not.toBeNull();
    expect(verifyTotp(s, totp(s, t - 30_000), t)).not.toBeNull();
    expect(verifyTotp(s, totp(s, t - 90_000), t)).toBeNull();
  });
  it('encrypts fields with authenticated encryption', () => {
    const k = Buffer.alloc(32, 1).toString('base64');
    const enc = encryptField('secret', k);
    expect(decryptField(enc, k)).toBe('secret');
    const tampered = enc.slice(0, -2) + (enc.endsWith('A') ? 'BB' : 'AA');
    expect(() => decryptField(tampered, k)).toThrow();
  });
});

describe('sign-in', () => {
  it('requires the MFA step and never returns tokens after the password alone', async () => {
    const r = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'manager@t.sa', password: PASSWORD } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ next: 'mfa' });
    expect(r.json().accessToken).toBeUndefined();
  });

  it('gives the same answer for unknown users and wrong passwords', async () => {
    const a = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'nobody@t.sa', password: 'x' } });
    const b = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'staff@t.sa', password: 'wrong-password' } });
    expect(a.statusCode).toBe(401);
    expect(b.statusCode).toBe(401);
    expect(a.json().message).toBe(b.json().message);
  });

  it('locks the account after 5 failures and audits it', async () => {
    await w.db.updateTable('app_user').set({ failed_attempts: 0, locked_until: null }).where('email', '=', 'staff@t.sa').execute();
    for (let i = 0; i < 5; i++) await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'staff@t.sa', password: 'wrong-password' } });
    const r = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'staff@t.sa', password: PASSWORD } });
    expect(r.statusCode).toBe(423);
    const locked = await w.db.selectFrom('audit_log').select('action').where('action', '=', 'auth.locked').where('user_email', '=', 'staff@t.sa').execute();
    expect(locked.length).toBe(1);
    await w.db.updateTable('app_user').set({ failed_attempts: 0, locked_until: null }).where('email', '=', 'staff@t.sa').execute();
  });

  it('rejects a replayed MFA code', async () => {
    const u = w.users.manager;
    await w.db.updateTable('app_user').set({ totp_last_step: null }).where('id', '=', u.id).execute();
    const code = totp(u.secret);
    const go = async () => {
      const r1 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: u.email, password: PASSWORD } });
      return w.app.inject({ method: 'POST', url: '/api/v1/auth/mfa/verify', payload: { mfaToken: r1.json().mfaToken, code } });
    };
    expect((await go()).statusCode).toBe(200);
    expect((await go()).statusCode).toBe(401);
  });

  it('enrols MFA on first sign-in', async () => {
    await w.db.updateTable('app_user').set({ mfa_enabled: false, totp_secret_enc: null, totp_last_step: null }).where('id', '=', w.users.staff.id).execute();
    const r1 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'staff@t.sa', password: PASSWORD } });
    expect(r1.json().next).toBe('enroll');
    const e = await w.app.inject({ method: 'POST', url: '/api/v1/auth/mfa/enroll', payload: { mfaToken: r1.json().mfaToken } });
    expect(e.json().otpauthUri).toMatch(/^otpauth:\/\/totp\//);
    const r2 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/mfa/verify', payload: { mfaToken: r1.json().mfaToken, code: totp(e.json().secret) } });
    expect(r2.statusCode).toBe(200);
    w.users.staff.secret = e.json().secret;
  });

  it('web sign-in puts the refresh token only in an HttpOnly SameSite=Strict cookie', async () => {
    const { res } = await login(w, 'manager', 'web');
    expect(res.json().refreshToken).toBeUndefined();
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/yms_rt=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
  });

  it('web refresh needs the CSRF header', async () => {
    const { res } = await login(w, 'manager', 'web');
    const rt = String(res.headers['set-cookie']).match(/yms_rt=([^;]+)/)![1]!;
    const no = await w.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies: { yms_rt: rt } });
    expect(no.statusCode).toBe(401);
    const yes = await w.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', cookies: { yms_rt: rt }, headers: { 'x-csrf': '1' } });
    expect(yes.statusCode).toBe(200);
  });

  it('rotates refresh tokens and kills the session family on reuse', async () => {
    const s = await login(w, 'opA', 'mobile');
    const h = { 'x-client': 'mobile' };
    const r1 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: h, payload: { refreshToken: s.refreshToken } });
    expect(r1.statusCode).toBe(200);
    const newRt = r1.json().refreshToken;
    expect(newRt).not.toBe(s.refreshToken);
    // attacker replays the old token
    const replay = await w.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: h, payload: { refreshToken: s.refreshToken } });
    expect(replay.statusCode).toBe(401);
    // the legitimate new token is now dead too, and so is the access token
    const r2 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/refresh', headers: h, payload: { refreshToken: newRt } });
    expect(r2.statusCode).toBe(401);
    const me = await w.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${r1.json().accessToken}` } });
    expect(me.statusCode).toBe(401);
  });

  it('logout ends the session immediately', async () => {
    const s = await login(w, 'opA');
    expect((await w.app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: s.auth })).statusCode).toBe(200);
    expect((await w.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: s.auth })).statusCode).toBe(401);
  });

  it('disabling a user ends their sessions', async () => {
    const admin = await login(w, 'admin');
    const s = await login(w, 'driver');
    await w.app.inject({ method: 'PATCH', url: `/api/v1/users/${w.users.driver.id}`, headers: admin.auth, payload: { disabled: true } });
    expect((await w.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: s.auth })).statusCode).toBe(401);
    await w.app.inject({ method: 'PATCH', url: `/api/v1/users/${w.users.driver.id}`, headers: admin.auth, payload: { disabled: false } });
  });

  it('rejects forged and wrong-type tokens', async () => {
    const r = await w.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: 'Bearer eyJhbGciOiJub25lIn0.eyJzdWIiOiJ4In0.' } });
    expect(r.statusCode).toBe(401);
    const l = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', payload: { email: 'manager@t.sa', password: PASSWORD } });
    const asAccess = await w.app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { authorization: `Bearer ${l.json().mfaToken}` } });
    expect(asAccess.statusCode).toBe(401);
  });
});

describe('API hardening', () => {
  it('sends security headers and a request id', async () => {
    const r = await w.app.inject({ method: 'GET', url: '/health/live' });
    expect(r.headers['strict-transport-security']).toMatch(/max-age=31536000/);
    expect(r.headers['x-content-type-options']).toBe('nosniff');
    expect(r.headers['content-security-policy']).toMatch(/default-src 'none'/);
    expect(r.headers['x-request-id']).toBeTruthy();
  });

  it('rejects unknown fields and bad input without leaking internals', async () => {
    const s = await login(w, 'manager');
    const r = await w.app.inject({ method: 'POST', url: '/api/v1/tasks', headers: s.auth, payload: { vin: "x' OR 1=1 --", type: 'PDI', title: 'x', isAdmin: true } });
    expect(r.statusCode).toBe(400);
    expect(r.body).not.toMatch(/select|postgres|stack/i);
  });

  it('keeps the audit log append-only at database level', async () => {
    await expect(sql`UPDATE audit_log SET action = 'x'`.execute(w.db)).rejects.toThrow(/append-only/);
    await expect(sql`DELETE FROM audit_log`.execute(w.db)).rejects.toThrow(/append-only/);
    await expect(sql`TRUNCATE audit_log`.execute(w.db)).rejects.toThrow(/append-only/);
  });
});
