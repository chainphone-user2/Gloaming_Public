import {authenticateDevice, jsonResponse, parseJsonBody} from './_lib/auth';
import type {PagesContext} from './_lib/types';

interface RevokeRequest {
  deviceId?: string;
}

export async function onRequestPost(context: PagesContext): Promise<Response> {
  const auth = await authenticateDevice(context.env.SYNC_DB, context.request);
  if (auth instanceof Response) return auth;

  const body = await parseJsonBody<RevokeRequest>(context.request);
  if (body instanceof Response) return body;

  const targetId = typeof body.deviceId === 'string' && body.deviceId.trim()
    ? body.deviceId.trim()
    : auth.deviceId;

  const now = new Date().toISOString();
  const result = await context.env.SYNC_DB.prepare(
    'UPDATE devices SET revoked_at = ? WHERE device_id = ? AND revoked_at IS NULL'
  )
    .bind(now, targetId)
    .run();

  return jsonResponse({
    revoked: result.meta.changes > 0,
    deviceId: targetId,
    revokedAt: now,
  });
}
