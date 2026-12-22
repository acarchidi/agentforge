/**
 * Clients that ran far past the free daily MCP cap: the strongest demand signal
 * we get, since nobody pays before trying. Printed by the daily and growth
 * reports so the next one is noticed while it is still calling.
 */
export const HEAVY_CAP_HITS = 25;

export interface CapHitRow { client_hash: string | null; name: string; hits: number; last_seen: string | Date }

export function heavyUserLines(rows: CapHitRow[], window: string): string[] {
  const heavy = rows.filter((r) => Number(r.hits) >= HEAVY_CAP_HITS).sort((a, b) => Number(b.hits) - Number(a.hits));
  if (heavy.length === 0) return [`HEAVY_FREE_USERS none (last ${window})`];
  return heavy.map((r) => `HEAVY_FREE_USER ${r.client_hash ?? 'unknown'} hit the ${r.name} cap ${r.hits} times (last ${window}, latest ${new Date(r.last_seen).toISOString()})`);
}
