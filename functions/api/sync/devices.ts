import {authenticateDevice, jsonResponse} from './_lib/auth';
import type {PagesContext} from './_lib/types';

export async function onRequestGet(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const rows = await context.env.SYNC_DB.prepare(
    'SELECT device_id, device_name, created_at, last_seen_at, revoked_at FROM devices ORDER BY last_seen_at DESC'
  ).all<{
    device_id: string;
    device_name: string;
    created_at: string;
    last_seen_at: string;
    revoked_at: string | null;
  }>();

  return jsonResponse({
    currentDeviceId: auth.deviceId,
    devices: rows.results.map(r => ({
      deviceId: r.device_id,
      deviceName: r.device_name,
      createdAt: r.created_at,
      lastSeenAt: r.last_seen_at,
      revokedAt: r.revoked_at,
    })),
  });
}
