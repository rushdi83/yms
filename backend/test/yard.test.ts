import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { login, setup, type World } from './helpers.js';

let w: World;
let mgr: Awaited<ReturnType<typeof login>>;
let opA: Awaited<ReturnType<typeof login>>;
let opB: Awaited<ReturnType<typeof login>>;
let staff: Awaited<ReturnType<typeof login>>;
let driver: Awaited<ReturnType<typeof login>>;
const VIN1 = 'LVVDB11B0RD000001';
const VIN2 = 'LVVDB11B0RD000002';

beforeAll(async () => {
  w = await setup();
  mgr = await login(w, 'manager');
  opA = await login(w, 'opA');
  opB = await login(w, 'opB');
  staff = await login(w, 'staff');
  driver = await login(w, 'driver');
}, 60_000);
afterAll(async () => w?.close());

const api = (method: 'GET' | 'POST' | 'PATCH', url: string, auth: { authorization: string }, payload?: object) =>
  w.app.inject({ method, url: `/api/v1${url}`, headers: auth, payload });

describe('yard layout', () => {
  it('builds 11 zones × 28 rows with 500 bays', async () => {
    const r = await api('GET', `/sites/${w.siteA}/layout`, mgr.auth);
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.zones).toHaveLength(11);
    expect(body.zones.every((z: { rows: unknown[] }) => z.rows.length === 28)).toBe(true);
    expect(body.summary.bays).toBe(500);
    expect(body.zones.map((z: { capacity: number }) => z.capacity)).toEqual([46, 46, 46, 46, 46, 45, 45, 45, 45, 45, 45]);
  });

  it('lets an admin change a row’s bay count', async () => {
    const admin = await login(w, 'admin');
    const layout = (await api('GET', `/sites/${w.siteA}/layout`, mgr.auth)).json();
    const row = layout.zones[0].rows[27];
    const r = await api('PATCH', `/sites/${w.siteA}/rows/${row.id}`, admin.auth, { bayCount: 3 });
    expect(r.statusCode).toBe(200);
    const after = (await api('GET', `/sites/${w.siteA}/layout`, mgr.auth)).json();
    expect(after.summary.bays).toBe(502);
    await api('PATCH', `/sites/${w.siteA}/rows/${row.id}`, admin.auth, { bayCount: 1 });
    expect((await api('GET', `/sites/${w.siteA}/layout`, mgr.auth)).json().summary.bays).toBe(500);
  });
});

describe('site scoping', () => {
  it('3PL operators only see their own site', async () => {
    expect((await api('GET', `/sites/${w.siteB}/layout`, opA.auth)).statusCode).toBe(403);
    expect((await api('GET', `/sites/${w.siteA}/layout`, opA.auth)).statusCode).toBe(200);
    const sites = (await api('GET', '/sites', opA.auth)).json();
    expect(sites.map((s: { id: string }) => s.id)).toEqual([w.siteA]);
  });

  it('transporters have no yard access', async () => {
    expect((await api('GET', `/sites/${w.siteA}/layout`, driver.auth)).statusCode).toBe(403);
    expect((await api('GET', '/vehicles', driver.auth)).statusCode).toBe(403);
  });

  it('an operator cannot record gate events for another site', async () => {
    const r = await api('POST', '/gate-events', opB.auth, { siteId: w.siteA, vin: VIN1, direction: 'IN', condition: 'OK', vehicle: { entity: 'AHM', brand: 'Brand A', model: 'Model 1' } });
    expect(r.statusCode).toBe(403);
  });
});

describe('vehicle lifecycle', () => {
  let vehicleId: string;

  it('gate-in parks the car and audits it', async () => {
    const r = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: VIN1, direction: 'IN', condition: 'OK', toBay: 'A-01-1', vehicle: { entity: 'AHM', brand: 'Brand A', model: 'Model 1' } });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ status: 'IN_YARD', bay: 'A-01-1' });
    vehicleId = r.json().vehicleId;
    const a = await w.db.selectFrom('audit_log').selectAll().where('action', '=', 'gate.in').where('entity_id', '=', vehicleId).executeTakeFirst();
    expect(a?.user_email).toBe('op-a@t.sa');
  });

  it('operators in another site cannot see it', async () => {
    expect((await api('GET', `/vehicles/${vehicleId}`, opB.auth)).statusCode).toBe(403);
    expect((await api('GET', '/vehicles', opB.auth)).json()).toHaveLength(0);
  });

  it('damage at the gate puts the car on hold', async () => {
    const noNotes = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: VIN2, direction: 'IN', condition: 'DAMAGE', vehicle: { entity: 'AFM', brand: 'Brand B', model: 'Model 1' } });
    expect(noNotes.statusCode).toBe(400);
    const r = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: VIN2, direction: 'IN', condition: 'DAMAGE', notes: 'Scratch on rear bumper', toBay: 'A-01-2', vehicle: { entity: 'AFM', brand: 'Brand B', model: 'Model 1' } });
    expect(r.json().status).toBe('ON_HOLD');
  });

  it('refuses a move into an occupied bay', async () => {
    const r = await api('POST', `/vehicles/${vehicleId}/move`, opA.auth, { toBay: 'A-01-2' });
    expect(r.statusCode).toBe(409);
  });

  it('staff raise a move request; the operator completes it and the car moves', async () => {
    expect((await api('POST', `/vehicles/${vehicleId}/move`, staff.auth, { toBay: 'B-05-1' })).statusCode).toBe(403);
    const req = await api('POST', `/vehicles/${vehicleId}/move-request`, staff.auth, { toBay: 'B-05-1' });
    expect(req.statusCode).toBe(200);
    const tasks = (await api('GET', '/tasks?status=ACTIVE', opA.auth)).json();
    const t = tasks.find((x: { ref: string }) => x.ref === req.json().ref);
    expect(t).toMatchObject({ fromBay: 'A-01-1', toBay: 'B-05-1', assignee: 'WAKSA' });
    const done = await api('PATCH', `/tasks/${t.id}`, opA.auth, { status: 'DONE' });
    expect(done.json().movedTo).toBe('B-05-1');
    expect((await api('GET', `/vehicles/${vehicleId}`, mgr.auth)).json().bay).toBe('B-05-1');
  });

  it('PDI task: car goes to PDI, completion makes it READY', async () => {
    const t = await api('POST', '/tasks', mgr.auth, { vin: VIN1, type: 'PDI', title: 'Pre-delivery inspection' });
    expect(t.statusCode).toBe(200);
    expect((await api('GET', `/vehicles/${vehicleId}`, mgr.auth)).json().status).toBe('PDI');
    expect((await api('PATCH', `/tasks/${t.json().id}`, opA.auth, { status: 'CANCELLED' })).statusCode).toBe(403);
    await api('PATCH', `/tasks/${t.json().id}`, opA.auth, { status: 'IN_PROGRESS' });
    await api('PATCH', `/tasks/${t.json().id}`, opA.auth, { status: 'DONE' });
    expect((await api('GET', `/vehicles/${vehicleId}`, mgr.auth)).json().status).toBe('READY');
  });

  it('only READY cars leave; a manager can override with a reason', async () => {
    const vin2 = (await api('GET', `/vehicles?search=${VIN2}`, mgr.auth)).json()[0];
    expect((await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: VIN2, direction: 'OUT', condition: 'OK' })).statusCode).toBe(403);
    expect((await api('POST', '/gate-events', mgr.auth, { siteId: w.siteA, vin: VIN2, direction: 'OUT', condition: 'OK' })).statusCode).toBe(400);
    const ok = await api('POST', '/gate-events', mgr.auth, { siteId: w.siteA, vin: VIN2, direction: 'OUT', condition: 'OK', overrideReason: 'Sent to body shop' });
    expect(ok.json().status).toBe('DELIVERED');
    expect(vin2.bay).toBe('A-01-2');
    const out = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: VIN1, direction: 'OUT', condition: 'OK' });
    expect(out.json().status).toBe('DELIVERED');
  });

  it('operators may hold but not release a car', async () => {
    const r = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: 'LVVDB11B0RD000003', direction: 'IN', condition: 'OK', vehicle: { entity: 'AHM', brand: 'Brand C', model: 'Model 1' } });
    const id = r.json().vehicleId;
    expect((await api('POST', `/vehicles/${id}/status`, opA.auth, { status: 'ON_HOLD' })).statusCode).toBe(400);
    expect((await api('POST', `/vehicles/${id}/status`, opA.auth, { status: 'ON_HOLD', reason: 'Battery flat' })).statusCode).toBe(200);
    expect((await api('POST', `/vehicles/${id}/status`, opA.auth, { status: 'READY' })).statusCode).toBe(403);
    expect((await api('POST', `/vehicles/${id}/status`, mgr.auth, { status: 'IN_YARD' })).statusCode).toBe(200);
  });
});

describe('appointments', () => {
  const at = (h: number) => {
    const d = new Date(Date.now() + 2 * 86_400_000);
    d.setUTCHours(h, 0, 0, 0);
    return d.toISOString();
  };

  it('transporters book for their own company and cannot double-book a dock', async () => {
    const other = await w.db.selectFrom('company').select('id').where('name', '=', 'WAKSA').executeTakeFirstOrThrow();
    const a = await api('POST', '/appointments', driver.auth, { siteId: w.siteA, dock: 1, startsAt: at(8), endsAt: at(9), direction: 'IN', units: 8, transporterCompanyId: other.id });
    expect(a.statusCode).toBe(403);
    const ok = await api('POST', '/appointments', driver.auth, { siteId: w.siteA, dock: 1, startsAt: at(8), endsAt: at(9), direction: 'IN', units: 8 });
    expect(ok.statusCode).toBe(200);
    const clash = await api('POST', '/appointments', mgr.auth, { siteId: w.siteA, dock: 1, startsAt: at(8), endsAt: at(10), direction: 'OUT', units: 4, transporterCompanyId: w.transporterCo });
    expect(clash.statusCode).toBe(409);
    const mine = (await api('GET', `/appointments?from=${encodeURIComponent(at(0))}`, driver.auth)).json();
    expect(mine).toHaveLength(1);
    expect((await api('PATCH', `/appointments/${ok.json().id}`, driver.auth, { status: 'ARRIVED' })).statusCode).toBe(403);
    expect((await api('PATCH', `/appointments/${ok.json().id}`, driver.auth, { status: 'CANCELLED' })).statusCode).toBe(200);
  });
});

describe('brands', () => {
  it('admins add, rename and retire brands; renaming follows on every vehicle', async () => {
    const admin = await login(w, 'admin');
    expect((await api('POST', '/brands', mgr.auth, { name: 'Brand X' })).statusCode).toBe(403);
    const x = (await api('POST', '/brands', admin.auth, { name: 'Brand X' })).json();
    const r = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: 'LVVDB11B0RD000009', direction: 'IN', condition: 'OK', vehicle: { entity: 'AHM', brand: 'Brand X', model: 'Model 9' } });
    expect(r.statusCode).toBe(200);
    expect((await api('PATCH', `/brands/${x.id}`, admin.auth, { name: 'Renamed Brand' })).statusCode).toBe(200);
    expect((await api('GET', `/vehicles/${r.json().vehicleId}`, mgr.auth)).json().brand).toBe('Renamed Brand');
    await api('PATCH', `/brands/${x.id}`, admin.auth, { active: false });
    expect((await api('GET', '/brands', opA.auth)).json().map((b: { name: string }) => b.name)).not.toContain('Renamed Brand');
    const retired = await api('POST', '/gate-events', opA.auth, { siteId: w.siteA, vin: 'LVVDB11B0RD000010', direction: 'IN', condition: 'OK', vehicle: { entity: 'AHM', brand: 'Renamed Brand', model: 'Model 9' } });
    expect(retired.statusCode).toBe(400);
  });
});

describe('admin', () => {
  it('only admins manage users, and passwords must meet policy', async () => {
    const admin = await login(w, 'admin');
    const body = { email: 'new@waksa.sa', name: 'New Operator', role: 'OPERATOR', companyId: (await w.db.selectFrom('company').select('id').where('name', '=', 'WAKSA').executeTakeFirstOrThrow()).id, siteId: w.siteA, authType: 'LOCAL', initialPassword: 'short' };
    expect((await api('POST', '/users', mgr.auth, body)).statusCode).toBe(403);
    expect((await api('POST', '/users', admin.auth, body)).statusCode).toBe(400);
    expect((await api('POST', '/users', admin.auth, { ...body, initialPassword: 'Long-Enough-Pass-1' })).statusCode).toBe(200);
    const log = (await api('GET', '/audit?action=user.created', mgr.auth)).json();
    expect(JSON.stringify(log)).not.toMatch(/Long-Enough-Pass-1/);
  });
});
