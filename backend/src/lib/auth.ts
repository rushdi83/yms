import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Config } from '../config.js';
import type { Database, Role } from '../db/types.js';
import { randomToken, sha256 } from './crypto.js';
import { forbidden, unauthorized } from './errors.js';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
  role: Role;
  companyId: string;
  siteId: string | null;
  sessionId: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

const AUD = 'yms-api';

export class Tokens {
  private key: Uint8Array;
  constructor(
    private db: Kysely<Database>,
    private cfg: Config,
  ) {
    this.key = new TextEncoder().encode(cfg.JWT_SECRET);
  }

  async signAccess(userId: string, sessionId: string): Promise<string> {
    return new SignJWT({ typ: 'access', sid: sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(this.cfg.API_PUBLIC_URL)
      .setAudience(AUD)
      .setIssuedAt()
      .setExpirationTime(`${this.cfg.ACCESS_TOKEN_TTL_SEC}s`)
      .sign(this.key);
  }

  /** Short-lived token proving the password step passed; only usable for MFA verify / enrol. */
  async signMfa(userId: string, purpose: 'mfa' | 'enroll', client: 'web' | 'mobile'): Promise<string> {
    return new SignJWT({ typ: purpose, client })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setIssuer(this.cfg.API_PUBLIC_URL)
      .setAudience(AUD)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(this.key);
  }

  async verify(token: string, typ: 'access' | 'mfa' | 'enroll') {
    try {
      const { payload } = await jwtVerify(token, this.key, { issuer: this.cfg.API_PUBLIC_URL, audience: AUD, algorithms: ['HS256'] });
      if (payload.typ !== typ || typeof payload.sub !== 'string') throw new Error('wrong token type');
      return payload as typeof payload & { sub: string; sid?: string; client?: 'web' | 'mobile' };
    } catch {
      throw unauthorized('Invalid or expired token');
    }
  }

  /** Starts a session (or continues a rotation family) and returns the opaque refresh token. */
  async createSession(userId: string, client: 'web' | 'mobile', ip: string, ua: string, familyId?: string) {
    const secret = randomToken(32);
    const row = await this.db
      .insertInto('session')
      .values({
        user_id: userId,
        family_id: familyId ?? crypto.randomUUID(),
        refresh_hash: sha256(secret),
        expires_at: new Date(Date.now() + this.cfg.REFRESH_TOKEN_TTL_SEC * 1000),
        client,
        ip,
        user_agent: ua.slice(0, 200),
      })
      .returning(['id', 'family_id'])
      .executeTakeFirstOrThrow();
    const accessToken = await this.signAccess(userId, row.id);
    return { sessionId: row.id, familyId: row.family_id, refreshToken: secret, accessToken };
  }

  /**
   * Rotates a refresh token. A token that was already rotated or revoked means it was copied:
   * the whole family is revoked and the caller must sign in again.
   */
  async rotate(refreshToken: string, ip: string, ua: string) {
    const s = await this.db.selectFrom('session').selectAll().where('refresh_hash', '=', sha256(refreshToken)).executeTakeFirst();
    if (!s) throw unauthorized('Session not found');
    if (s.revoked_at || s.rotated_at) {
      await this.revokeFamily(s.family_id);
      return { reuse: true as const, userId: s.user_id };
    }
    if (s.expires_at.getTime() < Date.now()) throw unauthorized('Session expired');
    const user = await this.db.selectFrom('app_user').select(['disabled']).where('id', '=', s.user_id).executeTakeFirst();
    if (!user || user.disabled) throw unauthorized('Account disabled');
    const upd = await this.db
      .updateTable('session')
      .set({ rotated_at: new Date() })
      .where('id', '=', s.id)
      .where('rotated_at', 'is', null)
      .where('revoked_at', 'is', null)
      .executeTakeFirst();
    if (Number(upd.numUpdatedRows) !== 1) {
      // Lost a race with a parallel refresh using the same token: treat as reuse.
      await this.revokeFamily(s.family_id);
      return { reuse: true as const, userId: s.user_id };
    }
    const next = await this.createSession(s.user_id, s.client, ip, ua, s.family_id);
    return { reuse: false as const, userId: s.user_id, client: s.client, ...next };
  }

  async revokeFamily(familyId: string) {
    await this.db.updateTable('session').set({ revoked_at: new Date() }).where('family_id', '=', familyId).where('revoked_at', 'is', null).execute();
  }

  async revokeAllForUser(userId: string) {
    await this.db.updateTable('session').set({ revoked_at: new Date() }).where('user_id', '=', userId).where('revoked_at', 'is', null).execute();
  }
}

/** preHandler: validates the bearer token and that its session and user are still live. */
export function authenticate(db: Kysely<Database>, tokens: Tokens) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) throw unauthorized();
    const payload = await tokens.verify(h.slice(7), 'access');
    const row = await db
      .selectFrom('session as s')
      .innerJoin('app_user as u', 'u.id', 's.user_id')
      .select(['u.id', 'u.email', 'u.name', 'u.role', 'u.company_id', 'u.site_id', 'u.disabled', 's.revoked_at', 's.id as session_id', 's.family_id'])
      .where('s.id', '=', payload.sid ?? '')
      .where('u.id', '=', payload.sub)
      .executeTakeFirst();
    if (!row || row.disabled) throw unauthorized('Session ended');
    // A rotated session's access token stays valid until it expires; a revoked one does not.
    if (row.revoked_at) throw unauthorized('Session ended');
    req.user = {
      id: row.id,
      email: row.email,
      name: row.name,
      role: row.role,
      companyId: row.company_id,
      siteId: row.site_id,
      sessionId: row.session_id,
    };
  };
}

export function requireRoles(...roles: Role[]) {
  return async (req: FastifyRequest) => {
    if (!req.user) throw unauthorized();
    if (!roles.includes(req.user.role)) throw forbidden();
  };
}

// ---------------------------------------------------------------- site scoping

export const NO_SITE = '00000000-0000-0000-0000-000000000000';

/** The one site a user is limited to, or `null` for every site. Transporters get a site that never matches. */
export function allowedSite(user: AuthUser): string | null {
  if (user.role === 'OPERATOR') return user.siteId ?? NO_SITE;
  if (user.role === 'TRANSPORTER') return NO_SITE;
  return null;
}

export function assertSite(user: AuthUser, siteId: string | null | undefined) {
  const allowed = allowedSite(user);
  if (allowed !== null && allowed !== siteId) throw forbidden('This record belongs to another site');
}
