import {formatD1ErrorResponse} from './_lib/auth';
import type {PagesContext} from './_lib/types';

const CORS_ALLOW_METHODS = 'GET, POST, PUT, HEAD, OPTIONS';
const CORS_ALLOW_HEADERS = 'Content-Type, X-Device-Token';
const CORS_EXPOSE_HEADERS = 'X-Blob-Chunks';

function parseAllowedOrigins(raw?: string): Set<string> {
  const set = new Set<string>();
  if (!raw) return set;
  for (const part of raw.split(',')) {
    const trimmed = part.trim().replace(/\/+$/, '');
    if (trimmed) set.add(trimmed);
  }
  return set;
}

function resolveAllowedOrigin(request: Request, rawAllowed?: string): {origin: string | null; allowed: boolean} {
  const origin = request.headers.get('Origin')?.trim() ?? null;
  if (!origin) return {origin: null, allowed: true};

  // Same-origin requests are always allowed
  try {
    const reqOrigin = new URL(request.url).origin;
    if (origin === reqOrigin) return {origin, allowed: true};
  } catch {
    // Ignore malformed URL
  }

  const allowedSet = parseAllowedOrigins(rawAllowed);
  return {origin, allowed: allowedSet.has(origin)};
}

function appendCorsHeaders(headers: Headers, origin: string): void {
  headers.set('Access-Control-Allow-Origin', origin);
  headers.set('Access-Control-Allow-Methods', CORS_ALLOW_METHODS);
  headers.set('Access-Control-Allow-Headers', CORS_ALLOW_HEADERS);
  headers.set('Access-Control-Expose-Headers', CORS_EXPOSE_HEADERS);
  headers.set('Access-Control-Max-Age', '86400');
  const existingVary = headers.get('Vary');
  if (!existingVary) {
    headers.set('Vary', 'Origin');
  } else if (!existingVary.toLowerCase().includes('origin')) {
    headers.set('Vary', `${existingVary}, Origin`);
  }
}

export async function onRequest(context: PagesContext): Promise<Response> {
  const {origin, allowed} = resolveAllowedOrigin(context.request, context.env.ALLOWED_ORIGINS);

  if (context.request.method.toUpperCase() === 'OPTIONS') {
    if (origin && !allowed) {
      return new Response(JSON.stringify({error: '跨源访问未授权，请在 ALLOWED_ORIGINS 中配置该来源。', code: 'CORS_FORBIDDEN'}), {
        status: 403,
        headers: {'Content-Type': 'application/json; charset=utf-8', Vary: 'Origin'},
      });
    }
    const headers = new Headers({'Cache-Control': 'no-store'});
    if (origin) appendCorsHeaders(headers, origin);
    return new Response(null, {status: 204, headers});
  }

  let response: Response;
  try {
    response = context.next ? await context.next() : new Response(null, {status: 404});
  } catch (err) {
    response = formatD1ErrorResponse(err, '云端同步服务端异常');
  }
  if (!origin || !allowed) {
    return response;
  }

  const headers = new Headers(response.headers);
  appendCorsHeaders(headers, origin);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
