import {authenticateDevice, jsonResponse} from './_lib/auth';
import type {PagesContext} from './_lib/types';

export const MAX_PULL_RESPONSE_CIPHERTEXT_CHARS = 1_200_000;

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const url = new URL(context.request.url);
  const rawAfter = Number(url.searchParams.get('afterRev') ?? '0');
  const rawLimit = Number(url.searchParams.get('limit') ?? '200');
  const rawMaxBytes = Number(url.searchParams.get('maxBytes') ?? String(MAX_PULL_RESPONSE_CIPHERTEXT_CHARS));
  const afterRev = Number.isInteger(rawAfter) && rawAfter >= 0 ? rawAfter : 0;
  const limit = Number.isInteger(rawLimit) ? Math.max(1, Math.min(500, rawLimit)) : 200;
  const maxChars = Number.isInteger(rawMaxBytes)
    ? Math.max(1, Math.min(MAX_PULL_RESPONSE_CIPHERTEXT_CHARS, rawMaxBytes))
    : MAX_PULL_RESPONSE_CIPHERTEXT_CHARS;

  // Read sync_meta and byte-bounded sync_items inside ONE atomic D1 batch (single SQLite read snapshot).
  // Crucial for Cloudflare D1: compute cumulative LENGTH(ciphertext) inside SQLite so D1 NEVER
  // serializes hundreds of large ciphertext rows at once (which triggers Worker/D1 HTTP 503).
  const [metaRes, itemsRes] = await context.env.SYNC_DB.batch([
    context.env.SYNC_DB.prepare('SELECT current_rev, e2ee_salt, e2ee_check FROM sync_meta WHERE id = 1'),
    context.env.SYNC_DB.prepare(
      `SELECT
         s.entity_id,
         s.kind,
         s.rev,
         s.revision,
         s.parent_revision,
         s.deleted,
         s.ciphertext,
         s.device_id,
         s.updated_at,
         c.candidate_count
       FROM sync_items s
       JOIN (
         SELECT
           entity_id,
           rev,
           SUM(cipher_len) OVER (ORDER BY rev ASC) AS cum_len,
           ROW_NUMBER() OVER (ORDER BY rev ASC) AS rn,
           COUNT(*) OVER () AS candidate_count
         FROM (
           SELECT entity_id, rev, LENGTH(ciphertext) AS cipher_len
           FROM sync_items
           WHERE rev > ?
             AND rev <= (SELECT current_rev FROM sync_meta WHERE id = 1)
           ORDER BY rev ASC
           LIMIT ?
         )
       ) c ON c.entity_id = s.entity_id AND c.rev = s.rev
       WHERE c.rn <= ? AND (c.rn = 1 OR c.cum_len <= ?)
       ORDER BY s.rev ASC`
    ).bind(afterRev, limit + 1, limit, maxChars),
  ]);

  const meta = (metaRes?.results?.[0] ?? null) as
    | {current_rev: number; e2ee_salt: string | null; e2ee_check: string | null}
    | null;
  const currentRev = Number(meta?.current_rev ?? 0);

  const rawRows = (itemsRes?.results ?? []) as Array<{
    entity_id: string;
    kind: string;
    rev: number;
    revision: string;
    parent_revision: string | null;
    deleted: number;
    ciphertext: string;
    device_id: string;
    updated_at: string;
    candidate_count?: number;
  }>;

  const candidateCount = rawRows.length > 0 ? Number(rawRows[0].candidate_count ?? rawRows.length) : 0;
  let hasMore = candidateCount > rawRows.length;
  const selectedRows: typeof rawRows = [];
  let totalCiphertextChars = 0;

  // Defensive JS byte budget check (always return at least 1 row to avoid deadlocking on a single large item)
  for (const row of rawRows) {
    const rowLen = row.ciphertext.length;
    if (selectedRows.length > 0 && totalCiphertextChars + rowLen > maxChars) {
      hasMore = true;
      break;
    }
    selectedRows.push(row);
    totalCiphertextChars += rowLen;
  }

  const items = selectedRows.map(row => ({
    entityId: row.entity_id,
    kind: row.kind,
    rev: Number(row.rev),
    revision: row.revision,
    parentRevision: row.parent_revision,
    deleted: Boolean(row.deleted),
    ciphertext: row.ciphertext,
    deviceId: row.device_id,
    updatedAt: row.updated_at,
  }));

  // Only confirm the rev range actually covered by this snapshot/page:
  // - If hasMore is true, confirm strictly up to the last item returned on this page.
  // - If hasMore is false, we have exhausted all committed items <= currentRev in this snapshot.
  const nextAfterRev = hasMore
    ? items[items.length - 1].rev
    : Math.max(afterRev, currentRev);

  return jsonResponse({
    currentRev,
    e2eeSalt: meta?.e2ee_salt ?? null,
    e2eeCheck: meta?.e2ee_check ?? null,
    items,
    hasMore,
    nextAfterRev,
  });
}
