/**
 * Creates the first administrator.
 *   Company SSO account:  ADMIN_EMAIL=it.admin@ahm.sa ADMIN_NAME="IT Admin" npm run create-admin
 *   Local account:        add ADMIN_PASSWORD='<12+ chars>' (MFA is set up at first sign-in)
 */
import { createDb } from '../db/db.js';
import { hashPassword, passwordProblem } from '../lib/crypto.js';

const { DATABASE_URL, DATABASE_SSL, ADMIN_EMAIL, ADMIN_NAME, ADMIN_PASSWORD, ADMIN_COMPANY = 'AHM' } = process.env;
if (!DATABASE_URL || !ADMIN_EMAIL || !ADMIN_NAME) {
  console.error('DATABASE_URL, ADMIN_EMAIL and ADMIN_NAME are required');
  process.exit(1);
}
if (ADMIN_PASSWORD) {
  const p = passwordProblem(ADMIN_PASSWORD);
  if (p) {
    console.error(p);
    process.exit(1);
  }
}
const db = createDb({ DATABASE_URL, DATABASE_SSL: DATABASE_SSL === 'true', DATABASE_POOL_MAX: 1 });
try {
  const company = await db.selectFrom('company').select('id').where('name', '=', ADMIN_COMPANY).executeTakeFirst();
  if (!company) throw new Error(`Company ${ADMIN_COMPANY} not found — run db:seed first`);
  const u = await db
    .insertInto('app_user')
    .values({
      email: ADMIN_EMAIL.toLowerCase(),
      name: ADMIN_NAME,
      role: 'ADMIN',
      company_id: company.id,
      auth_type: ADMIN_PASSWORD ? 'LOCAL' : 'SSO',
      password_hash: ADMIN_PASSWORD ? await hashPassword(ADMIN_PASSWORD) : null,
      updated_at: new Date(),
    })
    .returning(['id', 'email'])
    .executeTakeFirstOrThrow();
  await db.insertInto('audit_log').values({ action: 'user.created', entity: 'user', entity_id: u.id, user_email: 'create-admin script', after: JSON.stringify({ email: u.email, role: 'ADMIN' }), before: null }).execute();
  console.log(`admin ${u.email} created`);
} catch (e) {
  console.error((e as Error).message);
  process.exitCode = 1;
} finally {
  await db.destroy();
}
