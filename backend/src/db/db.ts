import { Kysely, PostgresDialect } from 'kysely';
import pg from 'pg';
import type { Database } from './types.js';
import type { Config } from '../config.js';

// Return bigint audit ids as strings, timestamps as Date.
pg.types.setTypeParser(20, (v) => v);

export type DB = Kysely<Database>;

export function createDb(cfg: Pick<Config, 'DATABASE_URL' | 'DATABASE_SSL' | 'DATABASE_POOL_MAX'>): DB {
  const pool = new pg.Pool({
    connectionString: cfg.DATABASE_URL,
    max: cfg.DATABASE_POOL_MAX,
    ssl: cfg.DATABASE_SSL ? { rejectUnauthorized: true } : undefined,
    statement_timeout: 15_000,
    idle_in_transaction_session_timeout: 30_000,
  });
  return new Kysely<Database>({ dialect: new PostgresDialect({ pool }) });
}
