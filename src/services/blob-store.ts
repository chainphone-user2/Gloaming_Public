import type {Repository,StoredBlob} from '../data/repository';
import type {Character,Persona,RecordEntity,Session} from '../core/models';
import type {Appearance} from '../theme';

export const BLOB_URI_PREFIX = 'blob://sha256/';
const DATA_IMAGE_RE = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/;

const displayCache = new Map<string, string>();
const inFlight = new Map<string, Promise<string | undefined>>();

export function isBlobUri(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(BLOB_URI_PREFIX) && value.length > BLOB_URI_PREFIX.length;
}

export function blobHashFromUri(uri: string): string | null {
  if (!isBlobUri(uri)) return null;
  const hash = uri.slice(BLOB_URI_PREFIX.length).trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hash) ? hash : null;
}

export function isDataImageUri(value: unknown): value is string {
  return typeof value === 'string' && DATA_IMAGE_RE.test(value);
}

export function decodeDataImageUrl(dataUrl: string): {mimeType: string; bytes: Uint8Array} | null {
  const match = DATA_IMAGE_RE.exec(dataUrl);
  if (!match) return null;
  const mimeType = match[1];
  const base64 = match[2].replace(/\s+/g, '');
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return {mimeType, bytes};
}

export function encodeBytesToDataUrl(mimeType: string, bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return `data:${mimeType};base64,${btoa(binary)}`;
}

const SHA256_K = new Uint32Array([
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2,
]);

function sha256FallbackHex(data: Uint8Array): string {
  const len = data.length;
  const bitLen = len * 8;
  const paddedLen = (((len + 9) + 63) >> 6) << 6;
  const buf = new Uint8Array(paddedLen);
  buf.set(data);
  buf[len] = 0x80;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  const h = new Uint32Array([0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i-15] >>> 7) | (w[i-15] << 25)) ^ ((w[i-15] >>> 18) | (w[i-15] << 14)) ^ (w[i-15] >>> 3);
      const s1 = ((w[i-2] >>> 17) | (w[i-2] << 15)) ^ ((w[i-2] >>> 19) | (w[i-2] << 13)) ^ (w[i-2] >>> 10);
      w[i] = (w[i-16] + s0 + w[i-7] + s1) >>> 0;
    }
    let [a,b,c,d,e,f,g,hh] = h;
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const t1 = (hh + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const t2 = (S0 + maj) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]+a)>>>0; h[1] = (h[1]+b)>>>0; h[2] = (h[2]+c)>>>0; h[3] = (h[3]+d)>>>0;
    h[4] = (h[4]+e)>>>0; h[5] = (h[5]+f)>>>0; h[6] = (h[6]+g)>>>0; h[7] = (h[7]+hh)>>>0;
  }
  return Array.from(h, v => v.toString(16).padStart(8, '0')).join('');
}

export async function computeSha256Hex(bytes: Uint8Array): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    const digest = await crypto.subtle.digest('SHA-256', copy.buffer);
    return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
  }
  return sha256FallbackHex(bytes);
}

function createDisplayUrl(entry: StoredBlob): string {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function' && typeof Blob !== 'undefined') {
    const copy = new Uint8Array(entry.bytes.byteLength);
    copy.set(entry.bytes);
    return URL.createObjectURL(new Blob([copy], {type: entry.mimeType}));
  }
  return encodeBytesToDataUrl(entry.mimeType, entry.bytes);
}

export async function storeDataUrlAsBlob(repository: Repository, dataUrl: string): Promise<string> {
  const decoded = decodeDataImageUrl(dataUrl);
  if (!decoded) return dataUrl;
  const hash = await computeSha256Hex(decoded.bytes);
  const uri = BLOB_URI_PREFIX + hash;
  const entry: StoredBlob = {
    hash,
    mimeType: decoded.mimeType,
    bytes: decoded.bytes,
    size: decoded.bytes.byteLength,
    createdAt: new Date(repository.nowMs()).toISOString(),
  };
  if (!(await repository.touchBlob(hash))) {
    await repository.putBlob(entry);
  }
  if (!displayCache.has(uri)) {
    displayCache.set(uri, createDisplayUrl(entry));
  }
  return uri;
}

export function getDisplayMediaUrl(uri: string | undefined): string | undefined {
  if (!uri) return undefined;
  if (!isBlobUri(uri)) return uri;
  return displayCache.get(uri);
}

export async function resolveBlobUrl(repository: Repository, uri: string): Promise<string | undefined> {
  if (!isBlobUri(uri)) return uri;
  const cached = displayCache.get(uri);
  if (cached) return cached;
  const existing = inFlight.get(uri);
  if (existing) return existing;
  const hash = blobHashFromUri(uri);
  if (!hash) return undefined;
  const task = repository
    .getBlob(hash)
    .then(entry => {
      if (!entry) return undefined;
      const url = createDisplayUrl(entry);
      displayCache.set(uri, url);
      return url;
    })
    .finally(() => {
      inFlight.delete(uri);
    });
  inFlight.set(uri, task);
  return task;
}

export async function resolveBlobToDataUrl(repository: Repository, uri: string | undefined): Promise<string | undefined> {
  if (!uri) return undefined;
  if (!isBlobUri(uri)) return uri;
  const hash = blobHashFromUri(uri);
  if (!hash) return undefined;
  const entry = await repository.getBlob(hash);
  if (!entry) return undefined;
  return encodeBytesToDataUrl(entry.mimeType, entry.bytes);
}

export async function preloadMediaUrls(repository: Repository, uris: Iterable<string | undefined>): Promise<boolean> {
  const targets = [...new Set([...uris].filter((u): u is string => isBlobUri(u) && !displayCache.has(u)))];
  if (!targets.length) return false;
  const loaded = await Promise.all(targets.map(uri => resolveBlobUrl(repository, uri)));
  return loaded.some(Boolean);
}

export function revokeBlobDisplayUrls(hashes: Iterable<string>): number {
  let revoked = 0;
  for (const hash of hashes) {
    const uri = BLOB_URI_PREFIX + hash;
    const cached = displayCache.get(uri);
    if (cached) {
      if (cached.startsWith('blob:') && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        try { URL.revokeObjectURL(cached); } catch {}
      }
      displayCache.delete(uri);
      revoked++;
    }
    inFlight.delete(uri);
  }
  return revoked;
}

export function collectMediaUris(records: readonly RecordEntity[], appearance?: Appearance): string[] {
  const result: string[] = [];
  for (const record of records) {
    if (record.deletedAt) continue;
    if (record.kind === 'character' && record.avatar) result.push(record.avatar);
    else if (record.kind === 'persona' && record.avatar) result.push(record.avatar);
    else if (record.kind === 'session' && record.userAvatar) result.push(record.userAvatar);
  }
  if (appearance?.background) result.push(appearance.background);
  return result;
}

export function collectReferencedBlobHashes(
  records: readonly RecordEntity[],
  appearance?: Appearance,
  extraRecords: readonly RecordEntity[] = [],
): Set<string> {
  const hashes = new Set<string>();
  const addUri = (uri: string | undefined) => {
    const hash = uri ? blobHashFromUri(uri) : null;
    if (hash) hashes.add(hash);
  };
  for (const uri of collectMediaUris(records, appearance)) addUri(uri);
  for (const record of extraRecords) {
    if (!record || record.deletedAt) continue;
    if (record.kind === 'character' && record.avatar) addUri(record.avatar);
    else if (record.kind === 'persona' && record.avatar) addUri(record.avatar);
    else if (record.kind === 'session' && record.userAvatar) addUri(record.userAvatar);
  }
  return hashes;
}

export async function migrateInlineMediaToBlobs(repository: Repository): Promise<{migratedRecords: number; migratedBlobs: number}> {
  const records = await repository.list();
  const updates: RecordEntity[] = [];
  const hashes = new Set<string>();

  for (const record of records) {
    if (record.deletedAt) continue;
    if (record.kind === 'character' && isDataImageUri(record.avatar)) {
      const uri = await storeDataUrlAsBlob(repository, record.avatar);
      if (uri !== record.avatar) {
        const hash = blobHashFromUri(uri);
        if (hash) hashes.add(hash);
        updates.push({...record, avatar: uri} as Character);
      }
    } else if (record.kind === 'persona' && isDataImageUri(record.avatar)) {
      const uri = await storeDataUrlAsBlob(repository, record.avatar);
      if (uri !== record.avatar) {
        const hash = blobHashFromUri(uri);
        if (hash) hashes.add(hash);
        updates.push({...record, avatar: uri} as Persona);
      }
    } else if (record.kind === 'session' && isDataImageUri(record.userAvatar)) {
      const uri = await storeDataUrlAsBlob(repository, record.userAvatar);
      if (uri !== record.userAvatar) {
        const hash = blobHashFromUri(uri);
        if (hash) hashes.add(hash);
        updates.push({...record, userAvatar: uri} as Session);
      }
    }
  }

  if (updates.length) {
    await repository.putMany(updates);
  }

  const appearance = await repository.setting<Appearance>('uiSettings');
  if (appearance && isDataImageUri(appearance.background)) {
    const uri = await storeDataUrlAsBlob(repository, appearance.background);
    if (uri !== appearance.background) {
      const hash = blobHashFromUri(uri);
      if (hash) hashes.add(hash);
      await repository.setSetting('uiSettings', {...appearance, background: uri});
    }
  }

  return {migratedRecords: updates.length, migratedBlobs: hashes.size};
}
