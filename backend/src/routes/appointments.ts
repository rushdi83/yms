import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import type { ApptStatus } from '../db/types.js';
import { audit } from '../lib/audit.js';
import { allowedSite, assertSite, requireRoles } from '../lib/auth.js';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors.js';

const uuid = z.string().uuid();
const NEXT: Record<ApptStatus, ApptStatus[]> = { BOOKED: ['ARRIVED', 'CANCELLED'], ARRIVED: ['COMPLETED'], COMPLETED: [], CANCELLED: [] };

export async function appointmentRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const all = requireRoles('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR', 'TRANSPORTER');

  app.get('/appointments', { preHandler: [ctx.auth, all] }, async (req) => {
    const q = parse(z.object({ siteId: uuid.optional(), from: z.string().datetime({ offset: true }).optional(), to: z.string().datetime({ offset: true }).optional() }).strict(), req.query);
    const u = req.user!;
    const from = q.from ? new Date(q.from) : new Date(new Date().setHours(0, 0, 0, 0));
    const to = q.to ? new Date(q.to) : new Date(from.getTime() + 7 * 86_400_000);
    if (to.getTime() - from.getTime() > 62 * 86_400_000) throw badRequest('Ask for at most 62 days at a time');
    let sq = db
      .selectFrom('appointment as a')
      .innerJoin('site as s', 's.id', 'a.site_id')
      .innerJoin('company as c', 'c.id', 'a.transporter_company_id')
      .select(['a.id', 'a.dock', 'a.starts_at as startsAt', 'a.ends_at as endsAt', 'a.direction', 'a.units', 'a.truck_plate as truckPlate', 'a.status', 's.id as siteId', 's.code as site', 'c.id as transporterId', 'c.name as transporter'])
      .where('a.starts_at', '>=', from)
      .where('a.starts_at', '<', to)
      .orderBy('a.starts_at');
    if (u.role === 'TRANSPORTER') sq = sq.where('a.transporter_company_id', '=', u.companyId);
    else {
      const only = allowedSite(u);
      if (only !== null) sq = sq.where('a.site_id', '=', only);
    }
    if (q.siteId) sq = sq.where('a.site_id', '=', q.siteId);
    return sq.execute();
  });

  app.post('/appointments', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR', 'TRANSPORTER')] }, async (req) => {
    const b = parse(
      z
        .object({
          siteId: uuid,
          dock: z.number().int().min(1).max(20),
          startsAt: z.string().datetime({ offset: true }),
          endsAt: z.string().datetime({ offset: true }),
          direction: z.enum(['IN', 'OUT']),
          units: z.number().int().min(1).max(20),
          truckPlate: z.string().trim().max(20).optional(),
          transporterCompanyId: uuid.optional(),
        })
        .strict(),
      req.body,
    );
    const u = req.user!;
    if (u.role !== 'TRANSPORTER') assertSite(u, b.siteId);
    else if (b.transporterCompanyId && b.transporterCompanyId !== u.companyId) throw forbidden('You can only book for your own company');
    const transporterId = u.role === 'TRANSPORTER' ? u.companyId : b.transporterCompanyId;
    if (!transporterId) throw badRequest('Choose the transport company');
    const start = new Date(b.startsAt);
    const end = new Date(b.endsAt);
    if (end <= start || end.getTime() - start.getTime() > 4 * 3_600_000) throw badRequest('A slot lasts between a few minutes and 4 hours');
    if (start.getTime() < Date.now() - 5 * 60_000) throw badRequest('The slot is in the past');
    const site = await db.selectFrom('site').select(['dock_count']).where('id', '=', b.siteId).executeTakeFirst();
    if (!site) throw notFound('Site');
    if (b.dock > site.dock_count) throw badRequest(`This site has ${site.dock_count} docks`);
    const company = await db.selectFrom('company').select('kind').where('id', '=', transporterId).executeTakeFirst();
    if (company?.kind !== 'TRANSPORTER') throw badRequest('Not a transport company');
    try {
      const a = await db
        .insertInto('appointment')
        .values({ site_id: b.siteId, dock: b.dock, starts_at: start, ends_at: end, direction: b.direction, units: b.units, truck_plate: b.truckPlate ?? null, transporter_company_id: transporterId, status: 'BOOKED', created_by: u.id })
        .returning(['id', 'status'])
        .executeTakeFirstOrThrow();
      await audit(db, req, { action: 'appointment.booked', entity: 'appointment', entityId: a.id, siteId: b.siteId, after: { ...b, transporterCompanyId: transporterId } });
      return a;
    } catch (e) {
      if ((e as { code?: string }).code === '23P01') throw conflict('That dock is already booked for this time');
      throw e;
    }
  });

  app.patch('/appointments/:id', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR', 'TRANSPORTER')] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ status: z.enum(['ARRIVED', 'COMPLETED', 'CANCELLED']) }).strict(), req.body);
    const u = req.user!;
    return db.transaction().execute(async (trx) => {
      const a = await trx.selectFrom('appointment').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!a) throw notFound('Appointment');
      if (u.role === 'TRANSPORTER') {
        if (a.transporter_company_id !== u.companyId) throw notFound('Appointment');
        if (b.status !== 'CANCELLED') throw forbidden('Transporters can only cancel their bookings');
      } else assertSite(u, a.site_id);
      if (!NEXT[a.status].includes(b.status)) throw conflict(`Cannot change ${a.status} to ${b.status}`);
      await trx.updateTable('appointment').set({ status: b.status }).where('id', '=', id).execute();
      await audit(trx, req, { action: 'appointment.status_changed', entity: 'appointment', entityId: id, siteId: a.site_id, before: { status: a.status }, after: { status: b.status } });
      return { ok: true, status: b.status };
    });
  });
}
