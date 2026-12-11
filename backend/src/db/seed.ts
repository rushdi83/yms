/**
 * Seeds companies and one site with its yard layout. Safe to run once on an empty database.
 *   SITE_CODE=RUH-01 SITE_NAME="Riyadh stockyard" SITE_CITY=Riyadh SITE_OPERATOR=WAKSA \
 *   SITE_ZONES=11 SITE_ROWS=28 SITE_CAPACITY=500 npm run db:seed
 * Set SEED_DEMO=true (never in production) to add sample vehicles, tasks and test accounts.
 */
import { createDb } from './db.js';
import { createLayout } from './layout.js';
import { hashPassword } from '../lib/crypto.js';

const env = process.env;
if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
const db = createDb({ DATABASE_URL: env.DATABASE_URL, DATABASE_SSL: env.DATABASE_SSL === 'true', DATABASE_POOL_MAX: 2 });

async function company(name: string, kind: 'DISTRIBUTOR' | 'THREE_PL' | 'TRANSPORTER') {
  const found = await db.selectFrom('company').select('id').where('name', '=', name).executeTakeFirst();
  return found?.id ?? (await db.insertInto('company').values({ name, kind }).returning('id').executeTakeFirstOrThrow()).id;
}

async function main() {
  const ahm = await company('AHM', 'DISTRIBUTOR');
  await company('AFM', 'DISTRIBUTOR');
  const waksa = await company('WAKSA', 'THREE_PL');
  await company('Starlinks', 'THREE_PL');

  // Neutral brand names; admins rename them in Users & access → Brands.
  const brands = (env.SEED_BRANDS ?? 'Brand A,Brand B,Brand C,Brand D').split(',').map((b) => b.trim()).filter(Boolean);
  await db.insertInto('brand').values(brands.map((name, i) => ({ name, sort_order: i }))).onConflict((oc) => oc.column('name').doNothing()).execute();

  const code = env.SITE_CODE ?? 'RUH-01';
  if (await db.selectFrom('site').select('id').where('code', '=', code).executeTakeFirst()) {
    console.log(`site ${code} already exists — nothing to do`);
    return;
  }
  const operator = env.SITE_OPERATOR ? await company(env.SITE_OPERATOR, 'THREE_PL') : waksa;
  const capacity = Number(env.SITE_CAPACITY ?? 500);
  const site = await db
    .insertInto('site')
    .values({ code, name: env.SITE_NAME ?? 'Riyadh stockyard', city: env.SITE_CITY ?? 'Riyadh', capacity, operator_company_id: operator, dock_count: Number(env.SITE_DOCKS ?? 2) })
    .returning('id')
    .executeTakeFirstOrThrow();
  await createLayout(db, site.id, Number(env.SITE_ZONES ?? 11), Number(env.SITE_ROWS ?? 28), capacity);
  console.log(`site ${code} created with ${capacity} bays`);

  if (env.SEED_DEMO === 'true') {
    if (env.NODE_ENV === 'production') throw new Error('Refusing to seed demo data in production');
    const transporter = await company('Demo Transport Co', 'TRANSPORTER');
    const pw = await hashPassword('Demo-Password-2026');
    // Dedicated test login (full admin access) for trying the web app.
    const testerPw = await hashPassword('Yms-Test-OliQAqj1-59');
    await db
      .insertInto('app_user')
      .values([
        { email: 'manager@demo.local', name: 'Demo Manager', role: 'MANAGER', company_id: ahm, auth_type: 'LOCAL', password_hash: pw, updated_at: new Date() },
        { email: 'operator@demo.local', name: 'Demo Operator', role: 'OPERATOR', company_id: operator, site_id: site.id, auth_type: 'LOCAL', password_hash: pw, updated_at: new Date() },
        { email: 'driver@demo.local', name: 'Demo Driver', role: 'TRANSPORTER', company_id: transporter, auth_type: 'LOCAL', password_hash: pw, updated_at: new Date() },
        { email: 'admin@demo.local', name: 'Demo Admin', role: 'ADMIN', company_id: ahm, auth_type: 'LOCAL', password_hash: pw, updated_at: new Date() },
        { email: 'tester@demo.local', name: 'Test User', role: 'ADMIN', company_id: ahm, auth_type: 'LOCAL', password_hash: testerPw, updated_at: new Date() },
      ])
      .execute();
    const bays = await db.selectFrom('bay').select(['id', 'code']).where('site_id', '=', site.id).orderBy('code').execute();
    const b = (i: number) => brands[i % brands.length]!;
    const models: [string, string, 'AHM' | 'AFM'][] = [[b(0), 'Model 1', 'AHM'], [b(0), 'Model 2', 'AHM'], [b(1), 'Model 1', 'AHM'], [b(2), 'Model 1', 'AFM'], [b(3), 'Model 1', 'AFM'], [b(3), 'Model 2', 'AFM']];
    const statuses = ['IN_YARD', 'IN_YARD', 'IN_YARD', 'PDI', 'READY', 'READY'] as const;
    const vehicles = bays.filter((_, i) => i % 7 !== 0).map((b, i) => {
      const [brand, model, entity] = models[i % models.length]!;
      return {
        vin: `DEMV${String(i).padStart(13, '0')}`,
        entity,
        brand,
        model,
        status: statuses[i % statuses.length]!,
        site_id: site.id,
        bay_id: b.id,
        arrived_at: new Date(Date.now() - ((i * 7) % 60) * 86_400_000),
        updated_at: new Date(),
      };
    });
    await db.insertInto('vehicle').values(vehicles).execute();
    console.log(`demo: 5 users (tester@demo.local password Yms-Test-OliQAqj1-59; others Demo-Password-2026), ${vehicles.length} vehicles`);
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => db.destroy());
