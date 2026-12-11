import type { FastifyInstance } from 'fastify';
import { sql, type Kysely, type Transaction } from 'kysely';
import { z } from 'zod';
import type { Ctx } from '../app.js';
import type { Database, VehicleStatus } from '../db/types.js';
import { audit } from '../lib/audit.js';
import { allowedSite, assertSite, requireRoles, type AuthUser } from '../lib/auth.js';
import { badRequest, conflict, forbidden, notFound, parse } from '../lib/errors.js';
import { MAX_PHOTO_SIZE, PHOTO_TYPES } from '../lib/storage.js';

export const VIN = z
  .string()
  .transform((v) => v.trim().toUpperCase())
  .pipe(z.string().regex(/^[A-HJ-NPR-Z0-9]{17}$/, 'VIN must be 17 characters (no I, O or Q)'));
const uuid = z.string().uuid();
export const BRAND = z.string().trim().min(1).max(40);

/** Brands are kept in the brand table; only active ones can be given to new vehicles. */
export async function assertBrand(db: Q, name: string) {
  const b = await db.selectFrom('brand').select(['name', 'active']).where('name', '=', name).executeTakeFirst();
  if (!b || !b.active) throw badRequest(`Unknown or retired brand: ${name}`);
}

type Q = Kysely<Database> | Transaction<Database>;

/** Loads a vehicle the user is allowed to see, optionally locking it for update. */
export async function loadVehicle(db: Q, user: AuthUser, id: string, lock = false) {
  let q = db.selectFrom('vehicle').selectAll().where('id', '=', id);
  if (lock) q = q.forUpdate();
  const v = await q.executeTakeFirst();
  if (!v) throw notFound('Vehicle');
  if (v.site_id) assertSite(user, v.site_id);
  else if (allowedSite(user) !== null) throw notFound('Vehicle');
  return v;
}

export async function bayByCode(db: Q, siteId: string, code: string) {
  const bay = await db.selectFrom('bay').selectAll().where('site_id', '=', siteId).where('code', '=', code.toUpperCase()).where('active', '=', true).executeTakeFirst();
  if (!bay) throw badRequest(`Bay ${code} does not exist at this site`);
  return bay;
}

/** Moves a parked vehicle to a free bay inside one transaction (vehicle row locked). */
export async function moveVehicle(trx: Transaction<Database>, user: AuthUser, vehicleId: string, toBayCode: string) {
  const v = await loadVehicle(trx, user, vehicleId, true);
  if (!v.site_id || v.status === 'DELIVERED' || v.status === 'EXPECTED') throw conflict('Only vehicles in the yard can be moved');
  const bay = await bayByCode(trx, v.site_id, toBayCode);
  if (bay.id === v.bay_id) throw conflict('The vehicle is already in that bay');
  const occupant = await trx.selectFrom('vehicle').select('vin').where('bay_id', '=', bay.id).forUpdate().executeTakeFirst();
  if (occupant) throw conflict(`Bay ${bay.code} is taken by ${occupant.vin}`);
  await trx.updateTable('vehicle').set({ bay_id: bay.id, updated_at: new Date() }).where('id', '=', v.id).execute();
  await trx.insertInto('movement').values({ vehicle_id: v.id, site_id: v.site_id, from_bay_id: v.bay_id, to_bay_id: bay.id, by_user_id: user.id }).execute();
  return { vehicle: v, bay };
}

export async function yardRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const anyYardRole = requireRoles('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR');
  const operate = requireRoles('ADMIN', 'MANAGER', 'OPERATOR');

  // ------------------------------------------------------------ sites
  app.get('/sites', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER', 'STAFF', 'OPERATOR', 'TRANSPORTER')] }, async (req) => {
    let q = db.selectFrom('site').select(['id', 'code', 'name', 'city', 'capacity', 'dock_count as dockCount']).orderBy('code');
    const only = allowedSite(req.user!);
    // Transporters need the site list to book appointments, but see no yard detail.
    if (only !== null && req.user!.role !== 'TRANSPORTER') q = q.where('id', '=', only);
    return q.execute();
  });

  app.get('/sites/:siteId/layout', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const { siteId } = parse(z.object({ siteId: uuid }).strict(), req.params);
    assertSite(req.user!, siteId);
    const site = await db.selectFrom('site').selectAll().where('id', '=', siteId).executeTakeFirst();
    if (!site) throw notFound('Site');
    const rows = await db
      .selectFrom('bay as b')
      .innerJoin('yard_row as r', 'r.id', 'b.row_id')
      .innerJoin('zone as z', 'z.id', 'r.zone_id')
      .leftJoin('vehicle as v', 'v.bay_id', 'b.id')
      .select(['z.code as zone', 'r.id as rowId', 'r.number as row', 'b.id as bayId', 'b.code as bay', 'b.position', 'v.id as vehicleId', 'v.vin', 'v.brand', 'v.model', 'v.status', 'v.entity', 'v.arrived_at as arrivedAt'])
      .where('b.site_id', '=', siteId)
      .where('b.active', '=', true)
      .orderBy('z.code')
      .orderBy('r.number')
      .orderBy('b.position')
      .execute();

    const zones = new Map<string, { code: string; capacity: number; used: number; rows: Map<number, { id: string; number: number; bays: unknown[] }> }>();
    const now = Date.now();
    const summary = { capacity: site.capacity, bays: rows.length, used: 0, free: 0, byStatus: {} as Record<string, number>, storedOver30Days: 0 };
    for (const r of rows) {
      let z = zones.get(r.zone);
      if (!z) zones.set(r.zone, (z = { code: r.zone, capacity: 0, used: 0, rows: new Map() }));
      let row = z.rows.get(r.row);
      if (!row) z.rows.set(r.row, (row = { id: r.rowId, number: r.row, bays: [] }));
      z.capacity++;
      const daysInYard = r.arrivedAt ? Math.floor((now - new Date(r.arrivedAt).getTime()) / 86_400_000) : null;
      if (r.vehicleId) {
        z.used++;
        summary.used++;
        summary.byStatus[r.status!] = (summary.byStatus[r.status!] ?? 0) + 1;
        if (daysInYard !== null && daysInYard > 30) summary.storedOver30Days++;
      }
      row.bays.push({
        id: r.bayId,
        code: r.bay,
        position: r.position,
        vehicle: r.vehicleId ? { id: r.vehicleId, vin: r.vin, brand: r.brand, model: r.model, status: r.status, entity: r.entity, daysInYard } : null,
      });
    }
    summary.free = summary.bays - summary.used;
    return {
      site: { id: site.id, code: site.code, name: site.name, capacity: site.capacity },
      summary,
      zones: [...zones.values()].map((z) => ({ code: z.code, capacity: z.capacity, used: z.used, rows: [...z.rows.values()] })),
    };
  });

  /** Changes how many bays a row has. Bays holding a vehicle cannot be removed. */
  app.patch('/sites/:siteId/rows/:rowId', { preHandler: [ctx.auth, requireRoles('ADMIN')] }, async (req) => {
    const { siteId, rowId } = parse(z.object({ siteId: uuid, rowId: uuid }).strict(), req.params);
    const { bayCount } = parse(z.object({ bayCount: z.number().int().min(1).max(50) }).strict(), req.body);
    return db.transaction().execute(async (trx) => {
      const row = await trx
        .selectFrom('yard_row as r')
        .innerJoin('zone as z', 'z.id', 'r.zone_id')
        .select(['r.id', 'r.number', 'r.bay_count', 'z.code as zone'])
        .where('r.id', '=', rowId)
        .where('z.site_id', '=', siteId)
        .forUpdate()
        .executeTakeFirst();
      if (!row) throw notFound('Row');
      const bays = await trx.selectFrom('bay').selectAll().where('row_id', '=', rowId).execute();
      for (let p = 1; p <= Math.max(bayCount, bays.length); p++) {
        const existing = bays.find((b) => b.position === p);
        const shouldBeActive = p <= bayCount;
        if (!existing && shouldBeActive) {
          const code = `${row.zone}-${String(row.number).padStart(2, '0')}-${p}`;
          await trx.insertInto('bay').values({ site_id: siteId, row_id: rowId, position: p, code }).execute();
        } else if (existing && existing.active !== shouldBeActive) {
          if (!shouldBeActive) {
            const parked = await trx.selectFrom('vehicle').select('vin').where('bay_id', '=', existing.id).executeTakeFirst();
            if (parked) throw conflict(`Bay ${existing.code} still holds ${parked.vin}; move it first`);
          }
          await trx.updateTable('bay').set({ active: shouldBeActive }).where('id', '=', existing.id).execute();
        }
      }
      await trx.updateTable('yard_row').set({ bay_count: bayCount }).where('id', '=', rowId).execute();
      await audit(trx, req, { action: 'layout.row_changed', entity: 'yard_row', entityId: rowId, siteId, before: { bayCount: row.bay_count }, after: { bayCount } });
      return { ok: true, row: `${row.zone}-${String(row.number).padStart(2, '0')}`, bayCount };
    });
  });

  // ------------------------------------------------------------ brands (admin-managed list)
  app.get('/brands', { preHandler: ctx.auth }, async (req) => {
    const q = parse(z.object({ all: z.enum(['true', 'false']).optional() }).strict(), req.query);
    let sq = db.selectFrom('brand').select(['id', 'name', 'active']).orderBy('sort_order').orderBy('name');
    if (q.all !== 'true') sq = sq.where('active', '=', true);
    return sq.execute();
  });

  app.post('/brands', { preHandler: [ctx.auth, requireRoles('ADMIN')] }, async (req) => {
    const b = parse(z.object({ name: BRAND }).strict(), req.body);
    const row = await db.insertInto('brand').values({ name: b.name }).returning(['id', 'name', 'active']).executeTakeFirstOrThrow();
    await audit(db, req, { action: 'brand.created', entity: 'brand', entityId: row.id, after: b });
    return row;
  });

  /** Rename (every vehicle follows) or retire/restore a brand. */
  app.patch('/brands/:id', { preHandler: [ctx.auth, requireRoles('ADMIN')] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ name: BRAND.optional(), active: z.boolean().optional(), sortOrder: z.number().int().min(0).max(999).optional() }).strict(), req.body);
    const before = await db.selectFrom('brand').select(['name', 'active', 'sort_order']).where('id', '=', id).executeTakeFirst();
    if (!before) throw notFound('Brand');
    const row = await db
      .updateTable('brand')
      .set({ ...(b.name !== undefined && { name: b.name }), ...(b.active !== undefined && { active: b.active }), ...(b.sortOrder !== undefined && { sort_order: b.sortOrder }) })
      .where('id', '=', id)
      .returning(['id', 'name', 'active'])
      .executeTakeFirstOrThrow();
    await audit(db, req, { action: 'brand.updated', entity: 'brand', entityId: id, before, after: b });
    return row;
  });

  // ------------------------------------------------------------ vehicles
  app.get('/vehicles', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const q = parse(
      z
        .object({
          siteId: uuid.optional(),
          status: z.enum(['EXPECTED', 'IN_YARD', 'PDI', 'READY', 'ON_HOLD', 'DELIVERED']).optional(),
          brand: BRAND.optional(),
          search: z.string().trim().toUpperCase().max(17).optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
          offset: z.coerce.number().int().min(0).max(100_000).default(0),
        })
        .strict(),
      req.query,
    );
    const only = allowedSite(req.user!);
    let sq = db
      .selectFrom('vehicle as v')
      .leftJoin('bay as b', 'b.id', 'v.bay_id')
      .leftJoin('site as s', 's.id', 'v.site_id')
      .select(['v.id', 'v.vin', 'v.entity', 'v.brand', 'v.model', 'v.colour', 'v.status', 'v.arrived_at as arrivedAt', 'b.code as bay', 's.code as site', 'v.site_id as siteId'])
      .orderBy('v.updated_at', 'desc')
      .limit(q.limit)
      .offset(q.offset);
    if (only !== null) sq = sq.where('v.site_id', '=', only);
    if (q.siteId) sq = sq.where('v.site_id', '=', q.siteId);
    if (q.status) sq = sq.where('v.status', '=', q.status);
    if (q.brand) sq = sq.where('v.brand', '=', q.brand);
    if (q.search) sq = sq.where('v.vin', 'like', `%${q.search.replace(/[^A-Z0-9]/g, '')}%`);
    return sq.execute();
  });

  app.get('/vehicles/by-vin/:vin', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const { vin } = parse(z.object({ vin: VIN }).strict(), req.params);
    const v = await db.selectFrom('vehicle').select('id').where('vin', '=', vin).executeTakeFirst();
    if (!v) throw notFound('Vehicle');
    return vehicleDetail(v.id, req.user!);
  });

  app.get('/vehicles/:id', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    return vehicleDetail(id, req.user!);
  });

  async function vehicleDetail(id: string, user: AuthUser) {
    const v = await loadVehicle(db, user, id);
    const [bay, moves, tasks, photos, gate] = await Promise.all([
      v.bay_id ? db.selectFrom('bay').select('code').where('id', '=', v.bay_id).executeTakeFirst() : null,
      db
        .selectFrom('movement as m')
        .leftJoin('bay as f', 'f.id', 'm.from_bay_id')
        .leftJoin('bay as t', 't.id', 'm.to_bay_id')
        .innerJoin('app_user as u', 'u.id', 'm.by_user_id')
        .select(['m.at', 'f.code as from', 't.code as to', 'u.name as by'])
        .where('m.vehicle_id', '=', id)
        .orderBy('m.at', 'desc')
        .limit(20)
        .execute(),
      db.selectFrom('task').select(['id', 'ref', 'type', 'title', 'status', 'due_at as dueAt']).where('vehicle_id', '=', id).orderBy('created_at', 'desc').limit(20).execute(),
      db.selectFrom('damage_photo').select(['id', 'created_at as createdAt']).where('vehicle_id', '=', id).orderBy('created_at', 'desc').execute(),
      db.selectFrom('gate_event').select(['id', 'direction', 'condition', 'at', 'notes']).where('vehicle_id', '=', id).orderBy('at', 'desc').limit(10).execute(),
    ]);
    return {
      id: v.id,
      vin: v.vin,
      entity: v.entity,
      brand: v.brand,
      model: v.model,
      colour: v.colour,
      status: v.status,
      siteId: v.site_id,
      bay: bay?.code ?? null,
      arrivedAt: v.arrived_at,
      movements: moves,
      tasks,
      photos,
      gateEvents: gate,
    };
  }

  /** Registers a vehicle expected from the port (before gate-in). */
  app.post('/vehicles', { preHandler: [ctx.auth, requireRoles('ADMIN', 'MANAGER')] }, async (req) => {
    const b = parse(
      z.object({ vin: VIN, entity: z.enum(['AHM', 'AFM']), brand: BRAND, model: z.string().trim().min(1).max(40), colour: z.string().trim().max(30).optional(), siteId: uuid }).strict(),
      req.body,
    );
    await assertBrand(db, b.brand);
    const v = await db
      .insertInto('vehicle')
      .values({ vin: b.vin, entity: b.entity, brand: b.brand, model: b.model, colour: b.colour ?? null, status: 'EXPECTED', site_id: b.siteId, updated_at: new Date() })
      .returning(['id', 'vin', 'status'])
      .executeTakeFirstOrThrow();
    await audit(db, req, { action: 'vehicle.registered', entity: 'vehicle', entityId: v.id, siteId: b.siteId, after: b });
    return v;
  });

  app.post('/vehicles/:id/move', { preHandler: [ctx.auth, operate] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const { toBay } = parse(z.object({ toBay: z.string().trim().max(12) }).strict(), req.body);
    return db.transaction().execute(async (trx) => {
      const { vehicle, bay } = await moveVehicle(trx, req.user!, id, toBay);
      const from = vehicle.bay_id ? (await trx.selectFrom('bay').select('code').where('id', '=', vehicle.bay_id).executeTakeFirst())?.code : null;
      await audit(trx, req, { action: 'vehicle.moved', entity: 'vehicle', entityId: id, siteId: vehicle.site_id, before: { bay: from }, after: { bay: bay.code } });
      return { ok: true, vin: vehicle.vin, from, to: bay.code };
    });
  });

  /** Staff cannot move cars themselves; they raise a move request for the yard team. */
  app.post('/vehicles/:id/move-request', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ toBay: z.string().trim().max(12), note: z.string().trim().max(200).optional() }).strict(), req.body);
    return db.transaction().execute(async (trx) => {
      const v = await loadVehicle(trx, req.user!, id);
      if (!v.site_id || !v.bay_id) throw conflict('Only parked vehicles can be moved');
      const bay = await bayByCode(trx, v.site_id, b.toBay);
      const site = await trx.selectFrom('site').select('operator_company_id').where('id', '=', v.site_id).executeTakeFirstOrThrow();
      const ref = await nextTaskRef(trx, 'MOVE');
      const task = await trx
        .insertInto('task')
        .values({
          ref,
          site_id: v.site_id,
          vehicle_id: v.id,
          type: 'MOVE',
          title: b.note ? `Move to ${bay.code}: ${b.note}` : `Move to ${bay.code}`,
          to_bay_id: bay.id,
          assignee_company_id: site.operator_company_id,
          status: 'OPEN',
          created_by: req.user!.id,
          updated_at: new Date(),
        })
        .returning(['id', 'ref'])
        .executeTakeFirstOrThrow();
      await audit(trx, req, { action: 'task.created', entity: 'task', entityId: task.id, siteId: v.site_id, after: { ref, type: 'MOVE', toBay: bay.code, vin: v.vin } });
      return task;
    });
  });

  app.post('/vehicles/:id/status', { preHandler: [ctx.auth, operate] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ status: z.enum(['IN_YARD', 'PDI', 'READY', 'ON_HOLD']), reason: z.string().trim().max(300).optional() }).strict(), req.body);
    // 3PL operators may only place a hold; releasing or approving is a distributor decision.
    if (req.user!.role === 'OPERATOR' && b.status !== 'ON_HOLD') throw forbidden('Only AHM/AFM managers can set this status');
    if (b.status === 'ON_HOLD' && !b.reason) throw badRequest('A reason is required for a hold');
    return db.transaction().execute(async (trx) => {
      const v = await loadVehicle(trx, req.user!, id, true);
      const allowedFrom: Record<string, VehicleStatus[]> = {
        IN_YARD: ['PDI', 'READY', 'ON_HOLD'],
        PDI: ['IN_YARD', 'ON_HOLD', 'READY'],
        READY: ['IN_YARD', 'PDI', 'ON_HOLD'],
        ON_HOLD: ['IN_YARD', 'PDI', 'READY'],
      };
      if (!allowedFrom[b.status]!.includes(v.status)) throw conflict(`Cannot change ${v.status} to ${b.status}`);
      await trx.updateTable('vehicle').set({ status: b.status, updated_at: new Date() }).where('id', '=', id).execute();
      await audit(trx, req, { action: 'vehicle.status_changed', entity: 'vehicle', entityId: id, siteId: v.site_id, before: { status: v.status }, after: { status: b.status, reason: b.reason } });
      return { ok: true, vin: v.vin, status: b.status };
    });
  });

  // ------------------------------------------------------------ damage photos
  app.post('/vehicles/:id/photos/upload-url', { preHandler: [ctx.auth, operate] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ contentType: z.enum(PHOTO_TYPES), size: z.number().int().min(1).max(MAX_PHOTO_SIZE) }).strict(), req.body);
    const v = await loadVehicle(db, req.user!, id);
    const ext = b.contentType.split('/')[1];
    const key = `vehicles/${v.id}/${crypto.randomUUID()}.${ext}`;
    return { key, uploadUrl: await ctx.storage.uploadUrl(key, b.contentType, b.size), expiresIn: 300, method: 'PUT', headers: { 'Content-Type': b.contentType, 'x-amz-server-side-encryption': 'AES256' } };
  });

  app.post('/vehicles/:id/photos', { preHandler: [ctx.auth, operate] }, async (req) => {
    const { id } = parse(z.object({ id: uuid }).strict(), req.params);
    const b = parse(z.object({ key: z.string().max(200), contentType: z.enum(PHOTO_TYPES), gateEventId: uuid.optional() }).strict(), req.body);
    const v = await loadVehicle(db, req.user!, id);
    if (!b.key.startsWith(`vehicles/${v.id}/`) || !/^vehicles\/[0-9a-f-]{36}\/[0-9a-f-]{36}\.(jpeg|png|heic)$/.test(b.key)) throw badRequest('Invalid photo key');
    if (!(await ctx.storage.exists(b.key))) throw badRequest('Photo upload not found');
    const photo = await db
      .insertInto('damage_photo')
      .values({ vehicle_id: v.id, gate_event_id: b.gateEventId ?? null, object_key: b.key, content_type: b.contentType, uploaded_by: req.user!.id })
      .returning(['id'])
      .executeTakeFirstOrThrow();
    await audit(db, req, { action: 'photo.added', entity: 'vehicle', entityId: v.id, siteId: v.site_id, after: { photoId: photo.id } });
    return photo;
  });

  app.get('/vehicles/:id/photos/:photoId', { preHandler: [ctx.auth, anyYardRole] }, async (req) => {
    const { id, photoId } = parse(z.object({ id: uuid, photoId: uuid }).strict(), req.params);
    await loadVehicle(db, req.user!, id);
    const p = await db.selectFrom('damage_photo').select(['object_key']).where('id', '=', photoId).where('vehicle_id', '=', id).executeTakeFirst();
    if (!p) throw notFound('Photo');
    return { url: await ctx.storage.downloadUrl(p.object_key), expiresIn: 300 };
  });
}

export async function nextTaskRef(db: Q, type: 'PDI' | 'MAINTENANCE' | 'MOVE') {
  const { rows } = await sql<{ n: string }>`SELECT nextval('task_ref_seq')::text AS n`.execute(db);
  const prefix = { PDI: 'PDI', MAINTENANCE: 'MNT', MOVE: 'MOV' }[type];
  return `${prefix}-${rows[0]!.n}`;
}
