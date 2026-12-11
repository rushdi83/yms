import type { Kysely } from 'kysely';
import type { Database } from './types.js';

/**
 * Builds zones → rows → bays for a site and spreads `capacity` bays as evenly as possible.
 * Default AHM layout: 11 zones (A–K) × 28 rows, 500 bays → 5 zones of 46 and 6 of 45;
 * inside a zone the first rows hold 2 cars and the rest 1.
 * Real bay counts per row can be corrected later via PATCH /sites/:siteId/rows/:rowId.
 */
export async function createLayout(db: Kysely<Database>, siteId: string, zoneCount: number, rowsPerZone: number, capacity: number) {
  if (zoneCount < 1 || zoneCount > 26) throw new Error('zoneCount must be 1–26');
  if (capacity < zoneCount * rowsPerZone) throw new Error('capacity must give every row at least one bay');
  const zoneBase = Math.floor(capacity / zoneCount);
  const zoneExtra = capacity - zoneBase * zoneCount;
  for (let zi = 0; zi < zoneCount; zi++) {
    const code = String.fromCharCode(65 + zi);
    const zoneCap = zoneBase + (zi < zoneExtra ? 1 : 0);
    const zone = await db.insertInto('zone').values({ site_id: siteId, code }).returning('id').executeTakeFirstOrThrow();
    const rowBase = Math.floor(zoneCap / rowsPerZone);
    const rowExtra = zoneCap - rowBase * rowsPerZone;
    for (let r = 1; r <= rowsPerZone; r++) {
      const bayCount = rowBase + (r <= rowExtra ? 1 : 0);
      const row = await db.insertInto('yard_row').values({ zone_id: zone.id, number: r, bay_count: bayCount }).returning('id').executeTakeFirstOrThrow();
      await db
        .insertInto('bay')
        .values(Array.from({ length: bayCount }, (_, p) => ({ site_id: siteId, row_id: row.id, position: p + 1, code: `${code}-${String(r).padStart(2, '0')}-${p + 1}` })))
        .execute();
    }
  }
}
