import type { FastifyRequest } from 'fastify';
import type { Kysely } from 'kysely';
import type { Database } from '../db/types.js';

export interface AuditEntry {
  action: string;
  entity?: string;
  entityId?: string;
  siteId?: string | null;
  before?: unknown;
  after?: unknown;
  /** Override the actor (e.g. failed sign-in for an email with no session). */
  actor?: { id?: string | null; email?: string | null; role?: string | null };
}

export function deviceOf(req: FastifyRequest): string {
  const client = req.headers['x-client'] === 'mobile' ? 'mobile' : 'web';
  const platform = String(req.headers['x-device-platform'] ?? '').slice(0, 40);
  const ua = String(req.headers['user-agent'] ?? '').slice(0, 120);
  return [client, platform, ua].filter(Boolean).join(' · ');
}

/** Writes one append-only audit row. Pass the transaction when the change itself runs in one. */
export async function audit(db: Kysely<Database>, req: FastifyRequest, e: AuditEntry): Promise<void> {
  const u = req.user;
  await db
    .insertInto('audit_log')
    .values({
      user_id: e.actor?.id ?? u?.id ?? null,
      user_email: e.actor?.email ?? u?.email ?? null,
      role: e.actor?.role ?? u?.role ?? null,
      site_id: e.siteId ?? null,
      action: e.action,
      entity: e.entity ?? null,
      entity_id: e.entityId ?? null,
      before: e.before === undefined ? null : JSON.stringify(e.before),
      after: e.after === undefined ? null : JSON.stringify(e.after),
      ip: req.ip,
      device: deviceOf(req),
      request_id: String(req.id),
    })
    .execute();
}
