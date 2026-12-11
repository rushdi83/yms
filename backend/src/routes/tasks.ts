import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import type { TaskStatus } from '../db/types.js';
import { audit } from '../lib/audit.js';
import { allowedSite, assertSite, requireRoles } from '../lib/auth.js';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors.js';
import { bayByCode, loadVehicle, moveVehicle, nextTaskRef, VIN } from './yard.js';

const uuid = z.string().uuid();

const NEXT: Record<TaskStatus, TaskStatus[]> = {
  OPEN: ['IN_PROGRESS', 'DONE', 'CANCELLED'],
  IN_PROGRESS: ['DONE', 'CANCELLED', 'OPEN'],
  DONE: [],
  CANCELLED: [],
};

export async function taskRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/tasks', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR')] }, async (req) => {
    const q = parse(
      z
        .object({
          siteId: uuid.optional(),
          status: z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED', 'ACTIVE']).optional(),
          type: z.enum(['PDI', 'MAINTENANCE', 'MOVE']).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(100),
        })
        .strict(),
      req.query,
    );
    const only = allowedSite(req.user!);
    let sq = db
      .selectFrom('task as t')
      .innerJoin('vehicle as v', 'v.id', 't.vehicle_id')
      .innerJoin('site as s', 's.id', 't.site_id')
      .leftJoin('bay as cur', 'cur.id', 'v.bay_id')
      .leftJoin('bay as dest', 'dest.id', 't.to_bay_id')
      .leftJoin('company as c', 'c.id', 't.assignee_company_id')
      .select([
        't.id',
        't.ref',
        't.type',
        't.title',
        't.status',
        't.due_at as dueAt',
        't.created_at as createdAt',
        'v.id as vehicleId',
        'v.vin',
        'v.brand',
        'v.model',
        'cur.code as fromBay',
        'dest.code as toBay',
        's.code as site',
        'c.name as assignee',
      ])
      .orderBy('t.due_at', 'asc')
      .orderBy('t.created_at', 'asc')
      .limit(q.limit);
    if (only !== null) sq = sq.where('t.site_id', '=', only);
    if (q.siteId) sq = sq.where('t.site_id', '=', q.siteId);
    if (q.status === 'ACTIVE') sq = sq.where('t.status', 'in', ['OPEN', 'IN_PROGRESS']);
    else if (q.status) sq = sq.where('t.status', '=', q.status);
    if (q.type) sq = sq.where('t.type', '=', q.type);
    return sq.execute();
  });

  app.post('/tasks', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER')] }, async (req) => {
    const b = parse(
      z
        .object({
          vin: VIN,
          type: z.enum(['PDI', 'MAINTENANCE', 'MOVE']),
          title: z.string().trim().min(3).max(120),
          toBay: z.string().trim().max(12).optional(),
          assigneeCompanyId: uuid.optional(),
          dueAt: z.string().datetime({ offset: true }).optional(),
        })
        .strict(),
      req.body,
    );
    return db.transaction().execute(async (trx) => {
      const found = await trx.selectFrom('vehicle').select('id').where('vin', '=', b.vin).executeTakeFirst();
      if (!found) throw notFound('Vehicle');
      const v = await loadVehicle(trx, req.user!, found.id, true);
      if (!v.site_id || ['DELIVERED', 'EXPECTED'].includes(v.status)) throw conflict('The vehicle is not in a yard');
      let toBayId: string | null = null;
      if (b.type === 'MOVE') {
        if (!b.toBay) throw badRequest('A move task needs a target bay');
        toBayId = (await bayByCode(trx, v.site_id, b.toBay)).id;
      }
      const site = await trx.selectFrom('site').select('operator_company_id').where('id', '=', v.site_id).executeTakeFirstOrThrow();
      const ref = await nextTaskRef(trx, b.type);
      const t = await trx
        .insertInto('task')
        .values({
          ref,
          site_id: v.site_id,
          vehicle_id: v.id,
          type: b.type,
          title: b.title,
          to_bay_id: toBayId,
          assignee_company_id: b.assigneeCompanyId ?? site.operator_company_id,
          status: 'OPEN',
          due_at: b.dueAt ?? null,
          created_by: req.user!.id,
          updated_at: new Date(),
        })
        .returning(['id', 'ref', 'status'])
        .executeTakeFirstOrThrow();
      if (b.type === 'PDI' && ['IN_YARD', 'READY'].includes(v.status)) {
        await trx.updateTable('vehicle').set({ status: 'PDI', updated_at: new Date() }).where('id', '=', v.id).execute();
      }
      await audit(trx, req, { action: 'task.created', entity: 'task', entityId: t.id, siteId: v.site_id, after: { ref, type: b.type, vin: v.vin, toBay: b.toBay } });
      return t;
    });
  });

  /**
   * Status change. Completing a MOVE task moves the car; completing a PDI task marks the car ready
   * (unless it was put on hold meanwhile). Only managers cancel.
   */
  app.patch('/tasks/:id', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR')] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ status: z.enum(['OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED']), note: z.string().trim().max(300).optional() }).strict(), req.body);
    return db.transaction().execute(async (trx) => {
      const t = await trx.selectFrom('task').selectAll().where('id', '=', id).forUpdate().executeTakeFirst();
      if (!t) throw notFound('Task');
      assertSite(req.user!, t.site_id);
      if (b.status === 'CANCELLED' && req.user!.role === 'OPERATOR') throw forbidden('Only AHM/AFM managers can cancel tasks');
      if (!NEXT[t.status].includes(b.status)) throw conflict(`Cannot change ${t.status} to ${b.status}`);
      let moved: string | null = null;
      if (b.status === 'DONE' && t.type === 'MOVE' && t.to_bay_id) {
        const bay = await trx.selectFrom('bay').select('code').where('id', '=', t.to_bay_id).executeTakeFirstOrThrow();
        await moveVehicle(trx, req.user!, t.vehicle_id, bay.code);
        moved = bay.code;
      }
      if (b.status === 'DONE' && t.type === 'PDI') {
        await trx.updateTable('vehicle').set({ status: 'READY', updated_at: new Date() }).where('id', '=', t.vehicle_id).where('status', '=', 'PDI').execute();
      }
      const done = b.status === 'DONE';
      await trx
        .updateTable('task')
        .set({ status: b.status, completed_by: done ? req.user!.id : null, completed_at: done ? new Date() : null, updated_at: new Date() })
        .where('id', '=', id)
        .execute();
      await audit(trx, req, { action: 'task.status_changed', entity: 'task', entityId: id, siteId: t.site_id, before: { status: t.status }, after: { status: b.status, note: b.note, movedTo: moved } });
      return { ok: true, ref: t.ref, status: b.status, movedTo: moved };
    });
  });
}
