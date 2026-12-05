import {jsonResponse, parseJsonBody, randomTokenHex, sha256Hex, timingSafeEqual} from './_lib/auth';
import type {PagesContext} from './_lib/types';

interface PairRequest {
  masterKey?: string;
  deviceId?: string;
  deviceName?: string;
}

const PAIR_FAIL_WINDOW_MS = 5 * 60 * 1000;
const PAIR_MAX_FAILS = 10;
const pairFailureBuckets = new Map<string, number[]>();

function clientIp(request: Request): string {
  const cfIp = request.headers.get('CF-Connecting-IP')?.trim();
  if (cfIp) return cfIp;
  const xff = request.headers.get('X-Forwarded-For')?.split(',')[0]?.trim();
  return xff || 'unknown';
}

function checkRateLimit(ip: string, nowMs: number): number | null {
  const entries = (pairFailureBuckets.get(ip) ?? []).filter(ts => nowMs - ts < PAIR_FAIL_WINDOW_MS);
  if (entries.length) pairFailureBuckets.set(ip, entries);
  else pairFailureBuckets.delete(ip);
  if (entries.length >= PAIR_MAX_FAILS) {
    const retryAfterSec = Math.max(1, Math.ceil((PAIR_FAIL_WINDOW_MS - (nowMs - entries[0])) / 1000));
    return retryAfterSec;
  }
  return null;
}

function recordPairFailure(ip: string, nowMs: number) {
  const entries = (pairFailureBuckets.get(ip) ?? []).filter(ts => nowMs - ts < PAIR_FAIL_WINDOW_MS);
  entries.push(nowMs);
  pairFailureBuckets.set(ip, entries);
  if (pairFailureBuckets.size > 1000) {
    for (const [k, v] of pairFailureBuckets) {
      if (!v.some(ts => nowMs - ts < PAIR_FAIL_WINDOW_MS)) pairFailureBuckets.delete(k);
    }
  }
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const ip = clientIp(context.request);
  const nowMs = Date.now();
  const retryAfter = checkRateLimit(ip, nowMs);
  if (retryAfter !== null) {
    return jsonResponse(
      {error: `配对尝试过于频繁，请 ${retryAfter} 秒后重试。`, code: 'RATE_LIMITED', retryAfter},
      429
    );
  }

  const configuredKey = context.env.MASTER_SYNC_KEY?.trim();
  if (!configuredKey || configuredKey.length < 16) {
    return jsonResponse(
      {error: '服务端尚未配置有效的 MASTER_SYNC_KEY（至少 16 位），请在 Cloudflare Pages 环境变量中设置强密码。', code: 'SERVER_NOT_CONFIGURED'},
      503
    );
  }

  const body = await parseJsonBody<PairRequest>(context.request);
  if (body instanceof Response) return body;

  const masterKey = typeof body.masterKey === 'string' ? body.masterKey.trim() : '';
  const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
  const deviceName = typeof body.deviceName === 'string' && body.deviceName.trim()
    ? body.deviceName.trim().slice(0, 64)
    : '未命名设备';

  if (!masterKey || !timingSafeEqual(masterKey, configuredKey)) {
    recordPairFailure(ip, nowMs);
    return jsonResponse({error: '配对主密码（MASTER_SYNC_KEY）不正确。', code: 'INVALID_MASTER_KEY'}, 403);
  }
  pairFailureBuckets.delete(ip);
  if (!deviceId || deviceId.length > 128) {
    return jsonResponse({error: '设备 ID 无效。', code: 'INVALID_DEVICE_ID'}, 400);
  }

  const deviceToken = randomTokenHex(32);
  const tokenHash = await sha256Hex(deviceToken);
  const now = new Date().toISOString();

  await context.env.SYNC_DB.prepare(
    `INSERT INTO devices (device_id, device_name, token_hash, created_at, last_seen_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, NULL)
     ON CONFLICT(device_id) DO UPDATE SET
       device_name = excluded.device_name,
       token_hash = excluded.token_hash,
       last_seen_at = excluded.last_seen_at,
       revoked_at = NULL`
  )
    .bind(deviceId, deviceName, tokenHash, now, now)
    .run();

  const meta = await context.env.SYNC_DB.prepare(
    'SELECT current_rev, e2ee_salt, e2ee_check FROM sync_meta WHERE id = 1'
  ).first<{current_rev: number; e2ee_salt: string | null; e2ee_check: string | null}>();

  return jsonResponse({
    deviceId,
    deviceName,
    deviceToken,
    meta: {
      currentRev: Number(meta?.current_rev ?? 0),
      e2eeSalt: meta?.e2ee_salt ?? null,
      e2eeCheck: meta?.e2ee_check ?? null,
    },
  });
}
