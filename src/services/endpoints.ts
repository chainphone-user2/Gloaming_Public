export const SYNC_BASE_URL_KEY = 'narrative-workbench.syncBaseUrl';
export const CLOUD_SYNC_BASE_URL_KEY = 'narrative-workbench.cloudSyncBaseUrl';
export const API_PROXY_BASE_URL_KEY = 'narrative-workbench.apiProxyBaseUrl';
export const DEFAULT_DEVICE_TOKEN_KEY = 'narrative-workbench.deviceToken';
export const CLOUD_DEVICE_TOKEN_KEY = 'narrative-workbench.cloudDeviceToken';

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6_ULA_RE = /^\[f[cd][0-9a-f]{2}:[0-9a-f:]+\]$/i;

export function isPrivateHost(rawHostname: string): boolean {
  const host = rawHostname.trim().toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
  if (IPV6_ULA_RE.test(host)) return true;
  const m = IPV4_RE.exec(host);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10 || a === 127) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  return false;
}

export function deviceTokenStorageKey(syncBaseUrl = readSyncBaseUrl()): string {
  const base = syncBaseUrl ? normalizeEndpointBase(syncBaseUrl) : '';
  return base ? `${DEFAULT_DEVICE_TOKEN_KEY}:${base}` : DEFAULT_DEVICE_TOKEN_KEY;
}

export function readDeviceToken(syncBaseUrl = readSyncBaseUrl()): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(deviceTokenStorageKey(syncBaseUrl)) ?? '';
  } catch {
    return '';
  }
}

export function writeDeviceToken(token: string, syncBaseUrl = readSyncBaseUrl()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(deviceTokenStorageKey(syncBaseUrl), token);
  } catch {
    // Ignore storage write errors.
  }
}

export function removeDeviceToken(syncBaseUrl = readSyncBaseUrl()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(deviceTokenStorageKey(syncBaseUrl));
  } catch {
    // Ignore storage write errors.
  }
}

export function normalizeCloudSyncBaseUrl(raw: string): string {
  const normalized = normalizeEndpointBase(raw);
  if (!normalized) return '';
  const url = new URL(normalized);
  const isLocalDev = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !isLocalDev) {
    throw Error('云端同步地址必须使用 HTTPS（本地调试仅允许 localhost / 127.0.0.1），或留空使用当前同源站点。');
  }
  return normalized;
}

export function readCloudSyncBaseUrl(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(CLOUD_SYNC_BASE_URL_KEY) ?? '';
    return raw ? normalizeCloudSyncBaseUrl(raw) : '';
  } catch {
    return '';
  }
}

export function writeCloudSyncBaseUrl(raw: string): string {
  const normalized = normalizeCloudSyncBaseUrl(raw);
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized) localStorage.setItem(CLOUD_SYNC_BASE_URL_KEY, normalized);
      else localStorage.removeItem(CLOUD_SYNC_BASE_URL_KEY);
    }
  } catch {
    // Ignore storage write errors.
  }
  return normalized;
}

export function cloudDeviceTokenStorageKey(cloudBaseUrl = readCloudSyncBaseUrl()): string {
  const base = cloudBaseUrl ? normalizeCloudSyncBaseUrl(cloudBaseUrl) : '';
  return base ? `${CLOUD_DEVICE_TOKEN_KEY}:${base}` : CLOUD_DEVICE_TOKEN_KEY;
}

export function readCloudDeviceToken(cloudBaseUrl = readCloudSyncBaseUrl()): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    return localStorage.getItem(cloudDeviceTokenStorageKey(cloudBaseUrl)) ?? '';
  } catch {
    return '';
  }
}

export function writeCloudDeviceToken(token: string, cloudBaseUrl = readCloudSyncBaseUrl()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(cloudDeviceTokenStorageKey(cloudBaseUrl), token);
  } catch {
    // Ignore storage write errors.
  }
}

export function removeCloudDeviceToken(cloudBaseUrl = readCloudSyncBaseUrl()): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(cloudDeviceTokenStorageKey(cloudBaseUrl));
  } catch {
    // Ignore storage write errors.
  }
}

export function normalizeEndpointBase(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const url = new URL(trimmed);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw Error('请填写不含账号、参数或片段的 HTTP/HTTPS 服务地址（或留空使用当前站点）。');
  }
  return url.origin + url.pathname.replace(/\/+$/, '');
}

export function readSyncBaseUrl(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(SYNC_BASE_URL_KEY) ?? '';
    return raw ? normalizeEndpointBase(raw) : '';
  } catch {
    return '';
  }
}

export function writeSyncBaseUrl(raw: string): string {
  const normalized = normalizeEndpointBase(raw);
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized) localStorage.setItem(SYNC_BASE_URL_KEY, normalized);
      else localStorage.removeItem(SYNC_BASE_URL_KEY);
    }
  } catch {
    // Ignore storage write errors.
  }
  return normalized;
}

export function readApiProxyBaseUrl(): string {
  try {
    if (typeof localStorage === 'undefined') return '';
    const raw = localStorage.getItem(API_PROXY_BASE_URL_KEY) ?? '';
    return raw ? normalizeEndpointBase(raw) : '';
  } catch {
    return '';
  }
}

export function writeApiProxyBaseUrl(raw: string): string {
  const normalized = normalizeEndpointBase(raw);
  try {
    if (typeof localStorage !== 'undefined') {
      if (normalized) localStorage.setItem(API_PROXY_BASE_URL_KEY, normalized);
      else localStorage.removeItem(API_PROXY_BASE_URL_KEY);
    }
  } catch {
    // Ignore storage write errors.
  }
  return normalized;
}

export function resolveSyncUrl(path: string, baseOverride?: string): string {
  const normalizedPath = path.startsWith('/') ? path : '/' + path;
  const base = baseOverride !== undefined ? normalizeEndpointBase(baseOverride) : readSyncBaseUrl();
  return base ? base + normalizedPath : normalizedPath;
}

export function resolveProxyUrl(path: string, baseOverride?: string): string {
  const normalizedPath = path.startsWith('/') ? path : '/' + path;
  const base = baseOverride !== undefined ? normalizeEndpointBase(baseOverride) : readApiProxyBaseUrl();
  return base ? base + normalizedPath : normalizedPath;
}

export function isSyncTargetAllowed(
  syncBaseUrl: string,
  currentLocation?: {protocol: string; hostname: string}
): boolean {
  if (syncBaseUrl) {
    try {
      const url = new URL(syncBaseUrl);
      if (url.protocol === 'https:') return true;
      return isPrivateHost(url.hostname);
    } catch {
      return false;
    }
  }
  if (!currentLocation) return true;
  if (currentLocation.protocol === 'https:') return true;
  return isPrivateHost(currentLocation.hostname);
}
