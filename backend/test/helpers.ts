import pg from 'pg';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { createDb, type DB } from '../src/db/db.js';
import { createLayout } from '../src/db/layout.js';
import { migrate } from '../src/db/migrate.js';
import { encryptField, hashPassword } from '../src/lib/crypto.js';
import { newTotpSecret, totp } from '../src/lib/totp.js';

const ADMIN_URL = process.env.TEST_ADMIN_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:5432/postgres';
export const PASSWORD = 'Correct-Horse-42';

export interface World {
  app: FastifyInstance;
  db: DB;
  siteA: string;
  siteB: string;
  transporterCo: string;
  users: Record<'admin' | 'manager' | 'staff' | 'opA' | 'opB' | 'driver', { id: string; email: string; secret: string }>;
  close(): Promise<void>;
}

export async function setup(): Promise<World> {
  const name = `yms_test_${process.pid}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: ADMIN_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const url = ADMIN_URL.replace(/\/[^/]+$/, `/${name}`);
  await migrate(url, false, () => undefined);

  const cfg = loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: url,
    JWT_SECRET: 'test-secret-test-secret-test-secret-test-secret-xx',
    FIELD_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64'),
    WEB_ORIGIN: 'http://localhost:5173',
    API_PUBLIC_URL: 'http://localhost:8080',
    AUTH_RATE_LIMIT_PER_MIN: '1000',
  } as NodeJS.ProcessEnv);
  const db = createDb(cfg);
  const app = await buildApp(db, cfg);

  const co = async (n: string, kind: 'DISTRIBUTOR' | 'THREE_PL' | 'TRANSPORTER') => (await db.insertInto('company').values({ name: n, kind }).returning('id').executeTakeFirstOrThrow()).id;
  const ahm = await co('AHM', 'DISTRIBUTOR');
  const waksa = await co('WAKSA', 'THREE_PL');
  const star = await co('Starlinks', 'THREE_PL');
  const transporterCo = await co('Truck Co', 'TRANSPORTER');
  await db.insertInto('brand').values([{ name: 'Brand A' }, { name: 'Brand B' }, { name: 'Brand C' }]).execute();
  const site = async (code: string, op: string) => (await db.insertInto('site').values({ code, name: code, city: 'Riyadh', capacity: 500, operator_company_id: op }).returning('id').executeTakeFirstOrThrow()).id;
  const siteA = await site('A', waksa);
  const siteB = await site('B', star);
  await createLayout(db, siteA, 11, 28, 500);
  await createLayout(db, siteB, 2, 5, 12);

  const hash = await hashPassword(PASSWORD);
  const mk = async (email: string, role: 'ADMIN' | 'MANAGER' | 'STAFF' | 'OPERATOR' | 'TRANSPORTER', company: string, siteId: string | null = null) => {
    const secret = newTotpSecret();
    const u = await db
      .insertInto('app_user')
      .values({ email, name: email, role, company_id: company, site_id: siteId, auth_type: 'LOCAL', password_hash: hash, totp_secret_enc: encryptField(secret, cfg.FIELD_ENCRYPTION_KEY), mfa_enabled: true, updated_at: new Date() })
      .returning('id')
      .executeTakeFirstOrThrow();
    return { id: u.id, email, secret };
  };
  const users = {
    admin: await mk('admin@t.sa', 'ADMIN', ahm),
    manager: await mk('manager@t.sa', 'MANAGER', ahm),
    staff: await mk('staff@t.sa', 'STAFF', ahm),
    opA: await mk('op-a@t.sa', 'OPERATOR', waksa, siteA),
    opB: await mk('op-b@t.sa', 'OPERATOR', star, siteB),
    driver: await mk('driver@t.sa', 'TRANSPORTER', transporterCo),
  };

  return {
    app,
    db,
    siteA,
    siteB,
    transporterCo,
    users,
    async close() {
      await app.close();
      await db.destroy();
      const a = new pg.Client({ connectionString: ADMIN_URL });
      await a.connect();
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}

/** Signs in with password + TOTP. Clears the last-used step first so repeated logins in one 30 s window work. */
export async function login(w: World, who: keyof World['users'], client: 'web' | 'mobile' = 'mobile') {
  const u = w.users[who];
  const r1 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: { 'x-client': client }, payload: { email: u.email, password: PASSWORD } });
  if (r1.statusCode !== 200) throw new Error(`login ${r1.statusCode} ${r1.body}`);
  const code = totp(u.secret, Date.now());
  await w.db.updateTable('app_user').set({ totp_last_step: null }).where('id', '=', u.id).execute();
  const r2 = await w.app.inject({ method: 'POST', url: '/api/v1/auth/mfa/verify', headers: { 'x-client': client }, payload: { mfaToken: r1.json().mfaToken, code } });
  if (r2.statusCode !== 200) throw new Error(`mfa ${r2.statusCode} ${r2.body}`);
  const body = r2.json();
  return { token: body.accessToken as string, refreshToken: body.refreshToken as string | undefined, res: r2, auth: { authorization: `Bearer ${body.accessToken}` } };
}
