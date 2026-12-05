/**
 * M4.2 Frontend End-to-End Encryption (E2EE) using Web Crypto API.
 *
 * Security invariants:
 * - Uses PBKDF2-SHA256 (210,000 iterations) -> AES-256-GCM.
 * - MASTER_SYNC_KEY (server auth) and E2EE passphrase (client crypto) MUST be distinct.
 * - Every encryption uses a fresh 96-bit random IV and optional AAD (e.g. entity_id / blob hash)
 *   to prevent ciphertext swapping across records.
 * - Supports exporting/importing a 256-bit Recovery Key (`NWK1-...`) so users can recover access
 *   even if they forget their passphrase.
 */

const ENVELOPE_VERSION = 'v1';
const RECOVERY_KEY_PREFIX = 'NWK1';
const E2EE_CANARY_PLAINTEXT = 'narrative-workbench-e2ee-canary-v1';
const E2EE_CANARY_AAD = 'sync_meta:e2ee_check';
export const DEFAULT_PBKDF2_ITERATIONS = 210_000;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function requireSubtle(): SubtleCrypto {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) {
    throw new Error('端到端加密需要安全上下文（HTTPS 或 localhost），请通过 https:// 域名访问。');
  }
  return subtle;
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== 'undefined') {
    return Buffer.from(bytes).toString('base64');
  }
  const chunks: string[] = [];
  const chunkSize = 0x4000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(i, i + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function base64ToBytes(b64: string): Uint8Array {
  if (typeof Buffer !== 'undefined') {
    return new Uint8Array(Buffer.from(b64, 'base64'));
  }
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) hex += bytes[i].toString(16).padStart(2, '0');
  return hex;
}

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new Error('恢复密钥格式无效');
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

/**
 * Enforce Pitfall #5: MASTER_SYNC_KEY (sent to server for device pairing) must NEVER match
 * the user's E2EE passphrase (stays strictly on client).
 */
export function assertDistinctKeys(masterSyncKey: string, e2eePassphrase: string): void {
  const m = masterSyncKey.trim();
  const e = e2eePassphrase.trim();
  if (e.length < 8) {
    throw new Error('端到端加密口令至少需要 8 个字符。');
  }
  if (m && m === e) {
    throw new Error('为了安全隔离，端到端加密口令不能与服务端配对主密码（MASTER_SYNC_KEY）相同。');
  }
}

export function generateE2eeSalt(): string {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  return bytesToBase64(salt);
}

export interface DerivedE2eeBundle {
  key: CryptoKey;
  recoveryKey: string;
}

/**
 * Derive an AES-256-GCM key from user passphrase + server-stored random salt.
 * Returns both the CryptoKey and a human-storable Recovery Key (`NWK1-...`).
 */
export async function deriveE2eeKey(
  passphrase: string,
  saltB64: string,
  iterations = DEFAULT_PBKDF2_ITERATIONS
): Promise<DerivedE2eeBundle> {
  const subtle = requireSubtle();
  const trimmed = passphrase.trim();
  if (trimmed.length < 8) {
    throw new Error('端到端加密口令至少需要 8 个字符。');
  }
  const salt = base64ToBytes(saltB64);
  if (salt.length < 16) {
    throw new Error('加密盐值无效');
  }
  const baseKey = await subtle.importKey(
    'raw',
    toArrayBuffer(textEncoder.encode(trimmed)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const rawBits = await subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: toArrayBuffer(salt),
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    256
  );
  const rawBytes = new Uint8Array(rawBits);
  const key = await subtle.importKey(
    'raw',
    rawBits,
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt', 'decrypt']
  );
  return {
    key,
    recoveryKey: formatRecoveryKey(rawBytes),
  };
}

export function formatRecoveryKey(rawKeyBytes: Uint8Array): string {
  if (rawKeyBytes.length !== 32) {
    throw new Error('恢复密钥长度必须为 32 字节');
  }
  const hex = bytesToHex(rawKeyBytes).toUpperCase();
  const groups = hex.match(/.{1,8}/g) ?? [];
  return `${RECOVERY_KEY_PREFIX}-${groups.join('-')}`;
}

export async function importRecoveryKey(recoveryKey: string): Promise<CryptoKey> {
  const subtle = requireSubtle();
  const normalized = recoveryKey.trim().toUpperCase().replace(/\s+/g, '');
  if (!normalized.startsWith(RECOVERY_KEY_PREFIX + '-')) {
    throw new Error('恢复密钥格式无效，应以 NWK1- 开头。');
  }
  const hex = normalized.slice(RECOVERY_KEY_PREFIX.length + 1).replace(/-/g, '');
  const rawBytes = hexToBytes(hex);
  if (rawBytes.length !== 32) {
    throw new Error('恢复密钥长度无效。');
  }
  return subtle.importKey(
    'raw',
    toArrayBuffer(rawBytes),
    {name: 'AES-GCM', length: 256},
    false,
    ['encrypt', 'decrypt']
  );
}

export async function encryptBytes(
  key: CryptoKey,
  plaintext: Uint8Array,
  aad?: string
): Promise<string> {
  const subtle = requireSubtle();
  const iv = new Uint8Array(12);
  globalThis.crypto.getRandomValues(iv);
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv: toArrayBuffer(iv),
    ...(aad !== undefined ? {additionalData: toArrayBuffer(textEncoder.encode(aad))} : {}),
  };
  const encrypted = await subtle.encrypt(params, key, toArrayBuffer(plaintext));
  return `${ENVELOPE_VERSION}:${bytesToBase64(iv)}:${bytesToBase64(new Uint8Array(encrypted))}`;
}

export async function decryptBytes(
  key: CryptoKey,
  envelope: string,
  aad?: string
): Promise<Uint8Array> {
  const subtle = requireSubtle();
  const parts = envelope.split(':');
  if (parts.length !== 3 || parts[0] !== ENVELOPE_VERSION) {
    throw new Error('密文格式不受支持或已损坏');
  }
  const iv = base64ToBytes(parts[1]);
  const ciphertext = base64ToBytes(parts[2]);
  if (iv.length !== 12 || ciphertext.length < 16) {
    throw new Error('密文头或认证标签长度无效');
  }
  const params: AesGcmParams = {
    name: 'AES-GCM',
    iv: toArrayBuffer(iv),
    ...(aad !== undefined ? {additionalData: toArrayBuffer(textEncoder.encode(aad))} : {}),
  };
  try {
    const decrypted = await subtle.decrypt(params, key, toArrayBuffer(ciphertext));
    return new Uint8Array(decrypted);
  } catch {
    throw new Error('密文解密失败：端到端加密口令不正确或数据已被篡改。');
  }
}

const GZIP_MAGIC_0 = 0x1f;
const GZIP_MAGIC_1 = 0x8b;
const GZIP_COMPRESS_THRESHOLD_BYTES = 4096;

async function gzipCompress(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  try {
    const stream = new CompressionStream('gzip');
    const writer = stream.writable.getWriter();
    const chunk = new Uint8Array(bytes.byteLength);
    chunk.set(bytes);
    const [buf] = await Promise.all([
      new Response(stream.readable).arrayBuffer(),
      (async () => {
        await writer.write(chunk);
        await writer.close();
      })(),
    ]);
    const out = new Uint8Array(buf);
    return out.byteLength > 0 && out.byteLength < bytes.byteLength ? out : null;
  } catch {
    return null;
  }
}

async function gzipDecompress(bytes: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('当前浏览器不支持解压云端压缩密文，请升级浏览器版本。');
  }
  const stream = new DecompressionStream('gzip');
  const writer = stream.writable.getWriter();
  const chunk = new Uint8Array(bytes.byteLength);
  chunk.set(bytes);
  const [buf] = await Promise.all([
    new Response(stream.readable).arrayBuffer(),
    (async () => {
      await writer.write(chunk);
      await writer.close();
    })(),
  ]);
  return new Uint8Array(buf);
}

export async function encodeCompressedJsonBytes<T>(value: T): Promise<Uint8Array> {
  const payload = textEncoder.encode(JSON.stringify(value));
  const compressed = payload.byteLength >= GZIP_COMPRESS_THRESHOLD_BYTES ? await gzipCompress(payload) : null;
  return compressed ?? payload;
}

export async function decodeCompressedJsonBytes<T>(rawBytes: Uint8Array): Promise<T> {
  const bytes =
    rawBytes.byteLength >= 2 && rawBytes[0] === GZIP_MAGIC_0 && rawBytes[1] === GZIP_MAGIC_1
      ? await gzipDecompress(rawBytes)
      : rawBytes;
  return JSON.parse(textDecoder.decode(bytes)) as T;
}

export async function encryptJson<T>(key: CryptoKey, value: T, aad?: string): Promise<string> {
  return encryptBytes(key, await encodeCompressedJsonBytes(value), aad);
}

export async function decryptJson<T>(key: CryptoKey, envelope: string, aad?: string): Promise<T> {
  return decodeCompressedJsonBytes<T>(await decryptBytes(key, envelope, aad));
}

/**
 * Create an authenticated canary ciphertext stored in `sync_meta.e2ee_check` so new devices
 * can immediately verify the user entered the right E2EE passphrase before syncing.
 */
export async function createE2eeCheck(key: CryptoKey): Promise<string> {
  return encryptBytes(key, textEncoder.encode(E2EE_CANARY_PLAINTEXT), E2EE_CANARY_AAD);
}

export async function verifyE2eeCheck(key: CryptoKey, checkEnvelope: string): Promise<boolean> {
  try {
    const bytes = await decryptBytes(key, checkEnvelope, E2EE_CANARY_AAD);
    return textDecoder.decode(bytes) === E2EE_CANARY_PLAINTEXT;
  } catch {
    return false;
  }
}
