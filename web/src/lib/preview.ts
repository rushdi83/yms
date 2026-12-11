/**
 * TEMPORARY preview mode: the login page is skipped and every API call is answered from the
 * placeholder data below, so all screens can be tried without a backend. Nothing is sent to a
 * server; changes live in memory until the page is reloaded.
 * Set PREVIEW_MODE to false to restore sign-in and the real API.
 */
import type { Bay, Brand, Company, Layout, Site, User, VehicleStatus } from './api';

export const PREVIEW_MODE = true;

export const PREVIEW_USER: User = {
  id: 'u-preview',
  email: 'preview@demo.local',
  name: 'Preview',
  role: 'ADMIN',
  authType: 'LOCAL',
  company: 'AHM',
  siteId: null,
  siteName: null,
};

// ------------------------------------------------------------------ helpers

/** Deterministic pseudo-random numbers so the yard looks the same on every load. */
let seed = 20261211;
const rand = () => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed / 2147483648;
};
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)]!;
const now = Date.now();
const hoursAgo = (h: number) => new Date(now - h * 3_600_000).toISOString();
const daysAgo = (d: number) => hoursAgo(d * 24);
const VIN_CHARS = 'ABCDEFGHJKLMNPRSTUVWXYZ0123456789';
const vin = () => Array.from({ length: 17 }, () => pick([...VIN_CHARS])).join('');
let nextId = 1000;
const id = (prefix: string) => `${prefix}-${++nextId}`;

// ------------------------------------------------------------------ reference data

const sites: Site[] = [
  { id: 'site-ruh', code: 'RUH-01', name: 'Riyadh stockyard', city: 'Riyadh', capacity: 500, dockCount: 2 },
  { id: 'site-jed', code: 'JED-01', name: 'Jeddah stockyard', city: 'Jeddah', capacity: 500, dockCount: 2 },
];

const companies: Company[] = [
  { id: 'c-ahm', name: 'AHM', kind: 'DISTRIBUTOR' },
  { id: 'c-afm', name: 'AFM', kind: 'DISTRIBUTOR' },
  { id: 'c-waksa', name: 'WAKSA', kind: 'THREE_PL' },
  { id: 'c-starlinks', name: 'Starlinks', kind: 'THREE_PL' },
  { id: 'c-gulf', name: 'Gulf Car Carriers', kind: 'TRANSPORTER' },
  { id: 'c-desert', name: 'Desert Line Transport', kind: 'TRANSPORTER' },
];
const transporters = companies.filter((c) => c.kind === 'TRANSPORTER');

const brands: Brand[] = [
  { id: 'b-1', name: 'Brand A', active: true },
  { id: 'b-2', name: 'Brand B', active: true },
  { id: 'b-3', name: 'Brand C', active: true },
  { id: 'b-4', name: 'Brand D', active: true },
  { id: 'b-5', name: 'Brand E', active: false },
];
const MODELS = ['Sedan 1.5', 'SUV 2.0', 'Crossover', 'Pickup 2.4', 'Hatchback'] as const;
const PEOPLE = ['Ahmed Al-Harbi', 'Fahad Al-Qahtani', 'Omar Siddiqui', 'Rajesh Kumar', 'Sara Al-Otaibi'] as const;

// ------------------------------------------------------------------ yard (same layout rules as the backend)

interface Vehicle {
  id: string;
  vin: string;
  entity: 'AHM' | 'AFM';
  brand: string;
  model: string;
  status: VehicleStatus;
  siteId: string;
  bay: string | null;
  arrivedAt: string | null;
}
const vehicles = new Map<string, Vehicle>();
const layouts = new Map<string, Layout>();

const STATUS_MIX: VehicleStatus[] = ['IN_YARD', 'IN_YARD', 'IN_YARD', 'IN_YARD', 'PDI', 'READY', 'READY', 'ON_HOLD'];

function buildLayout(site: Site, fill: number): Layout {
  const zoneCount = 11;
  const rowsPerZone = 28;
  const zoneBase = Math.floor(site.capacity / zoneCount);
  const zoneExtra = site.capacity - zoneBase * zoneCount;
  const byStatus: Record<string, number> = {};
  let used = 0;
  let storedOver30Days = 0;
  const zones: Layout['zones'] = [];
  for (let zi = 0; zi < zoneCount; zi++) {
    const code = String.fromCharCode(65 + zi);
    const zoneCap = zoneBase + (zi < zoneExtra ? 1 : 0);
    const rowBase = Math.floor(zoneCap / rowsPerZone);
    const rowExtra = zoneCap - rowBase * rowsPerZone;
    let zoneUsed = 0;
    const rows: Layout['zones'][number]['rows'] = [];
    for (let r = 1; r <= rowsPerZone; r++) {
      const bayCount = rowBase + (r <= rowExtra ? 1 : 0);
      const bays: Bay[] = [];
      for (let p = 1; p <= bayCount; p++) {
        const bayCode = `${code}-${String(r).padStart(2, '0')}-${p}`;
        let vehicle: Bay['vehicle'] = null;
        if (rand() < fill) {
          const days = Math.floor(rand() * 75);
          const v: Vehicle = {
            id: id('v'),
            vin: vin(),
            entity: rand() < 0.6 ? 'AHM' : 'AFM',
            brand: pick(brands.filter((b) => b.active)).name,
            model: pick(MODELS),
            status: pick(STATUS_MIX),
            siteId: site.id,
            bay: bayCode,
            arrivedAt: daysAgo(days),
          };
          vehicles.set(v.id, v);
          vehicle = { id: v.id, vin: v.vin, brand: v.brand, model: v.model, status: v.status, entity: v.entity, daysInYard: days };
          used++;
          zoneUsed++;
          byStatus[v.status] = (byStatus[v.status] ?? 0) + 1;
          if (days > 30) storedOver30Days++;
        }
        bays.push({ id: id('bay'), code: bayCode, position: p, vehicle });
      }
      rows.push({ id: id('row'), number: r, bays });
    }
    zones.push({ code, capacity: zoneCap, used: zoneUsed, rows });
  }
  return {
    site: { id: site.id, code: site.code, name: site.name, capacity: site.capacity },
    summary: { capacity: site.capacity, bays: site.capacity, used, free: site.capacity - used, byStatus, storedOver30Days },
    zones,
  };
}
layouts.set('site-ruh', buildLayout(sites[0]!, 0.82));
layouts.set('site-jed', buildLayout(sites[1]!, 0.55));

const parked = (siteId: string) => [...vehicles.values()].filter((v) => v.siteId === siteId && v.bay);
const freeBay = (siteId: string) => layouts.get(siteId)?.zones.flatMap((z) => z.rows.flatMap((r) => r.bays)).find((b) => !b.vehicle)?.code;

// ------------------------------------------------------------------ activity

interface GateEvent { id: string; siteId: string; at: string; direction: 'IN' | 'OUT'; condition: 'OK' | 'DAMAGE'; notes: string | null; truckPlate: string | null; vin: string; brand: string; model: string; transporter: string | null; recordedBy: string }
interface Task { id: string; siteId: string; ref: string; type: 'PDI' | 'MAINTENANCE' | 'MOVE'; title: string; status: string; dueAt: string | null; vin: string; brand: string; model: string; fromBay: string | null; toBay: string | null; assignee: string | null }
interface Appt { id: string; siteId: string; dock: number; startsAt: string; endsAt: string; direction: 'IN' | 'OUT'; units: number; truckPlate: string | null; status: string; site: string; transporter: string; transporterId: string }
interface AuditRow { id: string; siteId: string; at: string; user: string | null; role: string | null; action: string; entity: string | null; entityId: string | null; before: unknown; after: unknown; ip: string | null; device: string | null }
interface PreviewUserRow { id: string; email: string; name: string; role: string; authType: string; mfaEnabled: boolean; disabled: boolean; lockedUntil: string | null; lastLoginAt: string | null; company: string; siteId: string | null }

const plate = () => `${pick(['ABJ', 'KSA', 'RHD', 'TNB', 'XLD'])} ${1000 + Math.floor(rand() * 9000)}`;

const gateEvents: GateEvent[] = [];
const tasks: Task[] = [];
const appointments: Appt[] = [];
const audit: AuditRow[] = [];
let taskNo = 240;

for (const site of sites) {
  const cars = parked(site.id);
  for (let i = 0; i < 24; i++) {
    const v = cars[i]!;
    const out = i % 4 === 3;
    gateEvents.push({
      id: id('g'),
      siteId: site.id,
      at: hoursAgo(i * 2.5 + rand()),
      direction: out ? 'OUT' : 'IN',
      condition: i % 7 === 2 ? 'DAMAGE' : 'OK',
      notes: i % 7 === 2 ? 'Scratch on rear bumper, photographed' : null,
      truckPlate: plate(),
      vin: v.vin,
      brand: v.brand,
      model: v.model,
      transporter: pick(transporters).name,
      recordedBy: pick(PEOPLE),
    });
  }
  const statuses = ['OPEN', 'OPEN', 'IN_PROGRESS', 'OPEN', 'DONE', 'DONE', 'CANCELLED'];
  for (let i = 0; i < 18; i++) {
    const v = cars[30 + i]!;
    const type = (['PDI', 'PDI', 'MAINTENANCE', 'MOVE'] as const)[i % 4]!;
    tasks.push({
      id: id('t'),
      siteId: site.id,
      ref: `T-${++taskNo}`,
      type,
      title: type === 'PDI' ? 'Pre-delivery inspection' : type === 'MAINTENANCE' ? pick(['Battery check', 'Tyre pressure', 'Wash & polish']) : 'Move to dispatch row',
      status: statuses[i % statuses.length]!,
      dueAt: i % 3 === 0 ? null : new Date(now + (i - 4) * 86_400_000).toISOString(),
      vin: v.vin,
      brand: v.brand,
      model: v.model,
      fromBay: v.bay,
      toBay: type === 'MOVE' ? freeBay(site.id) ?? null : null,
      assignee: i % 3 === 1 ? null : pick(PEOPLE),
    });
  }
  const startOfDay = new Date();
  startOfDay.setHours(0, 0, 0, 0);
  for (let d = -1; d <= 2; d++) {
    for (let i = 0; i < 5; i++) {
      const start = new Date(startOfDay.getTime() + d * 86_400_000 + (7 + i * 2) * 3_600_000);
      const t = pick(transporters);
      const past = start.getTime() < now;
      appointments.push({
        id: id('a'),
        siteId: site.id,
        dock: (i % site.dockCount) + 1,
        startsAt: start.toISOString(),
        endsAt: new Date(start.getTime() + 3_600_000).toISOString(),
        direction: i % 2 ? 'OUT' : 'IN',
        units: 4 + Math.floor(rand() * 5),
        truckPlate: plate(),
        status: past ? (i === 2 ? 'CANCELLED' : 'COMPLETED') : i === 0 && d === 0 ? 'ARRIVED' : 'BOOKED',
        site: site.name,
        transporter: t.name,
        transporterId: t.id,
      });
    }
  }
  const actions = ['gate.in', 'vehicle.moved', 'task.status_changed', 'gate.out', 'appointment.booked', 'vehicle.status_changed', 'auth.failed', 'task.created'];
  for (let i = 0; i < 40; i++) {
    const action = actions[i % actions.length]!;
    const v = cars[i]!;
    audit.push({
      id: id('au'),
      siteId: site.id,
      at: hoursAgo(i * 1.7),
      user: action === 'auth.failed' ? null : pick(['operator@demo.local', 'manager@demo.local', 'admin@demo.local']),
      role: action === 'auth.failed' ? null : pick(['OPERATOR', 'MANAGER', 'ADMIN']),
      action,
      entity: action.split('.')[0]!,
      entityId: v.id,
      before: action === 'vehicle.moved' ? { bay: v.bay } : action === 'task.status_changed' ? { status: 'OPEN' } : null,
      after: action === 'vehicle.moved' ? { bay: freeBay(site.id) } : action === 'task.status_changed' ? { status: 'IN_PROGRESS' } : { vin: v.vin },
      ip: `10.20.${Math.floor(rand() * 250)}.${Math.floor(rand() * 250)}`,
      device: pick(['web', 'mobile · Android', 'mobile · iOS']),
    });
  }
}

const users: PreviewUserRow[] = [
  { id: 'u-1', email: 'admin@demo.local', name: 'Demo Admin', role: 'ADMIN', authType: 'LOCAL', mfaEnabled: true, disabled: false, lockedUntil: null, lastLoginAt: hoursAgo(1), company: 'AHM', siteId: null },
  { id: 'u-2', email: 'manager@demo.local', name: 'Demo Manager', role: 'MANAGER', authType: 'LOCAL', mfaEnabled: true, disabled: false, lockedUntil: null, lastLoginAt: hoursAgo(5), company: 'AHM', siteId: null },
  { id: 'u-3', email: 'staff@ahm.sa', name: 'Sara Al-Otaibi', role: 'STAFF', authType: 'SSO', mfaEnabled: false, disabled: false, lockedUntil: null, lastLoginAt: daysAgo(1), company: 'AHM', siteId: null },
  { id: 'u-4', email: 'operator@demo.local', name: 'Demo Operator', role: 'OPERATOR', authType: 'LOCAL', mfaEnabled: true, disabled: false, lockedUntil: null, lastLoginAt: hoursAgo(2), company: 'WAKSA', siteId: 'site-ruh' },
  { id: 'u-5', email: 'jed.operator@starlinks.sa', name: 'Rajesh Kumar', role: 'OPERATOR', authType: 'LOCAL', mfaEnabled: true, disabled: false, lockedUntil: hoursAgo(-0.2), lastLoginAt: daysAgo(3), company: 'Starlinks', siteId: 'site-jed' },
  { id: 'u-6', email: 'driver@demo.local', name: 'Demo Driver', role: 'TRANSPORTER', authType: 'LOCAL', mfaEnabled: true, disabled: false, lockedUntil: null, lastLoginAt: daysAgo(2), company: 'Gulf Car Carriers', siteId: null },
  { id: 'u-7', email: 'old.user@afm.sa', name: 'Former Employee', role: 'STAFF', authType: 'SSO', mfaEnabled: false, disabled: true, lockedUntil: null, lastLoginAt: daysAgo(90), company: 'AFM', siteId: null },
];

// ------------------------------------------------------------------ request handler

type Init = { method?: string; body?: unknown };
type Body = Record<string, unknown>;

const strip = <T extends { siteId: string }>({ siteId: _s, ...rest }: T) => rest;

function record(siteId: string, action: string, after: unknown) {
  audit.unshift({ id: id('au'), siteId, at: new Date().toISOString(), user: PREVIEW_USER.email, role: PREVIEW_USER.role, action, entity: action.split('.')[0]!, entityId: null, before: null, after, ip: '127.0.0.1', device: 'web' });
}

/** Answers an API path the way the backend would, from the placeholder data. */
export async function previewApi(path: string, init: Init = {}): Promise<unknown> {
  await new Promise((r) => setTimeout(r, 150)); // feel like a network call
  const method = (init.method ?? 'GET').toUpperCase();
  const body = (init.body ?? {}) as Body;
  const url = new URL(path, 'http://preview');
  const q = url.searchParams;
  const p = url.pathname;
  const siteId = q.get('siteId') ?? 'site-ruh';
  let m: RegExpMatchArray | null;

  if (method === 'GET') {
    if (p === '/sites') return sites;
    if ((m = p.match(/^\/sites\/([^/]+)\/layout$/))) return layouts.get(m[1]!) ?? layouts.get('site-ruh');
    if ((m = p.match(/^\/vehicles\/([^/]+)$/))) {
      const v = vehicles.get(m[1]!);
      if (!v) throw new Error('Vehicle not found');
      return {
        ...v,
        movements: [
          { at: v.arrivedAt, from: null, to: v.bay, by: pick(PEOPLE) },
          ...(v.status === 'READY' ? [{ at: hoursAgo(20), from: v.bay, to: v.bay, by: pick(PEOPLE) }] : []),
        ],
        tasks: tasks.filter((t) => t.vin === v.vin).map(({ id: tid, ref, type, title, status }) => ({ id: tid, ref, type, title, status })),
      };
    }
    if (p === '/brands') return q.get('all') === 'true' ? brands : brands.filter((b) => b.active);
    if (p === '/companies') return companies;
    if (p === '/gate-events') return gateEvents.filter((g) => g.siteId === siteId).sort((a, b) => b.at.localeCompare(a.at)).map(strip);
    if (p === '/tasks') {
      const f = q.get('status') ?? 'ACTIVE';
      return tasks
        .filter((t) => t.siteId === siteId && (f === 'ACTIVE' ? t.status === 'OPEN' || t.status === 'IN_PROGRESS' : t.status === f))
        .map(strip);
    }
    if (p === '/appointments') {
      const from = q.get('from') ?? '';
      const to = q.get('to') ?? '9999';
      return appointments.filter((a) => a.siteId === siteId && a.startsAt >= from && a.startsAt < to).sort((a, b) => a.startsAt.localeCompare(b.startsAt)).map(strip);
    }
    if (p === '/audit') {
      const action = q.get('action');
      const email = q.get('email');
      return audit
        .filter((r) => (!q.has('siteId') || r.siteId === siteId) && (!action || r.action.startsWith(action)) && (!email || (r.user ?? '').includes(email)))
        .sort((a, b) => b.at.localeCompare(a.at))
        .slice(0, Number(q.get('limit') ?? 200))
        .map(strip);
    }
    if (p === '/users') return users;
    if (p === '/auth/sso/enabled') return { enabled: false };
  }

  if (method === 'PATCH') {
    if ((m = p.match(/^\/tasks\/([^/]+)$/))) {
      const t = tasks.find((x) => x.id === m![1]);
      if (!t) throw new Error('Task not found');
      t.status = String(body.status);
      record(t.siteId, 'task.status_changed', { ref: t.ref, status: t.status });
      return { ref: t.ref, status: t.status, movedTo: t.status === 'DONE' ? t.toBay : null };
    }
    if ((m = p.match(/^\/appointments\/([^/]+)$/))) {
      const a = appointments.find((x) => x.id === m![1]);
      if (!a) throw new Error('Appointment not found');
      a.status = String(body.status);
      record(a.siteId, 'appointment.status_changed', { status: a.status });
      return { ok: true };
    }
    if ((m = p.match(/^\/brands\/([^/]+)$/))) {
      const b = brands.find((x) => x.id === m![1]);
      if (!b) throw new Error('Brand not found');
      Object.assign(b, body);
      return b;
    }
  }

  if (method === 'POST') {
    if (p === '/brands') {
      const b: Brand = { id: id('b'), name: String(body.name), active: true };
      brands.push(b);
      return b;
    }
    if (p === '/gate-events') {
      const sid = String(body.siteId ?? siteId);
      const v = [...vehicles.values()].find((x) => x.vin === body.vin);
      const bay = body.direction === 'IN' ? String(body.toBay || freeBay(sid) || '') : undefined;
      gateEvents.unshift({
        id: id('g'),
        siteId: sid,
        at: new Date().toISOString(),
        direction: body.direction === 'OUT' ? 'OUT' : 'IN',
        condition: body.condition === 'DAMAGE' ? 'DAMAGE' : 'OK',
        notes: (body.notes as string) || null,
        truckPlate: (body.truckPlate as string) || null,
        vin: String(body.vin),
        brand: v?.brand ?? String(body.brand ?? ''),
        model: v?.model ?? String(body.model ?? ''),
        transporter: companies.find((c) => c.id === body.transporterCompanyId)?.name ?? null,
        recordedBy: PREVIEW_USER.name,
      });
      record(sid, body.direction === 'OUT' ? 'gate.out' : 'gate.in', { vin: body.vin });
      return { vin: String(body.vin), status: body.direction === 'OUT' ? 'DELIVERED' : 'IN_YARD', bay };
    }
    if (p === '/tasks') {
      const v = [...vehicles.values()].find((x) => x.vin === body.vin);
      const sid = v?.siteId ?? siteId;
      const t: Task = {
        id: id('t'),
        siteId: sid,
        ref: `T-${++taskNo}`,
        type: (body.type as Task['type']) ?? 'PDI',
        title: String(body.title ?? 'New task'),
        status: 'OPEN',
        dueAt: (body.dueAt as string) || null,
        vin: String(body.vin ?? v?.vin ?? ''),
        brand: v?.brand ?? '',
        model: v?.model ?? '',
        fromBay: v?.bay ?? null,
        toBay: (body.toBay as string) || null,
        assignee: null,
      };
      tasks.unshift(t);
      record(sid, 'task.created', { ref: t.ref });
      return { ref: t.ref };
    }
    if (p === '/appointments') {
      const sid = String(body.siteId ?? siteId);
      const t = companies.find((c) => c.id === body.transporterCompanyId) ?? transporters[0]!;
      const start = String(body.startsAt ?? new Date().toISOString());
      appointments.push({
        id: id('a'),
        siteId: sid,
        dock: Number(body.dock ?? 1),
        startsAt: start,
        endsAt: String(body.endsAt ?? new Date(new Date(start).getTime() + 3_600_000).toISOString()),
        direction: body.direction === 'OUT' ? 'OUT' : 'IN',
        units: Number(body.units ?? 1),
        truckPlate: (body.truckPlate as string) || null,
        status: 'BOOKED',
        site: sites.find((s) => s.id === sid)?.name ?? '',
        transporter: t.name,
        transporterId: t.id,
      });
      record(sid, 'appointment.booked', { dock: body.dock });
      return { ok: true };
    }
    if (p === '/users') {
      const company = companies.find((c) => c.id === body.companyId)?.name ?? 'AHM';
      const u: PreviewUserRow = {
        id: id('u'),
        email: String(body.email),
        name: String(body.name),
        role: String(body.role),
        authType: body.authType === 'LOCAL' ? 'LOCAL' : 'SSO',
        mfaEnabled: false,
        disabled: false,
        lockedUntil: null,
        lastLoginAt: null,
        company,
        siteId: (body.siteId as string) || null,
      };
      users.push(u);
      return u;
    }
    if (p === '/auth/logout') return { ok: true };
  }

  // Anything not covered above: succeed quietly so preview actions never show an error.
  return method === 'GET' ? [] : { ok: true };
}
