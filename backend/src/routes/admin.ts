import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { audit } from '../lib/audit.js';
import { allowedSite, requireRoles } from '../lib/auth.js';
import { hashPassword, passwordProblem } from '../lib/crypto.js';
import { badRequest, notFound, parse } from '../lib/errors.js';

const uuid = z.string().uuid();
const ROLE = z.enum(['ADMIN', 'MANAGER', 'STAFF', 'OPERATOR', 'TRANSPORTER']);

const userColumns = [
  'u.id',
  'u.email',
  'u.name',
  'u.phone',
  'u.role',
  'u.auth_type as authType',
  'u.mfa_enabled as mfaEnabled',
  'u.disabled',
  'u.locked_until as lockedUntil',
  'u.last_login_at as lastLoginAt',
  'c.name as company',
  'u.company_id as companyId',
  'u.site_id as siteId',
] as const;

export async function adminRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db, tokens } = ctx;
  const admin = [ctx.auth, requireRoles('ADMIN')];

  // ------------------------------------------------------------ companies
  app.get('/companies', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR')] }, async () =>
    db.selectFrom('company').select(['id', 'name', 'kind']).orderBy('name').execute(),
  );

  app.post('/companies', { preHandler: admin }, async (req) => {
    const b = parse(z.object({ name: z.string().trim().min(2).max(80), kind: z.enum(['DISTRIBUTOR', 'THREE_PL', 'TRANSPORTER']) }).strict(), req.body);
    const c = await db.insertInto('company').values(b).returning(['id', 'name', 'kind']).executeTakeFirstOrThrow();
    await audit(db, req, { action: 'company.created', entity: 'company', entityId: c.id, after: b });
    return c;
  });

  // ------------------------------------------------------------ users
  app.get('/users', { preHandler: admin }, async () =>
    db.selectFrom('app_user as u').innerJoin('company as c', 'c.id', 'u.company_id').select([...userColumns]).orderBy('u.name').execute(),
  );

  /** Creates a 3PL / transporter / local account. The person sets up MFA at first sign-in. */
  app.post('/users', { preHandler: admin }, async (req) => {
    const b = parse(
      z
        .object({
          email: z.string().email().max(254).transform((e) => e.toLowerCase()),
          name: z.string().trim().min(2).max(80),
          phone: z.string().trim().max(20).optional(),
          role: ROLE,
          companyId: uuid,
          siteId: uuid.optional(),
          authType: z.enum(['SSO', 'LOCAL']),
          initialPassword: z.string().max(128).optional(),
        })
        .strict(),
      req.body,
    );
    if (b.role === 'OPERATOR' && !b.siteId) throw badRequest('3PL operators must be assigned to a site');
    if (b.authType === 'LOCAL') {
      if (!b.initialPassword) throw badRequest('Set an initial password for a local account');
      const p = passwordProblem(b.initialPassword);
      if (p) throw badRequest(p);
    }
    const u = await db
      .insertInto('app_user')
      .values({
        email: b.email,
        name: b.name,
        phone: b.phone ?? null,
        role: b.role,
        company_id: b.companyId,
        site_id: b.siteId ?? null,
        auth_type: b.authType,
        password_hash: b.authType === 'LOCAL' ? await hashPassword(b.initialPassword!) : null,
        updated_at: new Date(),
      })
      .returning(['id', 'email', 'role'])
      .executeTakeFirstOrThrow();
    const { initialPassword: _omit, ...safe } = b;
    await audit(db, req, { action: 'user.created', entity: 'user', entityId: u.id, siteId: b.siteId, after: safe });
    return u;
  });

  app.patch('/users/:id', { preHandler: admin }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(
      z.object({ name: z.string().trim().min(2).max(80).optional(), phone: z.string().trim().max(20).nullable().optional(), role: ROLE.optional(), siteId: uuid.nullable().optional(), disabled: z.boolean().optional() }).strict(),
      req.body,
    );
    if (id === req.user!.id && (b.disabled || (b.role && b.role !== 'ADMIN'))) throw badRequest('You cannot disable or demote your own account');
    const before = await db.selectFrom('app_user').select(['name', 'phone', 'role', 'site_id', 'disabled']).where('id', '=', id).executeTakeFirst();
    if (!before) throw notFound('User');
    const role = b.role ?? before.role;
    const siteId = b.siteId === undefined ? before.site_id : b.siteId;
    if (role === 'OPERATOR' && !siteId) throw badRequest('3PL operators must be assigned to a site');
    await db
      .updateTable('app_user')
      .set({
        ...(b.name !== undefined && { name: b.name }),
        ...(b.phone !== undefined && { phone: b.phone }),
        ...(b.role !== undefined && { role: b.role }),
        ...(b.siteId !== undefined && { site_id: b.siteId }),
        ...(b.disabled !== undefined && { disabled: b.disabled }),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    // Any change to access ends the person's sessions so the new rights apply at once.
    if (b.role !== undefined || b.siteId !== undefined || b.disabled) await tokens.revokeAllForUser(id);
    await audit(db, req, { action: 'user.updated', entity: 'user', entityId: id, before, after: b });
    return { ok: true };
  });

  app.post('/users/:id/reset-mfa', { preHandler: admin }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const r = await db.updateTable('app_user').set({ mfa_enabled: false, totp_secret_enc: null, totp_last_step: null, updated_at: new Date() }).where('id', '=', id).executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('User');
    await tokens.revokeAllForUser(id);
    await audit(db, req, { action: 'user.mfa_reset', entity: 'user', entityId: id });
    return { ok: true, message: 'The person will set up a new authenticator at next sign-in.' };
  });

  app.post('/users/:id/unlock', { preHandler: admin }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    await db.updateTable('app_user').set({ locked_until: null, failed_attempts: 0 }).where('id', '=', id).execute();
    await audit(db, req, { action: 'user.unlocked', entity: 'user', entityId: id });
    return { ok: true };
  });

  app.post('/users/:id/reset-password', { preHandler: admin }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const { newPassword } = parse(z.object({ newPassword: z.string().max(128) }).strict(), req.body);
    const p = passwordProblem(newPassword);
    if (p) throw badRequest(p);
    const r = await db.updateTable('app_user').set({ password_hash: await hashPassword(newPassword), updated_at: new Date() }).where('id', '=', id).where('auth_type', '=', 'LOCAL').executeTakeFirst();
    if (!Number(r.numUpdatedRows)) throw notFound('Local user');
    await tokens.revokeAllForUser(id);
    await audit(db, req, { action: 'user.password_reset', entity: 'user', entityId: id });
    return { ok: true };
  });

  // ------------------------------------------------------------ audit log
  app.get('/audit', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR')] }, async (req) => {
    const q = parse(
      z
        .object({
          siteId: uuid.optional(),
          action: z.string().max(60).optional(),
          email: z.string().max(254).optional(),
          from: z.string().datetime({ offset: true }).optional(),
          to: z.string().datetime({ offset: true }).optional(),
          before: z.coerce.number().int().positive().optional(),
          limit: z.coerce.number().int().min(1).max(500).default(100),
        })
        .strict(),
      req.query,
    );
    let sq = db
      .selectFrom('audit_log')
      .select(['id', 'at', 'user_email as user', 'role', 'site_id as siteId', 'action', 'entity', 'entity_id as entityId', 'before', 'after', 'ip', 'device', 'request_id as requestId'])
      .orderBy('id', 'desc')
      .limit(q.limit);
    const only = allowedSite(req.user!);
    if (only !== null) sq = sq.where('site_id', '=', only);
    if (q.siteId) sq = sq.where('site_id', '=', q.siteId);
    if (q.action) sq = sq.where('action', 'like', `${q.action.replace(/[%_]/g, '')}%`);
    if (q.email) sq = sq.where('user_email', '=', q.email.toLowerCase());
    if (q.from) sq = sq.where('at', '>=', new Date(q.from));
    if (q.to) sq = sq.where('at', '<', new Date(q.to));
    if (q.before) sq = sq.where('id', '<', String(q.before));
    return sq.execute();
  });
}
