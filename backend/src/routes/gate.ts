import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import { audit } from '../lib/audit.js';
import { allowedSite, assertSite, requireRoles } from '../lib/auth.js';
import { badRequest, conflict, forbidden, parse } from '../lib/errors.js';
import { assertBrand, bayByCode, BRAND, VIN } from './yard.js';

const uuid = z.string().uuid();

export async function gateRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;

  app.get('/gate-events', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR')] }, async (req) => {
    const q = parse(
      z.object({ siteId: uuid.optional(), direction: z.enum(['IN', 'OUT']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) }).strict(),
      req.query,
    );
    const only = allowedSite(req.user!);
    let sq = db
      .selectFrom('gate_event as g')
      .innerJoin('vehicle as v', 'v.id', 'g.vehicle_id')
      .innerJoin('site as s', 's.id', 'g.site_id')
      .innerJoin('app_user as u', 'u.id', 'g.recorded_by')
      .leftJoin('company as t', 't.id', 'g.transporter_company_id')
      .select(['g.id', 'g.at', 'g.direction', 'g.condition', 'g.notes', 'g.truck_plate as truckPlate', 'v.id as vehicleId', 'v.vin', 'v.brand', 'v.model', 's.code as site', 't.name as transporter', 'u.name as recordedBy'])
      .orderBy('g.at', 'desc')
      .limit(q.limit)
      .offset(q.offset);
    if (only !== null) sq = sq.where('g.site_id', '=', only);
    if (q.siteId) sq = sq.where('g.site_id', '=', q.siteId);
    if (q.direction) sq = sq.where('g.direction', '=', q.direction);
    return sq.execute();
  });

  /**
   * Gate-in: the vehicle arrives (registered beforehand, or created here with its details), is parked
   * and goes on hold automatically when damage is found.
   * Gate-out: only vehicles marked READY leave, unless a manager overrides with a reason.
   */
  app.post('/gate-events', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'OPERATOR')] }, async (req) => {
    const b = parse(
      z
        .object({
          siteId: uuid,
          vin: VIN,
          direction: z.enum(['IN', 'OUT']),
          condition: z.enum(['OK', 'DAMAGE']),
          toBay: z.string().trim().max(12).optional(),
          transporterCompanyId: uuid.optional(),
          truckPlate: z.string().trim().max(20).optional(),
          driverName: z.string().trim().max(80).optional(),
          notes: z.string().trim().max(500).optional(),
          overrideReason: z.string().trim().max(300).optional(),
          vehicle: z
            .object({ entity: z.enum(['AHM', 'AFM']), brand: BRAND, model: z.string().trim().min(1).max(40), colour: z.string().trim().max(30).optional() })
            .strict()
            .optional(),
        })
        .strict(),
      req.body,
    );
    assertSite(req.user!, b.siteId);
    if (b.condition === 'DAMAGE' && !b.notes) throw badRequest('Describe the damage in the notes');

    return db.transaction().execute(async (trx) => {
      let v = await trx.selectFrom('vehicle').selectAll().where('vin', '=', b.vin).forUpdate().executeTakeFirst();

      if (b.direction === 'IN') {
        if (v && !['EXPECTED', 'DELIVERED'].includes(v.status)) throw conflict(`${b.vin} is already in a yard`);
        if (!v) {
          if (!b.vehicle) throw badRequest('Unknown VIN: send the vehicle details (entity, brand, model)');
          await assertBrand(trx, b.vehicle.brand);
          v = await trx
            .insertInto('vehicle')
            .values({ vin: b.vin, ...b.vehicle, colour: b.vehicle.colour ?? null, status: 'EXPECTED', site_id: b.siteId, updated_at: new Date() })
            .returningAll()
            .executeTakeFirstOrThrow();
        }
        let bayId: string | null = null;
        let bayCode: string | null = null;
        if (b.toBay) {
          const bay = await bayByCode(trx, b.siteId, b.toBay);
          const taken = await trx.selectFrom('vehicle').select('vin').where('bay_id', '=', bay.id).forUpdate().executeTakeFirst();
          if (taken) throw conflict(`Bay ${bay.code} is taken by ${taken.vin}`);
          bayId = bay.id;
          bayCode = bay.code;
        }
        const status = b.condition === 'DAMAGE' ? 'ON_HOLD' : 'IN_YARD';
        await trx.updateTable('vehicle').set({ site_id: b.siteId, bay_id: bayId, status, arrived_at: new Date(), updated_at: new Date() }).where('id', '=', v.id).execute();
        if (bayId) await trx.insertInto('movement').values({ vehicle_id: v.id, site_id: b.siteId, from_bay_id: null, to_bay_id: bayId, by_user_id: req.user!.id }).execute();
        const ev = await insertEvent(v.id);
        await audit(trx, req, { action: 'gate.in', entity: 'vehicle', entityId: v.id, siteId: b.siteId, before: { status: v.status }, after: { status, bay: bayCode, condition: b.condition, gateEventId: ev.id } });
        return { gateEventId: ev.id, vehicleId: v.id, vin: v.vin, status, bay: bayCode };
      }

      // OUT
      if (!v || v.site_id !== b.siteId || v.status === 'DELIVERED' || v.status === 'EXPECTED') throw conflict(`${b.vin} is not in this yard`);
      if (v.status !== 'READY') {
        const canOverride = req.user!.role === 'MANAGER' || req.user!.role === 'ADMIN';
        if (!canOverride) throw forbidden(`${b.vin} is ${v.status}; only vehicles marked ready can leave`);
        if (!b.overrideReason) throw badRequest(`${b.vin} is ${v.status}; give an override reason to release it`);
      }
      await trx.updateTable('vehicle').set({ status: 'DELIVERED', bay_id: null, site_id: null, updated_at: new Date() }).where('id', '=', v.id).execute();
      if (v.bay_id) await trx.insertInto('movement').values({ vehicle_id: v.id, site_id: b.siteId, from_bay_id: v.bay_id, to_bay_id: null, by_user_id: req.user!.id }).execute();
      await trx.updateTable('task').set({ status: 'CANCELLED', updated_at: new Date() }).where('vehicle_id', '=', v.id).where('status', 'in', ['OPEN', 'IN_PROGRESS']).execute();
      const ev = await insertEvent(v.id);
      await audit(trx, req, { action: 'gate.out', entity: 'vehicle', entityId: v.id, siteId: b.siteId, before: { status: v.status }, after: { status: 'DELIVERED', condition: b.condition, override: b.overrideReason, gateEventId: ev.id } });
      return { gateEventId: ev.id, vehicleId: v.id, vin: v.vin, status: 'DELIVERED' };

      function insertEvent(vehicleId: string) {
        return trx
          .insertInto('gate_event')
          .values({
            site_id: b.siteId,
            vehicle_id: vehicleId,
            direction: b.direction,
            transporter_company_id: b.transporterCompanyId ?? null,
            truck_plate: b.truckPlate ?? null,
            driver_name: b.driverName ?? null,
            condition: b.condition,
            notes: b.notes ?? null,
            recorded_by: req.user!.id,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
      }
    });
  });
}
