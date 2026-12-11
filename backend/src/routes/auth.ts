import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { audit } from '../lib/audit.js';
import { decryptField, encryptField, hashPassword, passwordProblem, randomToken, sha256, verifyPassword } from '../lib/crypto.js';
import { badRequest, HttpError, parse, unauthorized } from '../lib/errors.js';
import { newTotpSecret, otpauthUri, verifyTotp } from '../lib/totp.js';

const RT_COOKIE = 'yms_rt';
const SSO_COOKIE = 'yms_sso';

const clientOf = (req: FastifyRequest): 'web' | 'mobile' => (req.headers['x-client'] === 'mobile' ? 'mobile' : 'web');

export async function authRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, cfg, tokens } = ctx;
  const secureCookie = cfg.NODE_ENV === 'production' || cfg.WEB_ORIGIN.startsWith('https://');
  const authLimit = { rateLimit: { max: cfg.AUTH_RATE_LIMIT_PER_MIN, timeWindow: '1 minute', keyGenerator: (r: FastifyRequest) => `auth:${r.ip}` } };

  const setRefreshCookie = (reply: FastifyReply, token: string) =>
    reply.setCookie(RT_COOKIE, token, {
      httpOnly: true,
      secure: secureCookie,
      sameSite: 'strict',
      path: '/api/v1/auth',
      maxAge: cfg.REFRESH_TOKEN_TTL_SEC,
    });

  /** Issues a session and returns the response body appropriate for the client type. */
  async function issue(req: FastifyRequest, reply: FastifyReply, userId: string, client: 'web' | 'mobile') {
    const s = await tokens.createSession(userId, client, req.ip, String(req.headers['user-agent'] ?? ''));
    await db.updateTable('app_user').set({ last_login_at: new Date(), failed_attempts: 0, locked_until: null }).where('id', '=', userId).execute();
    const user = await profile(userId);
    if (client === 'web') {
      setRefreshCookie(reply, s.refreshToken);
      return { accessToken: s.accessToken, expiresIn: cfg.ACCESS_TOKEN_TTL_SEC, user };
    }
    return { accessToken: s.accessToken, refreshToken: s.refreshToken, expiresIn: cfg.ACCESS_TOKEN_TTL_SEC, user };
  }

  async function profile(userId: string) {
    return db
      .selectFrom('app_user as u')
      .innerJoin('company as c', 'c.id', 'u.company_id')
      .leftJoin('site as s', 's.id', 'u.site_id')
      .select(['u.id', 'u.email', 'u.name', 'u.role', 'u.auth_type as authType', 'c.name as company', 'u.site_id as siteId', 's.name as siteName'])
      .where('u.id', '=', userId)
      .executeTakeFirstOrThrow();
  }

  /** Counts a failed password or code; locks the account at the limit. */
  async function recordFailure(req: FastifyRequest, user: { id: string; email: string; role: string; failed_attempts: number }, reason: string) {
    const attempts = user.failed_attempts + 1;
    const lock = attempts >= cfg.MAX_FAILED_LOGINS;
    await db
      .updateTable('app_user')
      .set({ failed_attempts: lock ? 0 : attempts, locked_until: lock ? new Date(Date.now() + cfg.LOCKOUT_MINUTES * 60_000) : null })
      .where('id', '=', user.id)
      .execute();
    await audit(db, req, { action: lock ? 'auth.locked' : 'auth.failed', entity: 'user', entityId: user.id, after: { reason, attempts }, actor: user });
  }

  const lockedError = (until: Date) =>
    new HttpError(423, 'locked', `Account locked after too many attempts. Try again after ${until.toISOString().slice(11, 16)} UTC or ask an administrator.`);

  // ------------------------------------------------------------ password step
  app.post('/auth/login', { config: authLimit }, async (req) => {
    const body = parse(z.object({ email: z.string().email().max(254), password: z.string().min(1).max(128) }).strict(), req.body);
    const email = body.email.toLowerCase();
    const user = await db.selectFrom('app_user').selectAll().where('email', '=', email).executeTakeFirst();
    const ok = await verifyPassword(user?.auth_type === 'LOCAL' ? user.password_hash : null, body.password);
    if (!user || user.auth_type !== 'LOCAL' || user.disabled) {
      await audit(db, req, { action: 'auth.failed', after: { reason: 'unknown_or_disabled' }, actor: { email } });
      throw unauthorized('Wrong e-mail or password');
    }
    if (user.locked_until && user.locked_until.getTime() > Date.now()) throw lockedError(user.locked_until);
    if (!ok) {
      await recordFailure(req, user, 'password');
      throw unauthorized('Wrong e-mail or password');
    }
    const client = clientOf(req);
    if (!user.mfa_enabled) return { next: 'enroll', mfaToken: await tokens.signMfa(user.id, 'enroll', client) };
    return { next: 'mfa', mfaToken: await tokens.signMfa(user.id, 'mfa', client) };
  });

  // ------------------------------------------------------------ MFA enrolment (first sign-in)
  app.post('/auth/mfa/enroll', { config: authLimit }, async (req) => {
    const body = parse(z.object({ mfaToken: z.string().max(2000) }).strict(), req.body);
    const t = await tokens.verify(body.mfaToken, 'enroll');
    const user = await db.selectFrom('app_user').select(['id', 'email', 'mfa_enabled']).where('id', '=', t.sub).executeTakeFirstOrThrow();
    if (user.mfa_enabled) throw badRequest('MFA is already set up');
    const secret = newTotpSecret();
    await db.updateTable('app_user').set({ totp_secret_enc: encryptField(secret, cfg.FIELD_ENCRYPTION_KEY), updated_at: new Date() }).where('id', '=', user.id).execute();
    return { secret, otpauthUri: otpauthUri(secret, user.email) };
  });

  // ------------------------------------------------------------ MFA code step → session
  app.post('/auth/mfa/verify', { config: authLimit }, async (req, reply) => {
    const body = parse(z.object({ mfaToken: z.string().max(2000), code: z.string().regex(/^\d{6}$/) }).strict(), req.body);
    let purpose: 'mfa' | 'enroll' = 'mfa';
    let t;
    try {
      t = await tokens.verify(body.mfaToken, 'mfa');
    } catch {
      t = await tokens.verify(body.mfaToken, 'enroll');
      purpose = 'enroll';
    }
    const user = await db.selectFrom('app_user').selectAll().where('id', '=', t.sub).executeTakeFirst();
    if (!user || user.disabled || !user.totp_secret_enc) throw unauthorized('Start sign-in again');
    if (user.locked_until && user.locked_until.getTime() > Date.now()) throw lockedError(user.locked_until);
    const step = verifyTotp(decryptField(user.totp_secret_enc, cfg.FIELD_ENCRYPTION_KEY), body.code);
    if (step === null || (user.totp_last_step !== null && step <= Number(user.totp_last_step))) {
      await recordFailure(req, user, 'mfa_code');
      throw unauthorized('Wrong or already used code');
    }
    await db.updateTable('app_user').set({ totp_last_step: step, mfa_enabled: true }).where('id', '=', user.id).execute();
    req.user = { id: user.id, email: user.email, name: user.name, role: user.role, companyId: user.company_id, siteId: user.site_id, sessionId: '' };
    await audit(db, req, { action: purpose === 'enroll' ? 'auth.mfa_enrolled' : 'auth.login', entity: 'user', entityId: user.id, siteId: user.site_id });
    return issue(req, reply, user.id, t.client === 'mobile' ? 'mobile' : 'web');
  });

  // ------------------------------------------------------------ refresh / logout
  app.post('/auth/refresh', { config: authLimit }, async (req, reply) => {
    const client = clientOf(req);
    let token: string | undefined;
    if (client === 'web') {
      // Custom header forces a CORS pre-flight, so another site cannot trigger this with the cookie.
      if (req.headers['x-csrf'] !== '1') throw unauthorized('Missing CSRF header');
      token = req.cookies[RT_COOKIE];
    } else {
      token = parse(z.object({ refreshToken: z.string().max(200) }).strict(), req.body).refreshToken;
    }
    if (!token) throw unauthorized('No session');
    const r = await tokens.rotate(token, req.ip, String(req.headers['user-agent'] ?? ''));
    if (r.reuse) {
      await audit(db, req, { action: 'auth.refresh_reuse_detected', entity: 'user', entityId: r.userId, actor: { id: r.userId } });
      reply.clearCookie(RT_COOKIE, { path: '/api/v1/auth' });
      throw unauthorized('Session ended for safety. Please sign in again.');
    }
    const user = await profile(r.userId);
    if (client === 'web') {
      setRefreshCookie(reply, r.refreshToken);
      return { accessToken: r.accessToken, expiresIn: cfg.ACCESS_TOKEN_TTL_SEC, user };
    }
    return { accessToken: r.accessToken, refreshToken: r.refreshToken, expiresIn: cfg.ACCESS_TOKEN_TTL_SEC, user };
  });

  app.post('/auth/logout', { preHandler: ctx.auth }, async (req, reply) => {
    const s = await db.selectFrom('session').select('family_id').where('id', '=', req.user!.sessionId).executeTakeFirst();
    if (s) await tokens.revokeFamily(s.family_id);
    reply.clearCookie(RT_COOKIE, { path: '/api/v1/auth' });
    await audit(db, req, { action: 'auth.logout', entity: 'user', entityId: req.user!.id });
    return { ok: true };
  });

  app.get('/auth/me', { preHandler: ctx.auth }, async (req) => profile(req.user!.id));

  app.post('/auth/password', { preHandler: ctx.auth, config: authLimit }, async (req) => {
    const body = parse(z.object({ currentPassword: z.string().max(128), newPassword: z.string().max(128) }).strict(), req.body);
    const user = await db.selectFrom('app_user').selectAll().where('id', '=', req.user!.id).executeTakeFirstOrThrow();
    if (user.auth_type !== 'LOCAL') throw badRequest('Company accounts change their password with IT');
    if (!(await verifyPassword(user.password_hash, body.currentPassword))) {
      await recordFailure(req, user, 'password_change');
      throw unauthorized('Current password is wrong');
    }
    const problem = passwordProblem(body.newPassword);
    if (problem) throw badRequest(problem);
    await db.updateTable('app_user').set({ password_hash: await hashPassword(body.newPassword), updated_at: new Date() }).where('id', '=', user.id).execute();
    await tokens.revokeAllForUser(user.id);
    await audit(db, req, { action: 'auth.password_changed', entity: 'user', entityId: user.id });
    return { ok: true, message: 'Password changed. Sign in again on every device.' };
  });

  // ------------------------------------------------------------ company SSO
  app.get('/auth/sso/start', { config: authLimit }, async (req, reply) => {
    const q = parse(z.object({ client: z.enum(['web', 'mobile']).default('web') }).strict(), req.query);
    const s = await ctx.oidc.start();
    const sealed = encryptField(JSON.stringify({ state: s.state, nonce: s.nonce, verifier: s.verifier, client: q.client, exp: Date.now() + 10 * 60_000 }), cfg.FIELD_ENCRYPTION_KEY);
    reply.setCookie(SSO_COOKIE, sealed, { httpOnly: true, secure: secureCookie, sameSite: 'lax', path: '/api/v1/auth/sso', maxAge: 600 });
    return reply.redirect(s.url);
  });

  app.get('/auth/sso/callback', { config: authLimit }, async (req, reply) => {
    const raw = req.cookies[SSO_COOKIE];
    reply.clearCookie(SSO_COOKIE, { path: '/api/v1/auth/sso' });
    if (!raw) throw badRequest('Sign-in expired, start again');
    let saved: { state: string; nonce: string; verifier: string; client: 'web' | 'mobile'; exp: number };
    try {
      saved = JSON.parse(decryptField(raw, cfg.FIELD_ENCRYPTION_KEY));
    } catch {
      throw badRequest('Sign-in expired, start again');
    }
    if (saved.exp < Date.now()) throw badRequest('Sign-in expired, start again');
    const { email, name } = await ctx.oidc.finish(req.query as Record<string, string>, saved);

    let user = await db.selectFrom('app_user').selectAll().where('email', '=', email).executeTakeFirst();
    if (!user) {
      // First company sign-in: provision as read-only staff. An admin raises the role if needed.
      const company = await db.selectFrom('company').select('id').where('name', '=', cfg.SSO_DEFAULT_COMPANY).executeTakeFirstOrThrow();
      user = await db
        .insertInto('app_user')
        .values({ email, name, role: 'STAFF', company_id: company.id, auth_type: 'SSO', updated_at: new Date() })
        .returningAll()
        .executeTakeFirstOrThrow();
      await audit(db, req, { action: 'user.provisioned_sso', entity: 'user', entityId: user.id, after: { email, role: 'STAFF' }, actor: { id: user.id, email } });
    }
    if (user.disabled || user.auth_type !== 'SSO') throw new HttpError(403, 'forbidden', 'This account cannot use company sign-in');
    req.user = { id: user.id, email: user.email, name: user.name, role: user.role, companyId: user.company_id, siteId: user.site_id, sessionId: '' };
    await audit(db, req, { action: 'auth.login_sso', entity: 'user', entityId: user.id });

    if (saved.client === 'mobile') {
      const code = randomToken(24);
      await db.insertInto('sso_handoff').values({ code_hash: sha256(code), user_id: user.id, expires_at: new Date(Date.now() + 60_000) }).execute();
      return reply.redirect(`${cfg.MOBILE_REDIRECT_URI}?code=${encodeURIComponent(code)}`);
    }
    const s = await tokens.createSession(user.id, 'web', req.ip, String(req.headers['user-agent'] ?? ''));
    await db.updateTable('app_user').set({ last_login_at: new Date() }).where('id', '=', user.id).execute();
    setRefreshCookie(reply, s.refreshToken);
    return reply.redirect(`${cfg.WEB_ORIGIN}/auth/callback`);
  });

  app.post('/auth/sso/exchange', { config: authLimit }, async (req, reply) => {
    const body = parse(z.object({ code: z.string().min(20).max(100) }).strict(), req.body);
    const row = await db
      .updateTable('sso_handoff')
      .set({ used_at: new Date() })
      .where('code_hash', '=', sha256(body.code))
      .where('used_at', 'is', null)
      .where('expires_at', '>', new Date())
      .returning('user_id')
      .executeTakeFirst();
    if (!row) throw unauthorized('Sign-in link expired, start again');
    return issue(req, reply, row.user_id, 'mobile');
  });

  app.get('/auth/sso/enabled', async () => ({ enabled: ctx.oidc.enabled }));
}
