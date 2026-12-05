import type {D1Database} from './types';

const encoder = new TextEncoder();

export function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}

export function formatD1ErrorResponse(err: unknown, fallbackMsg: string): Response {
  const raw = err instanceof Error ? err.message : String(err);
  const isStorageFull = /exceeded\s+max(?:imum)?\s+db\s+size|SQLITE_FULL|database or disk is full/i.test(raw);
  if (isStorageFull) {
    return jsonResponse(
      {
        error: '云端 D1 数据库容量已达上限（500 MB），请在云同步面板点击「清理云端冗余并瘦身」释放空间后再同步。',
        code: 'D1_STORAGE_FULL',
      },
      507
    );
  }
  const detail = raw.replace(/\s+/g, ' ').trim().slice(0, 160);
  const isTransient = /busy|locked|overload|timeout|temporar|unavailable|503/i.test(raw);
  const msg = detail ? `${fallbackMsg}（${detail}）` : fallbackMsg;
  return jsonResponse({error: msg, code: 'D1_ERROR'}, isTransient ? 503 : 500);
}

export async function sha256Hex(input: string): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoder.encode(input));
  const bytes = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export function randomTokenHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  globalThis.crypto.getRandomValues(bytes);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = encoder.encode(a);
  const bBytes = encoder.encode(b);
  const len = Math.max(aBytes.length, bBytes.length);
  let diff = aBytes.length ^ bBytes.length;
  for (let i = 0; i < len; i++) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}

export interface AuthenticatedDevice {
  deviceId: string;
  deviceName: string;
}

const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;

export async function authenticateDevice(
  db: D1Database,
  request: Request,
  nowMs = Date.now()
): Promise<AuthenticatedDevice | Response> {
  const token = request.headers.get('X-Device-Token')?.trim();
  if (!token) {
    return jsonResponse({error: '缺少设备令牌（X-Device-Token），请先完成设备配对。', code: 'UNAUTHORIZED'}, 401);
  }
  const tokenHash = await sha256Hex(token);
  const row = await db
    .prepare('SELECT device_id, device_name, last_seen_at, revoked_at FROM devices WHERE token_hash = ?')
    .bind(tokenHash)
    .first<{device_id: string; device_name: string; last_seen_at: string | null; revoked_at: string | null}>();

  if (!row || row.revoked_at) {
    return jsonResponse({error: '设备令牌无效或已被吊销，请重新配对。', code: 'TOKEN_REVOKED'}, 401);
  }

  // Throttle last_seen_at writes to at most once every 5 minutes to save D1 daily write quota;
  // swallow transient telemetry write failures so sync APIs never fail 500 over last_seen_at.
  const lastSeenMs = row.last_seen_at ? Date.parse(row.last_seen_at) : NaN;
  if (!Number.isFinite(lastSeenMs) || nowMs - lastSeenMs >= LAST_SEEN_THROTTLE_MS) {
    try {
      await db
        .prepare('UPDATE devices SET last_seen_at = ? WHERE device_id = ?')
        .bind(new Date(nowMs).toISOString(), row.device_id)
        .run();
    } catch {
      // Best-effort telemetry only
    }
  }

  return {
    deviceId: row.device_id,
    deviceName: row.device_name,
  };
}

export async function parseJsonBody<T>(request: Request): Promise<T | Response> {
  try {
    return (await request.json()) as T;
  } catch {
    return jsonResponse({error: '请求体不是有效的 JSON', code: 'BAD_JSON'}, 400);
  }
}
