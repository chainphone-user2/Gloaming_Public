/**
 * M4.4 Frontend Cloudflare D1 E2EE Cloud Sync Engine.
 *
 * Enforces all 5 cloud-sync invariants:
 * 1. Single-record / single-message granularity (diffs by entityId -> revision).
 * 2. Monotonic server `rev` assigned atomically by `sync_meta`.
 * 3. Empty-DB Pull-only hydration (cannot push until initial full pull finishes)
 *    + `base_rev` optimistic locking (409 triggers pull-merge-retry).
 * 4. Encrypted blob separation (`blob://sha256/<hash>` synced via `/api/sync/blobs/:hash` with HEAD dedup).
 * 5. Strict separation between `MASTER_SYNC_KEY` (pairing auth) and E2EE passphrase (client-only key).
 */

import {newId} from '../core/id';
import type {RecordEntity} from '../core/models';
import type {Repository} from '../data/repository';
import {registerLogSecret} from './app-log';
import {compactRecordSources} from './storage-compaction';
import {blobHashFromUri, computeSha256Hex, isDataImageUri, storeDataUrlAsBlob} from './blob-store';
import {
  assertDistinctKeys,
  createE2eeCheck,
  decodeCompressedJsonBytes,
  decryptBytes,
  decryptJson,
  deriveE2eeKey,
  encodeCompressedJsonBytes,
  encryptBytes,
  encryptJson,
  generateE2eeSalt,
  importRecoveryKey,
  verifyE2eeCheck,
} from './cloud-crypto';
import {
  normalizeCloudSyncBaseUrl,
  readCloudDeviceToken,
  readCloudSyncBaseUrl,
  removeCloudDeviceToken,
  writeCloudDeviceToken,
} from './endpoints';

export const CLOUD_SYNC_MODE_KEY = 'narrative-workbench.syncMode';
export type SyncTransportMode = 'lan' | 'cloud';

export function readSyncTransportMode(): SyncTransportMode {
  try {
    if (typeof localStorage === 'undefined') return 'cloud';
    return localStorage.getItem(CLOUD_SYNC_MODE_KEY) === 'lan' ? 'lan' : 'cloud';
  } catch {
    return 'cloud';
  }
}

export function writeSyncTransportMode(mode: SyncTransportMode): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(CLOUD_SYNC_MODE_KEY, mode);
    }
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('auto-sync-settings'));
    }
  } catch {
    // Ignore storage errors
  }
}

export interface CloudSyncState {
  lastRev: number;
  hydrated: boolean;
  e2eeSalt: string | null;
  e2eeCheck: string | null;
  pushedRevisions: Record<string, string>;
  syncedBlobHashes: Record<string, true>;
  payloadBlobHashes?: Record<string, string>;
  lastSyncedAt?: string;
}

export interface CloudConflictRecord {
  at: string;
  entityId: string;
  kind: RecordEntity['kind'];
  winner: 'local' | 'remote';
  localRecord: RecordEntity;
  remoteRecord: RecordEntity;
}

export interface CloudDeviceInfo {
  deviceId: string;
  deviceName: string;
  createdAt: string;
  lastSeenAt: string;
  revokedAt: string | null;
}

export interface CloudPairResult {
  deviceId: string;
  deviceName: string;
  deviceToken: string;
  meta: {
    currentRev: number;
    e2eeSalt: string | null;
    e2eeCheck: string | null;
  };
}

export interface CloudPullItem {
  entityId: string;
  kind: string;
  rev: number;
  revision: string;
  parentRevision: string | null;
  deleted: boolean;
  ciphertext: string;
  deviceId: string;
  updatedAt: string;
}

export interface CloudSyncRoundOptions {
  syncBaseUrl?: string;
  deviceToken?: string;
  e2eeKey: CryptoKey;
  /** Required only when initializing a brand-new empty cloud vault */
  e2eeInit?: {e2eeSalt: string; e2eeCheck: string};
  pullOnly?: boolean;
  fetchImpl?: typeof fetch;
  maxRetries?: number;
  /** Base delay (ms) for chunked payload transient retries (default 300ms) */
  chunkRetryDelayMs?: number;
}

export interface CloudSyncRoundResult {
  pulled: number;
  pushed: number;
  blobsUploaded: number;
  blobsDownloaded: number;
  blobsFailed: number;
  conflictsResolved: number;
  currentRev: number;
  hydrated: boolean;
}

function stateKeyFor(baseUrl: string): string {
  const normalized = baseUrl ? normalizeCloudSyncBaseUrl(baseUrl) : 'same-origin';
  return `cloudSyncState:${normalized}`;
}

function conflictsKeyFor(baseUrl: string): string {
  const normalized = baseUrl ? normalizeCloudSyncBaseUrl(baseUrl) : 'same-origin';
  return `cloudSyncConflicts:${normalized}`;
}

export async function readCloudSyncConflicts(repo: Repository, baseUrl: string): Promise<CloudConflictRecord[]> {
  const saved = await repo.setting<CloudConflictRecord[]>(conflictsKeyFor(baseUrl));
  return Array.isArray(saved) ? saved : [];
}

async function appendCloudSyncConflicts(
  repo: Repository,
  baseUrl: string,
  entries: CloudConflictRecord[]
): Promise<void> {
  if (!entries.length) return;
  const existing = await readCloudSyncConflicts(repo, baseUrl);
  const merged = [...existing, ...entries].slice(-100);
  await repo.setSetting(conflictsKeyFor(baseUrl), merged, false, true);
}

export async function readCloudSyncState(repo: Repository, baseUrl: string): Promise<CloudSyncState> {
  const saved = await repo.setting<Partial<CloudSyncState>>(stateKeyFor(baseUrl));
  return {
    lastRev: typeof saved?.lastRev === 'number' && Number.isInteger(saved.lastRev) ? saved.lastRev : 0,
    hydrated: Boolean(saved?.hydrated),
    e2eeSalt: typeof saved?.e2eeSalt === 'string' ? saved.e2eeSalt : null,
    e2eeCheck: typeof saved?.e2eeCheck === 'string' ? saved.e2eeCheck : null,
    pushedRevisions: saved?.pushedRevisions && typeof saved.pushedRevisions === 'object' ? {...saved.pushedRevisions} : {},
    syncedBlobHashes: saved?.syncedBlobHashes && typeof saved.syncedBlobHashes === 'object' ? {...saved.syncedBlobHashes} : {},
    payloadBlobHashes: saved?.payloadBlobHashes && typeof saved.payloadBlobHashes === 'object' ? {...saved.payloadBlobHashes} : {},
    lastSyncedAt: saved?.lastSyncedAt,
  };
}

async function writeCloudSyncState(repo: Repository, baseUrl: string, state: CloudSyncState): Promise<void> {
  await repo.setSetting(stateKeyFor(baseUrl), state, false, true);
}

function endpoint(baseUrl: string, path: string): string {
  const cleanBase = baseUrl ? normalizeCloudSyncBaseUrl(baseUrl) : '';
  return `${cleanBase}${path}`;
}

function extractBlobHashes(records: RecordEntity[]): string[] {
  const hashes = new Set<string>();
  for (const record of records) {
    if ((record.kind === 'character' || record.kind === 'persona') && record.avatar) {
      const h = blobHashFromUri(record.avatar);
      if (h) hashes.add(h);
    }
    if (record.kind === 'session' && record.userAvatar) {
      const h = blobHashFromUri(record.userAvatar);
      if (h) hashes.add(h);
    }
  }
  return [...hashes];
}

export async function pairCloudDevice(options: {
  repo: Repository;
  masterKey: string;
  deviceName?: string;
  syncBaseUrl?: string;
  fetchImpl?: typeof fetch;
}): Promise<CloudPairResult> {
  const baseUrl = options.syncBaseUrl !== undefined ? normalizeCloudSyncBaseUrl(options.syncBaseUrl) : readCloudSyncBaseUrl();
  const fetchFn = options.fetchImpl ?? fetch;
  const deviceId = await options.repo.deviceId();
  const deviceName = (options.deviceName?.trim() || (typeof navigator !== 'undefined' ? navigator.platform : 'Web')).slice(0, 64);
  registerLogSecret(options.masterKey.trim());

  const response = await fetchFn(endpoint(baseUrl, '/api/sync/pair'), {
    method: 'POST',
    headers: {'Content-Type': 'application/json'},
    body: JSON.stringify({
      masterKey: options.masterKey.trim(),
      deviceId,
      deviceName,
    }),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as {error?: string}).error ?? `云端配对失败（${response.status}）`);
  }
  const result = data as CloudPairResult;
  registerLogSecret(result.deviceToken);
  writeCloudDeviceToken(result.deviceToken, baseUrl);
  return result;
}

export async function unlockCloudE2ee(options: {
  passphrase?: string;
  recoveryKey?: string;
  masterKeyForCheck?: string;
  meta: {e2eeSalt: string | null; e2eeCheck: string | null};
  iterations?: number;
}): Promise<{
  key: CryptoKey;
  recoveryKey?: string;
  e2eeInit?: {e2eeSalt: string; e2eeCheck: string};
  isNewVault: boolean;
}> {
  const {meta} = options;
  if (options.passphrase) registerLogSecret(options.passphrase.trim());
  if (options.recoveryKey) registerLogSecret(options.recoveryKey.trim());
  if (options.masterKeyForCheck) registerLogSecret(options.masterKeyForCheck.trim());
  if (meta.e2eeSalt && meta.e2eeCheck) {
    let key: CryptoKey;
    let recoveryKey: string | undefined;
    if (options.recoveryKey?.trim()) {
      key = await importRecoveryKey(options.recoveryKey.trim());
      recoveryKey = options.recoveryKey.trim().toUpperCase();
    } else if (options.passphrase?.trim()) {
      const derived = await deriveE2eeKey(options.passphrase.trim(), meta.e2eeSalt, options.iterations);
      key = derived.key;
      recoveryKey = derived.recoveryKey;
      registerLogSecret(derived.recoveryKey);
    } else {
      throw new Error('请输入端到端加密口令或恢复密钥以解锁云端数据。');
    }
    const ok = await verifyE2eeCheck(key, meta.e2eeCheck);
    if (!ok) {
      throw new Error('端到端加密口令或恢复密钥不正确，请核对后重试。');
    }
    return {key, recoveryKey, isNewVault: false};
  }

  // Brand-new cloud vault: require non-empty masterKeyForCheck so page reload can never silently bypass dual-key check
  const masterKeyForCheck = options.masterKeyForCheck?.trim() ?? '';
  if (!masterKeyForCheck) {
    throw new Error('初始化全新云端保险库前，请重新输入服务端配对主密码（MASTER_SYNC_KEY）以校验双密钥隔离。');
  }
  const passphrase = options.passphrase?.trim() ?? '';
  assertDistinctKeys(masterKeyForCheck, passphrase);
  const e2eeSalt = generateE2eeSalt();
  const derived = await deriveE2eeKey(passphrase, e2eeSalt, options.iterations);
  registerLogSecret(derived.recoveryKey);
  const e2eeCheck = await createE2eeCheck(derived.key);
  return {
    key: derived.key,
    recoveryKey: derived.recoveryKey,
    e2eeInit: {e2eeSalt, e2eeCheck},
    isNewVault: true,
  };
}

export async function listCloudDevices(options: {
  syncBaseUrl?: string;
  deviceToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<{currentDeviceId: string; devices: CloudDeviceInfo[]}> {
  const baseUrl = options.syncBaseUrl !== undefined ? normalizeCloudSyncBaseUrl(options.syncBaseUrl) : readCloudSyncBaseUrl();
  const token = options.deviceToken ?? readCloudDeviceToken(baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  if (!token) throw new Error('当前设备尚未完成云端配对。');

  const response = await fetchFn(endpoint(baseUrl, '/api/sync/devices'), {
    method: 'GET',
    headers: {'X-Device-Token': token},
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as {error?: string}).error ?? `获取设备列表失败（${response.status}）`);
  }
  return data as {currentDeviceId: string; devices: CloudDeviceInfo[]};
}

export async function revokeCloudDevice(options: {
  deviceId?: string;
  isSelf?: boolean;
  syncBaseUrl?: string;
  deviceToken?: string;
  fetchImpl?: typeof fetch;
}): Promise<{revoked: boolean; deviceId: string}> {
  const baseUrl = options.syncBaseUrl !== undefined ? normalizeCloudSyncBaseUrl(options.syncBaseUrl) : readCloudSyncBaseUrl();
  const token = options.deviceToken ?? readCloudDeviceToken(baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  if (!token) throw new Error('当前设备尚未完成云端配对。');

  const response = await fetchFn(endpoint(baseUrl, '/api/sync/revoke'), {
    method: 'POST',
    headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
    body: JSON.stringify(options.deviceId ? {deviceId: options.deviceId} : {}),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error((data as {error?: string}).error ?? `吊销设备失败（${response.status}）`);
  }
  if (options.isSelf || !options.deviceId) {
    removeCloudDeviceToken(baseUrl);
  }
  return data as {revoked: boolean; deviceId: string};
}

export const BLOB_PLAIN_CHUNK_BYTES = 512 * 1024; // 512 KiB plaintext -> ~700 KB encrypted Base64 (< D1 2 MB limit)
export const RECORD_PAYLOAD_CHUNK_BYTES = 256 * 1024; // 256 KiB plaintext -> ~350 KB JSON for oversized records

function extractSettingBlobHashes(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
  const bg = (value as {background?: unknown}).background;
  if (typeof bg !== 'string') return [];
  const h = blobHashFromUri(bg);
  return h ? [h] : [];
}

export const SYNCED_SETTING_KEYS = [
  'presetLibrary',
  'preset',
  'promptPreset',
  'userGuideTags',
  'userPreferenceTags',
  'userCoreTemplates',
  'workshopLibrary',
  'workshopScratchpad',
  'workshopCharacterDraft',
  'modelConfig',
  'modelProfiles',
  'activeModelProfile',
  'globalRoleProfiles',
  'ragConfig',
  'memoryRetrievalPolicy',
  'uiSettings',
  'writingSettings',
  'writingModelConfig',
] as const;
export type SyncedSettingKey = (typeof SYNCED_SETTING_KEYS)[number];

interface CloudSettingEnvelope {
  id: string;
  kind: 'cloudSetting';
  settingKey: SyncedSettingKey;
  revision: string;
  updatedAt: string;
  value: unknown;
}

function cloudSettingEntityId(key: SyncedSettingKey): string {
  return `__cloud_setting:${key}`;
}

function isCloudSettingEnvelope(value: unknown): value is CloudSettingEnvelope {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as CloudSettingEnvelope).kind === 'cloudSetting' &&
      typeof (value as CloudSettingEnvelope).id === 'string' &&
      SYNCED_SETTING_KEYS.includes((value as CloudSettingEnvelope).settingKey)
  );
}

function mergePresetLibraries(localVal: unknown, remoteVal: unknown): unknown {
  const local = localVal as {activeId?: string; items?: Array<{id: string; preset: unknown}>} | undefined;
  const remote = remoteVal as {activeId?: string; items?: Array<{id: string; preset: unknown}>} | undefined;
  if (!remote || !Array.isArray(remote.items) || remote.items.length === 0) return localVal;
  if (!local || !Array.isArray(local.items) || local.items.length === 0) return remoteVal;
  const remoteIds = new Set(remote.items.map(i => i.id));
  const extraLocal = local.items.filter(i => i && typeof i.id === 'string' && !remoteIds.has(i.id));
  const mergedItems = [...remote.items, ...extraLocal].sort((a, b) => a.id.localeCompare(b.id));
  const activeId =
    typeof remote.activeId === 'string' && mergedItems.some(i => i.id === remote.activeId)
      ? remote.activeId
      : mergedItems[0].id;
  return {activeId, items: mergedItems};
}

function mergeGuideTags(localVal: unknown, remoteVal: unknown): unknown {
  const local = Array.isArray(localVal) ? (localVal as Array<{id?: string}>) : [];
  const remote = Array.isArray(remoteVal) ? (remoteVal as Array<{id?: string}>) : [];
  if (!local.length) return remoteVal;
  if (!remote.length) return localVal;
  const remoteIds = new Set(remote.map(t => t?.id).filter((id): id is string => typeof id === 'string'));
  const extraLocal = local.filter(t => typeof t?.id === 'string' && !remoteIds.has(t.id));
  return [...remote, ...extraLocal].sort((a, b) => String(a?.id ?? '').localeCompare(String(b?.id ?? '')));
}

function mergeByIdUpdatedAt(localVal: unknown, remoteVal: unknown, sortByUpdatedDesc = false): unknown {
  const local = Array.isArray(localVal) ? (localVal as Array<{id?: string; updatedAt?: string}>) : [];
  const remote = Array.isArray(remoteVal) ? (remoteVal as Array<{id?: string; updatedAt?: string}>) : [];
  if (!local.length) return remoteVal;
  if (!remote.length) return localVal;
  const merged = new Map<string, {id?: string; updatedAt?: string}>();
  for (const item of remote) {
    if (item && typeof item === 'object' && typeof item.id === 'string' && item.id) {
      merged.set(item.id, item);
    }
  }
  for (const item of local) {
    if (!item || typeof item !== 'object' || typeof item.id !== 'string' || !item.id) continue;
    const prev = merged.get(item.id);
    if (!prev) {
      merged.set(item.id, item);
    } else {
      const localTs = typeof item.updatedAt === 'string' ? item.updatedAt : '';
      const remoteTs = typeof prev.updatedAt === 'string' ? prev.updatedAt : '';
      if (localTs > remoteTs) merged.set(item.id, item);
    }
  }
  const list = [...merged.values()];
  return sortByUpdatedDesc
    ? list.sort((a, b) => String(b.updatedAt ?? '').localeCompare(String(a.updatedAt ?? '')) || String(a.id ?? '').localeCompare(String(b.id ?? '')))
    : list.sort((a, b) => String(a.id ?? '').localeCompare(String(b.id ?? '')));
}

function mergeWorkshopNotebooks(localVal: unknown, remoteVal: unknown): unknown {
  type NotebookShape = {version?: number; activeNoteId?: string; notes?: Array<{id?: string; updatedAt?: string}>};
  const local = localVal as NotebookShape | undefined;
  const remote = remoteVal as NotebookShape | undefined;
  if (!remote || !Array.isArray(remote.notes)) return localVal;
  if (!local || !Array.isArray(local.notes)) return remoteVal;
  const mergedNotes = mergeByIdUpdatedAt(local.notes, remote.notes, true) as Array<{id?: string; updatedAt?: string}>;
  if (!mergedNotes.length) return remoteVal;
  const activeNoteId =
    typeof remote.activeNoteId === 'string' && mergedNotes.some(n => n.id === remote.activeNoteId)
      ? remote.activeNoteId
      : (typeof local.activeNoteId === 'string' && mergedNotes.some(n => n.id === local.activeNoteId)
          ? local.activeNoteId
          : mergedNotes[0].id);
  return {
    version: 2,
    activeNoteId,
    notes: mergedNotes,
  };
}

function mergeSyncedSetting(settingKey: SyncedSettingKey, localVal: unknown, remoteVal: unknown): unknown {
  if (settingKey === 'presetLibrary') return mergePresetLibraries(localVal, remoteVal);
  if (settingKey === 'userGuideTags') return mergeGuideTags(localVal, remoteVal);
  if (settingKey === 'workshopLibrary') return mergeByIdUpdatedAt(localVal, remoteVal, true);
  if (settingKey === 'modelProfiles' || settingKey === 'userCoreTemplates' || settingKey === 'userPreferenceTags') {
    return mergeByIdUpdatedAt(localVal, remoteVal, false);
  }
  if (settingKey === 'workshopScratchpad') return mergeWorkshopNotebooks(localVal, remoteVal);
  return remoteVal;
}

function doesRemoteWinConflict(local: RecordEntity, remote: RecordEntity): boolean {
  const remoteUpdated = remote.updatedAt ?? '';
  const localUpdated = local.updatedAt ?? '';
  if (remoteUpdated !== localUpdated) {
    return remoteUpdated > localUpdated;
  }
  // Deterministic tie-breaker so both devices always agree on the same winner (no ping-pong)
  return remote.revision > local.revision;
}

interface CloudPayloadBlobPointer {
  __cloudPayloadBlob: true;
  id: string;
  hash: string;
}

function isCloudPayloadBlobPointer(value: unknown): value is CloudPayloadBlobPointer {
  return Boolean(
    value &&
      typeof value === 'object' &&
      (value as CloudPayloadBlobPointer).__cloudPayloadBlob === true &&
      typeof (value as CloudPayloadBlobPointer).id === 'string' &&
      typeof (value as CloudPayloadBlobPointer).hash === 'string'
  );
}

function isRetryableHttpStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

async function readResponseErrorDetail(res: Response): Promise<string> {
  const rawText = await res.text().catch(() => '');
  if (!rawText) return '';
  try {
    const parsed = JSON.parse(rawText) as {error?: unknown};
    if (typeof parsed?.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim().slice(0, 160);
    }
  } catch {
    // Non-JSON error body (e.g. Cloudflare edge HTML error page)
  }
  return rawText.replace(/\s+/g, ' ').trim().slice(0, 120);
}

function sleepMs(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise(resolve => setTimeout(resolve, ms));
}

function getRecordParentIds(record: RecordEntity): string[] {
  const rec = record as unknown as Record<string, unknown>;
  const ids: string[] = [];
  for (const field of ['characterId', 'sessionId', 'bookId', 'projectId', 'sourceConversationId', 'ownerId']) {
    const val = rec[field];
    if (typeof val === 'string' && val) ids.push(val);
  }
  return ids;
}

async function uploadChunkedEncryptedPayload(
  plainBytes: Uint8Array,
  mimeType: string,
  key: CryptoKey,
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
  options?: {
    contextLabel?: string;
    initialChunkBytes?: number;
    retryDelayMs?: number;
  }
): Promise<string> {
  const hash = await computeSha256Hex(plainBytes);
  const contextLabel = options?.contextLabel ?? '';
  const initialChunkBytes = options?.initialChunkBytes ?? RECORD_PAYLOAD_CHUNK_BYTES;
  const retryDelayMs = options?.retryDelayMs ?? 300;
  const labelPrefix = contextLabel ? `${contextLabel}，` : '';

  const maxHeadAttempts = 3;
  let headRes: Response | null = null;
  let headErr: unknown = null;
  for (let attempt = 0; attempt < maxHeadAttempts; attempt++) {
    headErr = null;
    try {
      headRes = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}`), {
        method: 'HEAD',
        headers: {'X-Device-Token': token},
      });
      if (headRes.status === 200) return hash;
      if (headRes.status === 404) break;
      if (!isRetryableHttpStatus(headRes.status) || attempt === maxHeadAttempts - 1) {
        const detail = await readResponseErrorDetail(headRes);
        throw new Error(
          `检查云端大记录状态失败（${labelPrefix}HTTP ${headRes.status}${detail ? `：${detail}` : ''}）`
        );
      }
    } catch (err) {
      if (headRes && headRes.status !== 200 && headRes.status !== 404 && !isRetryableHttpStatus(headRes.status)) {
        throw err;
      }
      headErr = err;
      if (attempt === maxHeadAttempts - 1) {
        const msg = err instanceof Error ? err.message : String(err);
        throw new Error(`检查云端大记录状态失败（${labelPrefix}${msg}）`);
      }
    }
    await sleepMs(retryDelayMs * (attempt + 1));
  }
  if (!headRes && headErr) {
    throw new Error(`检查云端大记录状态失败（${labelPrefix}${headErr instanceof Error ? headErr.message : String(headErr)}）`);
  }

  const totalBytes = plainBytes.byteLength;
  const chunkSizes: number[] = [];
  for (const candidate of [initialChunkBytes, 128 * 1024, 64 * 1024]) {
    if (candidate >= 64 * 1024 && !chunkSizes.includes(candidate)) {
      chunkSizes.push(candidate);
    }
  }
  chunkSizes.sort((a, b) => b - a);
  if (chunkSizes.length === 0) chunkSizes.push(64 * 1024);

  const maxChunkAttempts = 3;
  for (let ladderIdx = 0; ladderIdx < chunkSizes.length; ladderIdx++) {
    const chunkBytes = chunkSizes[ladderIdx];
    const chunkCount = Math.max(1, Math.ceil(totalBytes / chunkBytes));
    const hasSmallerChunk = ladderIdx < chunkSizes.length - 1;
    let shouldShrink = false;

    for (let i = 0; i < chunkCount; i++) {
      const start = i * chunkBytes;
      const end = Math.min(totalBytes, start + chunkBytes);
      const slice = plainBytes.subarray(start, end);
      const ciphertext = await encryptBytes(key, slice, `blob:${hash}:chunk:${i}/${chunkCount}`);
      const payloadBody = JSON.stringify({
        mimeType,
        sizeBytes: totalBytes,
        chunkIndex: i,
        chunkCount,
        ciphertext,
      });

      for (let attempt = 0; attempt < maxChunkAttempts; attempt++) {
        let putRes: Response | null = null;
        let netErr: unknown = null;
        try {
          putRes = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}`), {
            method: 'PUT',
            headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
            body: payloadBody,
          });
        } catch (err) {
          netErr = err;
        }

        if (putRes?.ok) {
          break;
        }

        const status = putRes?.status ?? 0;
        const canRetry = !putRes || isRetryableHttpStatus(status);
        if (status === 413 && hasSmallerChunk) {
          shouldShrink = true;
          break;
        }
        if (canRetry && attempt < maxChunkAttempts - 1) {
          await sleepMs(retryDelayMs * (attempt + 1));
          continue;
        }
        if ((canRetry || status === 413) && hasSmallerChunk) {
          shouldShrink = true;
          break;
        }

        const totalKb = Math.ceil(totalBytes / 1024);
        if (putRes) {
          const detail = await readResponseErrorDetail(putRes);
          throw new Error(
            `上传云端大记录分块失败（${labelPrefix}分块 ${i + 1}/${chunkCount}，${totalKb} KB，HTTP ${status}${detail ? `：${detail}` : ''}）`
          );
        }
        const netMsg = netErr instanceof Error ? netErr.message : String(netErr ?? '网络请求失败');
        throw new Error(
          `上传云端大记录分块失败（${labelPrefix}分块 ${i + 1}/${chunkCount}，${totalKb} KB：${netMsg}）`
        );
      }

      if (shouldShrink) {
        break;
      }
    }

    if (!shouldShrink) {
      return hash;
    }
  }

  return hash;
}

async function fetchWithChunkRetry(
  url: string,
  token: string,
  fetchFn: typeof fetch,
  retryDelayMs: number,
  errorPrefix: string
): Promise<Response> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let res: Response | null = null;
    let netErr: unknown = null;
    try {
      res = await fetchFn(url, {
        method: 'GET',
        headers: {'X-Device-Token': token},
      });
    } catch (err) {
      netErr = err;
    }

    if (res?.ok) {
      return res;
    }
    const status = res?.status ?? 0;
    const retryable = !res || isRetryableHttpStatus(status);
    if (retryable && attempt < maxAttempts - 1) {
      await sleepMs(retryDelayMs * (attempt + 1));
      continue;
    }
    if (res) {
      const detail = await readResponseErrorDetail(res);
      throw new Error(`${errorPrefix}（HTTP ${status}${detail ? `：${detail}` : ''}）`);
    }
    const netMsg = netErr instanceof Error ? netErr.message : String(netErr ?? '网络请求失败');
    throw new Error(`${errorPrefix}（${netMsg}）`);
  }
  throw new Error(errorPrefix);
}

async function downloadChunkedEncryptedPayload(
  hash: string,
  key: CryptoKey,
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
  retryDelayMs = 300
): Promise<Uint8Array> {
  const res = await fetchWithChunkRetry(
    endpoint(baseUrl, `/api/sync/blobs/${hash}`),
    token,
    fetchFn,
    retryDelayMs,
    '下载云端大记录失败'
  );
  const data = (await res.json()) as {
    chunkCount?: number;
    ciphertext?: string;
  };
  let plainBytes: Uint8Array;
  if (typeof data.ciphertext === 'string' && data.ciphertext.startsWith('v1:')) {
    plainBytes = await decryptBytes(key, data.ciphertext, `blob:${hash}`);
  } else {
    const chunkCount = Math.max(1, Number(data.chunkCount ?? 1));
    const parts: Uint8Array[] = [];
    let totalLen = 0;
    for (let i = 0; i < chunkCount; i++) {
      const chunkRes = await fetchWithChunkRetry(
        endpoint(baseUrl, `/api/sync/blobs/${hash}?chunk=${i}`),
        token,
        fetchFn,
        retryDelayMs,
        `下载云端大记录分块失败（${i + 1}/${chunkCount}）`
      );
      const chunkData = (await chunkRes.json()) as {ciphertext: string};
      const chunkPlain = await decryptBytes(key, chunkData.ciphertext, `blob:${hash}:chunk:${i}/${chunkCount}`);
      parts.push(chunkPlain);
      totalLen += chunkPlain.byteLength;
    }
    plainBytes = new Uint8Array(totalLen);
    let offset = 0;
    for (const p of parts) {
      plainBytes.set(p, offset);
      offset += p.byteLength;
    }
  }
  const verifiedHash = await computeSha256Hex(plainBytes);
  if (verifiedHash !== hash) {
    throw new Error(`云端大记录 ${hash.slice(0, 12)} 哈希校验不一致，已拒绝写入。`);
  }
  return plainBytes;
}

async function uploadMissingBlobs(
  repo: Repository,
  records: RecordEntity[],
  syncedBlobHashes: Record<string, true>,
  key: CryptoKey,
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
  extraHashes: string[] = []
): Promise<{uploaded: number; failed: number}> {
  const hashes = [...new Set([...extractBlobHashes(records), ...extraHashes])];
  let uploaded = 0;
  let failed = 0;
  for (const hash of hashes) {
    if (syncedBlobHashes[hash]) continue;
    try {
      const blob = await repo.getBlob(hash);
      if (!blob) continue;

      // HEAD dedup check so identical avatars/backgrounds are never re-uploaded
      const headRes = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}`), {
        method: 'HEAD',
        headers: {'X-Device-Token': token},
      });
      if (headRes.status === 200) {
        syncedBlobHashes[hash] = true;
        continue;
      }
      if (headRes.status !== 404) {
        throw new Error(`检查云端图片状态失败（${headRes.status}）`);
      }

      const totalBytes = blob.bytes.byteLength;
      const chunkCount = Math.max(1, Math.ceil(totalBytes / BLOB_PLAIN_CHUNK_BYTES));
      for (let i = 0; i < chunkCount; i++) {
        const start = i * BLOB_PLAIN_CHUNK_BYTES;
        const end = Math.min(totalBytes, start + BLOB_PLAIN_CHUNK_BYTES);
        const slice = blob.bytes.subarray(start, end);
        const ciphertext = await encryptBytes(key, slice, `blob:${hash}:chunk:${i}/${chunkCount}`);
        const putRes = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}`), {
          method: 'PUT',
          headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
          body: JSON.stringify({
            mimeType: blob.mimeType,
            sizeBytes: totalBytes,
            chunkIndex: i,
            chunkCount,
            ciphertext,
          }),
        });
        if (!putRes.ok) {
          const err = await putRes.json().catch(() => ({}));
          throw new Error((err as {error?: string}).error ?? `上传加密图片分块失败（${putRes.status}）`);
        }
        if (i === chunkCount - 1) {
          const acknowledgement = await putRes.json() as {completed?: boolean};
          if (acknowledgement.completed !== true) throw new Error('图片分块尚未完整发布，将在下轮同步重试。');
        }
      }
      syncedBlobHashes[hash] = true;
      uploaded++;
    } catch {
      // Failure isolation: a single failing blob MUST NOT block text/record sync;
      // it remains unmarked in syncedBlobHashes so the next sync round reconciles it.
      failed++;
    }
  }
  return {uploaded, failed};
}

async function downloadMissingBlobs(
  repo: Repository,
  records: RecordEntity[],
  key: CryptoKey,
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
  extraHashes: string[] = []
): Promise<{downloaded: number; failed: number}> {
  const hashes = [...new Set([...extractBlobHashes(records), ...extraHashes])];
  let downloaded = 0;
  let failed = 0;
  for (const hash of hashes) {
    if (await repo.hasBlob(hash)) continue;
    try {
      const res = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}`), {
        method: 'GET',
        headers: {'X-Device-Token': token},
      });
      if (res.status === 404) {
        continue;
      }
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error((err as {error?: string}).error ?? `下载加密图片失败（${res.status}）`);
      }
      const data = (await res.json()) as {
        hash: string;
        mimeType: string;
        sizeBytes: number;
        chunkCount?: number;
        ciphertext?: string;
      };

      let plainBytes: Uint8Array;
      if (typeof data.ciphertext === 'string' && data.ciphertext.startsWith('v1:')) {
        // Legacy single-row encrypted blob
        plainBytes = await decryptBytes(key, data.ciphertext, `blob:${hash}`);
      } else {
        const chunkCount = Math.max(1, Number(data.chunkCount ?? 1));
        const parts: Uint8Array[] = [];
        let totalLen = 0;
        for (let i = 0; i < chunkCount; i++) {
          const chunkRes = await fetchFn(endpoint(baseUrl, `/api/sync/blobs/${hash}?chunk=${i}`), {
            method: 'GET',
            headers: {'X-Device-Token': token},
          });
          if (!chunkRes.ok) {
            const err = await chunkRes.json().catch(() => ({}));
            throw new Error((err as {error?: string}).error ?? `下载加密图片分块失败（${chunkRes.status}）`);
          }
          const chunkData = (await chunkRes.json()) as {ciphertext: string};
          const chunkPlain = await decryptBytes(key, chunkData.ciphertext, `blob:${hash}:chunk:${i}/${chunkCount}`);
          parts.push(chunkPlain);
          totalLen += chunkPlain.byteLength;
        }
        plainBytes = new Uint8Array(totalLen);
        let offset = 0;
        for (const p of parts) {
          plainBytes.set(p, offset);
          offset += p.byteLength;
        }
      }

      const verifiedHash = await computeSha256Hex(plainBytes);
      if (verifiedHash !== hash) {
        throw new Error(`云端图片 ${hash.slice(0, 12)} 哈希校验不一致，已拒绝写入。`);
      }
      await repo.putBlob({
        hash,
        mimeType: data.mimeType,
        size: plainBytes.byteLength,
        bytes: plainBytes,
        createdAt: new Date(repo.nowMs()).toISOString(),
      });
      downloaded++;
    } catch {
      // Failure isolation: keep syncing other blobs and text records; next round will retry this hash.
      failed++;
    }
  }
  return {downloaded, failed};
}

/**
 * Execute one complete Cloud Sync round:
 * 1. Mandatory paginated Pull (hydrates empty DB before any Push is allowed).
 * 2. Local diff & Push with `base_rev` optimistic locking (409 automatically pulls + merges + retries).
 */
export async function cloudSyncRound(
  repo: Repository,
  options: CloudSyncRoundOptions
): Promise<CloudSyncRoundResult> {
  // Atomically pin endpoint + token for the entire round
  const baseUrl = options.syncBaseUrl !== undefined ? normalizeCloudSyncBaseUrl(options.syncBaseUrl) : readCloudSyncBaseUrl();
  const token = options.deviceToken ?? readCloudDeviceToken(baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  const maxRetries = Math.max(1, options.maxRetries ?? 3);

  if (!token) {
    throw new Error('当前设备尚未配对云端令牌，请先完成云端配对。');
  }

  let totalPulled = 0;
  let totalPushed = 0;
  let totalBlobsUploaded = 0;
  let totalBlobsDownloaded = 0;
  let totalBlobsFailed = 0;
  let totalConflictsResolved = 0;

  const syncLeaseId = newId();
  await repo.beginCloudSyncLease(syncLeaseId);
  try {
  let state = await readCloudSyncState(repo, baseUrl);

  for (let attempt = 0; attempt < maxRetries; attempt++) {
    if (attempt > 0) {
      await repo.renewCloudSyncLease(syncLeaseId);
    }
    // --- Phase 1: Paginated Pull (Always runs first; mandatory for empty-DB hydration) ---
    let hasMore = true;
    const pulledById = new Map<string, RecordEntity>();
    const pulledSettingsById = new Map<string, CloudSettingEnvelope>();
    let pullLimit = 50;

    while (hasMore) {
      let pullRes: Response | null = null;
      let pullData: {
        error?: string;
        currentRev: number;
        e2eeSalt: string | null;
        e2eeCheck: string | null;
        items: CloudPullItem[];
        hasMore: boolean;
        nextAfterRev: number;
      } = {
        currentRev: state.lastRev,
        e2eeSalt: null,
        e2eeCheck: null,
        items: [],
        hasMore: false,
        nextAfterRev: state.lastRev,
      };
      const maxTransientAttempts = 4;
      for (let transient = 0; transient < maxTransientAttempts; transient++) {
        pullRes = await fetchFn(
          endpoint(baseUrl, `/api/sync/pull?afterRev=${state.lastRev}&limit=${pullLimit}`),
          {
            method: 'GET',
            headers: {'X-Device-Token': token},
          }
        );
        if (pullRes.ok) {
          pullData = (await pullRes.json().catch(() => ({}))) as typeof pullData;
          break;
        }
        const retryableStatus = [500, 502, 503, 504].includes(pullRes.status);
        if (!retryableStatus || transient === maxTransientAttempts - 1) {
          const detail = await readResponseErrorDetail(pullRes);
          throw new Error(`云端拉取失败（HTTP ${pullRes.status}${detail ? `：${detail}` : ''}）`);
        }
        // Shrink page size on D1/edge 5xx (e.g. 503 resource limit) and retry with short backoff
        pullLimit = Math.max(1, Math.floor(pullLimit / 2));
        await sleepMs(300 * (transient + 1));
      }

      if (pullData.e2eeCheck && pullData.e2eeSalt) {
        const valid = await verifyE2eeCheck(options.e2eeKey, pullData.e2eeCheck);
        if (!valid) {
          throw new Error('端到端加密口令与云端不匹配，已中止同步。');
        }
        state.e2eeSalt = pullData.e2eeSalt;
        state.e2eeCheck = pullData.e2eeCheck;
      }

      for (const item of pullData.items) {
        const decoded = await decryptJson<RecordEntity | CloudSettingEnvelope | CloudPayloadBlobPointer>(
          options.e2eeKey,
          item.ciphertext,
          `item:${item.entityId}`
        );
        const record = isCloudPayloadBlobPointer(decoded)
          ? await decodeCompressedJsonBytes<RecordEntity | CloudSettingEnvelope>(
              await downloadChunkedEncryptedPayload(
                decoded.hash,
                options.e2eeKey,
                baseUrl,
                token,
                fetchFn,
                options.chunkRetryDelayMs
              )
            )
          : decoded;
        if (record.id !== item.entityId) {
          throw new Error('云端密文实体 ID 不匹配，已中止同步。');
        }
        state.payloadBlobHashes ??= {};
        if (isCloudPayloadBlobPointer(decoded)) state.payloadBlobHashes[item.entityId] = decoded.hash.toLowerCase();
        else delete state.payloadBlobHashes[item.entityId];
        if (isCloudSettingEnvelope(record)) {
          pulledSettingsById.set(record.id, record);
        } else {
          pulledById.set(record.id, compactRecordSources(record).record);
        }
      }

      state.lastRev = pullData.nextAfterRev;
      hasMore = Boolean(pullData.hasMore);
    }

    // Download any blobs referenced by pulled settings (e.g., uiSettings.background)
    const pulledSettingBlobHashes: string[] = [];
    for (const remoteSetting of pulledSettingsById.values()) {
      if (remoteSetting.settingKey === 'uiSettings') {
        pulledSettingBlobHashes.push(...extractSettingBlobHashes(remoteSetting.value));
      }
    }
    if (pulledSettingBlobHashes.length > 0) {
      const settingDl = await downloadMissingBlobs(
        repo,
        [],
        options.e2eeKey,
        baseUrl,
        token,
        fetchFn,
        pulledSettingBlobHashes
      );
      totalBlobsDownloaded += settingDl.downloaded;
      totalBlobsFailed += settingDl.failed;
    }

    // Apply pulled cloud-synced settings into local meta store
    for (const remoteSetting of pulledSettingsById.values()) {
      const localState = await repo.settingState<unknown>(remoteSetting.settingKey);
      const localRev = localState.revision;
      const remoteJson = JSON.stringify(remoteSetting.value ?? null);
      const localJson = JSON.stringify(localState.value ?? null);
      if (localJson === remoteJson) {
        const effectiveRev =
          localRev ??
          `legacy-${(await computeSha256Hex(new TextEncoder().encode(localJson))).slice(0, 16)}`;
        state.pushedRevisions[remoteSetting.id] = effectiveRev;
        continue;
      }
      const localUnchangedSincePush = Boolean(localRev && state.pushedRevisions[remoteSetting.id] === localRev);
      let nextValue = remoteSetting.value;
      if (localState.value !== undefined && localState.value !== null && !localUnchangedSincePush) {
        nextValue = mergeSyncedSetting(remoteSetting.settingKey, localState.value, remoteSetting.value);
      }
      await repo.setSetting(remoteSetting.settingKey, nextValue);
      const afterState = await repo.settingState<unknown>(remoteSetting.settingKey);
      if (afterState.revision && JSON.stringify(nextValue ?? null) === remoteJson) {
        state.pushedRevisions[remoteSetting.id] = afterState.revision;
      }
      totalPulled++;
    }

    const pulledRecords = [...pulledById.values()];

    if (pulledRecords.length > 0) {
      // Snapshot local records BEFORE downloading blobs so we can re-verify expectedLocalRevision
      // inside the IndexedDB write transaction (catches edits occurring during async I/O too).
      const localMap = new Map((await repo.list()).map(r => [r.id, r]));

      const dlRes = await downloadMissingBlobs(
        repo,
        pulledRecords,
        options.e2eeKey,
        baseUrl,
        token,
        fetchFn
      );
      totalBlobsDownloaded += dlRes.downloaded;
      totalBlobsFailed += dlRes.failed;

      // Merge pulled records with local state (NEVER blindly overwrite existing local edits on !state.hydrated):
      // 1) Local does not have this entity ID -> hydrate directly (expectedLocalRevision = null).
      // 2) Same revision -> already converged.
      // 3) Clear lineage:
      //    - local unchanged since last push OR remote is direct child of local -> accept remote.
      //    - local is direct child of remote -> keep local (Phase 2 will push it).
      // 4) True concurrent divergence -> preserve newer by updatedAt (tie keeps local) AND durably
      //    archive both sides in cloudSyncConflicts so zero data is ever silently lost.
      const toApply: Array<{record: RecordEntity; expectedLocalRevision: string | null}> = [];
      const newConflicts: CloudConflictRecord[] = [];

      for (const remote of pulledRecords) {
        const local = localMap.get(remote.id);
        if (!local) {
          toApply.push({record: remote, expectedLocalRevision: null});
          continue;
        }
        if (local.revision === remote.revision) {
          state.pushedRevisions[remote.id] = remote.revision;
          continue;
        }
        const localUnchangedSincePush = state.pushedRevisions[remote.id] === local.revision;
        const remoteDescendsFromLocal = remote.parentRevision === local.revision;
        const localDescendsFromRemote = local.parentRevision === remote.revision;

        if (localUnchangedSincePush || remoteDescendsFromLocal) {
          toApply.push({record: remote, expectedLocalRevision: local.revision});
        } else if (localDescendsFromRemote) {
          // Local is strictly a descendant of remote (e.g. non-empty DB edited offline before first cloud sync):
          // keep local intact so Phase 2 pushes it to cloud.
        } else {
          // True concurrent divergence (including non-empty first sync with unrelated/forked edits)
          totalConflictsResolved++;
          const remoteNewer = doesRemoteWinConflict(local, remote);
          newConflicts.push({
            at: new Date().toISOString(),
            entityId: remote.id,
            kind: remote.kind,
            winner: remoteNewer ? 'remote' : 'local',
            localRecord: local,
            remoteRecord: remote,
          });
          if (remoteNewer) {
            toApply.push({record: remote, expectedLocalRevision: local.revision});
          }
          // Otherwise keep local version so Phase 2 pushes it on top of the new baseRev
        }
      }

      if (toApply.length > 0) {
        const appliedById = new Map(toApply.map(item => [item.record.id, item.record]));
        const {appliedIds, skippedIds} = await repo.applyCloudRecords(toApply);
        for (const id of appliedIds) {
          const applied = appliedById.get(id);
          if (applied) state.pushedRevisions[id] = applied.revision;
        }
        totalPulled += appliedIds.length;

        // P0-2: Handle records skipped by the IDB revision guard (concurrent local edit happened
        // during async pull/blob download). Re-read fresh local state and archive/merge every
        // concurrent divergence into cloudSyncConflicts so remote data is NEVER silently lost.
        if (skippedIds.length > 0) {
          const freshLocalMap = new Map((await repo.list()).map(r => [r.id, r]));
          const retryApply: Array<{record: RecordEntity; expectedLocalRevision: string | null}> = [];
          for (const id of skippedIds) {
            const remote = appliedById.get(id);
            if (!remote) continue;
            const freshLocal = freshLocalMap.get(id);
            if (!freshLocal) {
              retryApply.push({record: remote, expectedLocalRevision: null});
              continue;
            }
            if (freshLocal.revision === remote.revision) {
              state.pushedRevisions[id] = remote.revision;
              continue;
            }
            if (freshLocal.parentRevision === remote.revision) {
              // Local edit directly descends from this remote revision -> keep local for Phase 2 push
              continue;
            }
            // True concurrent race between fresh local edit and pulled remote record:
            // preserve both sides in cloudSyncConflicts so remote update is never silently dropped.
            totalConflictsResolved++;
            const remoteNewer = doesRemoteWinConflict(freshLocal, remote);
            newConflicts.push({
              at: new Date().toISOString(),
              entityId: remote.id,
              kind: remote.kind,
              winner: remoteNewer ? 'remote' : 'local',
              localRecord: freshLocal,
              remoteRecord: remote,
            });
            if (remoteNewer) {
              retryApply.push({record: remote, expectedLocalRevision: freshLocal.revision});
            }
          }
          if (retryApply.length > 0) {
            const retryRes = await repo.applyCloudRecords(retryApply);
            for (const id of retryRes.appliedIds) {
              const applied = appliedById.get(id);
              if (applied) state.pushedRevisions[id] = applied.revision;
            }
            totalPulled += retryRes.appliedIds.length;
          }
        }
      }
      if (newConflicts.length > 0) {
        await appendCloudSyncConflicts(repo, baseUrl, newConflicts);
      }
    }

    // Mark hydrated ONLY after the full paginated pull succeeded
    state.hydrated = true;
    state.lastSyncedAt = new Date().toISOString();
    await writeCloudSyncState(repo, baseUrl, state);

    if (options.pullOnly) {
      break;
    }

    // --- Phase 2: Diff & Push local changes with base_rev optimistic lock ---
    // Auto-purge any legacy ghost __cloud_setting:* rows that an older client build wrote into `records`
    await repo.purgeOrphanCloudSettings().catch(() => 0);
    let localRecords = (await repo.list()).filter(
      r => (r.kind as string) !== 'cloudSetting' && !r.id.startsWith('__cloud_setting:')
    );
    let dirtyRecords = localRecords.filter(r => state.pushedRevisions[r.id] !== r.revision);

    // Auto-offload any legacy inline data:image/* avatars to blob://sha256/* BEFORE uploading/encrypting
    // so large PNG/JPEG avatars never bloat sync_items past D1's 1.5M-char ciphertext limit.
    const offloadedRecordMap = new Map<string, RecordEntity>();
    for (const record of dirtyRecords) {
      if ((record.kind === 'character' || record.kind === 'persona') && isDataImageUri(record.avatar)) {
        const blobUri = await storeDataUrlAsBlob(repo, record.avatar);
        offloadedRecordMap.set(record.id, {...record, avatar: blobUri});
      } else if (record.kind === 'session' && isDataImageUri(record.userAvatar)) {
        const blobUri = await storeDataUrlAsBlob(repo, record.userAvatar);
        offloadedRecordMap.set(record.id, {...record, userAvatar: blobUri});
      }
    }
    if (offloadedRecordMap.size > 0) {
      localRecords = localRecords.map(r => offloadedRecordMap.get(r.id) ?? r);
      dirtyRecords = dirtyRecords.map(r => offloadedRecordMap.get(r.id) ?? r);
    }

    // Offload inline data:image/* uiSettings.background before uploading blobs or encrypting settings
    const localUiSettings = await repo.setting<{background?: unknown}>('uiSettings').catch(() => undefined);
    if (localUiSettings && typeof localUiSettings.background === 'string' && isDataImageUri(localUiSettings.background)) {
      const bgUri = await storeDataUrlAsBlob(repo, localUiSettings.background);
      await repo.setSetting('uiSettings', {...localUiSettings, background: bgUri});
    }
    const localSettingBlobHashes = extractSettingBlobHashes(
      await repo.setting<unknown>('uiSettings').catch(() => undefined)
    );

    // Reconciliation pass for missing blobs across ALL local records & uiSettings.background (so previously failed or
    // temporarily absent media automatically recovers even when zero records were edited).
    const reconcileDl = await downloadMissingBlobs(
      repo,
      localRecords,
      options.e2eeKey,
      baseUrl,
      token,
      fetchFn,
      localSettingBlobHashes
    );
    totalBlobsDownloaded += reconcileDl.downloaded;
    totalBlobsFailed += reconcileDl.failed;

    const syncedBlobCountBefore = Object.keys(state.syncedBlobHashes).length;
    const ulRes = await uploadMissingBlobs(
      repo,
      localRecords,
      state.syncedBlobHashes,
      options.e2eeKey,
      baseUrl,
      token,
      fetchFn,
      localSettingBlobHashes
    );
    totalBlobsUploaded += ulRes.uploaded;
    totalBlobsFailed += ulRes.failed;
    if (ulRes.uploaded > 0 || Object.keys(state.syncedBlobHashes).length !== syncedBlobCountBefore) {
      await writeCloudSyncState(repo, baseUrl, state);
    }

    const dirtySettings: CloudSettingEnvelope[] = [];
    for (const settingKey of SYNCED_SETTING_KEYS) {
      const st = await repo.settingState<unknown>(settingKey);
      if (st.value === undefined || st.value === null) continue;
      const entityId = cloudSettingEntityId(settingKey);
      const rev =
        st.revision ??
        `legacy-${(await computeSha256Hex(new TextEncoder().encode(JSON.stringify(st.value)))).slice(0, 16)}`;
      if (state.pushedRevisions[entityId] !== rev) {
        dirtySettings.push({
          id: entityId,
          kind: 'cloudSetting',
          settingKey,
          revision: rev,
          updatedAt: new Date().toISOString(),
          value: st.value,
        });
      }
    }

    const needsInit = !state.e2eeSalt && Boolean(options.e2eeInit);
    if (dirtyRecords.length === 0 && dirtySettings.length === 0 && !needsInit) {
      break;
    }

    const MAX_ITEM_CIPHERTEXT_CHARS = 700_000;
    const nextPayloadHashes = new Map<string, string>();
    const encryptItemForPush = async (
      entityId: string,
      kind: string,
      revision: string,
      parentRevision: string | null,
      deleted: boolean,
      payload: unknown
    ) => {
      const payloadBytes = await encodeCompressedJsonBytes(payload);
      let ciphertext = await encryptBytes(options.e2eeKey, payloadBytes, `item:${entityId}`);
      if (ciphertext.length > MAX_ITEM_CIPHERTEXT_CHARS) {
        console.info('[cloud-sync] oversized record', summarizeCloudPayload(kind, entityId, payload, payloadBytes.byteLength));
        const payloadHash = await uploadChunkedEncryptedPayload(
          payloadBytes,
          'application/x-workbench-record',
          options.e2eeKey,
          baseUrl,
          token,
          fetchFn,
          {
            contextLabel: `${kind}/${entityId.slice(0, 8)}`,
            retryDelayMs: options.chunkRetryDelayMs,
          }
        );
        const pointer: CloudPayloadBlobPointer = {
          __cloudPayloadBlob: true,
          id: entityId,
          hash: payloadHash,
        };
        nextPayloadHashes.set(entityId, payloadHash);
        ciphertext = await encryptJson(options.e2eeKey, pointer, `item:${entityId}`);
      }
      return {entityId, kind, revision, parentRevision, deleted, ciphertext};
    };

    const failedOversized: Array<{entityId: string; kind: string; error: string}> = [];
    const failedUnpushedParentIds = new Set<string>();
    const encryptedItems: Array<{
      entityId: string;
      kind: string;
      revision: string;
      parentRevision: string | null;
      deleted: boolean;
      ciphertext: string;
    }> = [];
    for (const record of dirtyRecords) {
      const compactPayload = compactRecordSources(record).record;
      try {
        encryptedItems.push(
          await encryptItemForPush(
            compactPayload.id,
            compactPayload.kind,
            compactPayload.revision,
            compactPayload.parentRevision ?? null,
            Boolean(compactPayload.deletedAt),
            compactPayload
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failedOversized.push({entityId: compactPayload.id, kind: compactPayload.kind, error: msg});
        if (!state.pushedRevisions[compactPayload.id]) {
          failedUnpushedParentIds.add(compactPayload.id);
        }
      }
    }
    for (const setting of dirtySettings) {
      try {
        encryptedItems.push(
          await encryptItemForPush(
            setting.id,
            setting.kind,
            setting.revision,
            state.pushedRevisions[setting.id] ?? null,
            false,
            setting
          )
        );
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        failedOversized.push({entityId: setting.id, kind: setting.kind, error: msg});
      }
    }

    // Transitive closure: if a brand-new parent (never pushed before) failed chunk upload, defer its
    // dirty children too so healthy unrelated records still push without introducing orphan FKs.
    if (failedUnpushedParentIds.size > 0) {
      let expanded = true;
      while (expanded) {
        expanded = false;
        for (const record of dirtyRecords) {
          if (failedUnpushedParentIds.has(record.id)) continue;
          if (getRecordParentIds(record).some(pid => failedUnpushedParentIds.has(pid))) {
            failedUnpushedParentIds.add(record.id);
            expanded = true;
          }
        }
      }
    }

    const pushableItems =
      failedUnpushedParentIds.size > 0
        ? encryptedItems.filter(item => !failedUnpushedParentIds.has(item.entityId))
        : encryptedItems;

    // Push in conservative batches (<= 25 items, <= 400 KB) to avoid Cloudflare Worker/D1 limits,
    // and adaptively binary-split batches on 413/5xx before retrying single-item writes.
    let conflictHit = false;
    const pendingObsoleteHashes = new Set<string>();
    const retryDelayMs = options.chunkRetryDelayMs ?? 300;
    if (pushableItems.length > 0 || needsInit) {
      const MAX_PUSH_ITEMS_PER_BATCH = 25;
      const MAX_PUSH_BYTES_PER_BATCH = 400_000;
      const pendingBatches: Array<typeof pushableItems> = [];
      if (pushableItems.length === 0) {
        pendingBatches.push([]);
      } else {
        let currentBatch: typeof pushableItems = [];
        let currentBytes = 0;
        for (const item of pushableItems) {
          const itemBytes = item.ciphertext.length + 256;
          if (
            currentBatch.length > 0 &&
            (currentBatch.length >= MAX_PUSH_ITEMS_PER_BATCH || currentBytes + itemBytes > MAX_PUSH_BYTES_PER_BATCH)
          ) {
            pendingBatches.push(currentBatch);
            currentBatch = [];
            currentBytes = 0;
          }
          currentBatch.push(item);
          currentBytes += itemBytes;
        }
        if (currentBatch.length > 0) pendingBatches.push(currentBatch);
      }

      while (pendingBatches.length > 0) {
        const chunk = pendingBatches.shift()!;
        const maxAttempts = chunk.length <= 1 ? 3 : 1;
        let splitAndContinue = false;

        for (let attempt = 0; attempt < maxAttempts; attempt++) {
          let pushRes: Response | null = null;
          let netErr: unknown = null;
          try {
            pushRes = await fetchFn(endpoint(baseUrl, '/api/sync/push'), {
              method: 'POST',
              headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
              body: JSON.stringify({
                baseRev: state.lastRev,
                ...(!state.e2eeSalt && options.e2eeInit ? {e2eeInit: options.e2eeInit} : {}),
                items: chunk,
                requiredBlobHashes: [...new Set(chunk.map(item => nextPayloadHashes.get(item.entityId)).filter((hash): hash is string => Boolean(hash)))],
              }),
            });
          } catch (err) {
            netErr = err;
          }

          if (pushRes?.ok) {
            const pushData = (await pushRes.json().catch(() => ({}))) as {
              currentRev?: number;
              accepted?: number;
              e2eeSalt?: string | null;
              e2eeCheck?: string | null;
            };
            state.lastRev = Number(pushData.currentRev ?? state.lastRev);
            if (pushData.e2eeSalt) state.e2eeSalt = pushData.e2eeSalt;
            if (pushData.e2eeCheck) state.e2eeCheck = pushData.e2eeCheck;
            state.payloadBlobHashes ??= {};
            for (const pushed of chunk) {
              state.pushedRevisions[pushed.entityId] = pushed.revision;
              const oldHash = state.payloadBlobHashes[pushed.entityId];
              const newHash = nextPayloadHashes.get(pushed.entityId);
              if (oldHash && oldHash !== newHash) pendingObsoleteHashes.add(oldHash);
              if (newHash) state.payloadBlobHashes[pushed.entityId] = newHash;
              else delete state.payloadBlobHashes[pushed.entityId];
            }
            totalPushed += Number(pushData.accepted ?? chunk.length);
            state.lastSyncedAt = new Date().toISOString();
            await writeCloudSyncState(repo, baseUrl, state);
            break;
          }

          if (pushRes?.status === 409) {
            const pushData = (await pushRes.json().catch(() => ({}))) as {code?: string; error?: string};
            if (pushData.code === 'BASE_REV_CONFLICT' || pushData.code === 'REQUIRED_BLOB_MISSING') {
              conflictHit = true;
              break;
            }
            if (totalPushed > 0 && state.hydrated && readSyncTransportMode() === 'cloud') {
              await repo.pruneChangesForCloudMode(20).catch(() => 0);
            }
            throw new Error(pushData.error ?? '云端推送失败（HTTP 409）');
          }

          const status = pushRes?.status ?? 0;
          const retryable = !pushRes || isRetryableHttpStatus(status) || status === 413;
          if (retryable && chunk.length > 1) {
            const mid = Math.ceil(chunk.length / 2);
            await sleepMs(retryDelayMs);
            pendingBatches.unshift(chunk.slice(0, mid), chunk.slice(mid));
            splitAndContinue = true;
            break;
          }
          if (retryable && attempt < maxAttempts - 1) {
            await sleepMs(retryDelayMs * (attempt + 1));
            continue;
          }

          if (totalPushed > 0 && state.hydrated && readSyncTransportMode() === 'cloud') {
            await repo.pruneChangesForCloudMode(20).catch(() => 0);
          }

          const itemHint =
            chunk.length === 0
              ? '初始化保险库'
              : chunk.length === 1
                ? `${chunk[0].kind}/${chunk[0].entityId.slice(0, 8)}，约 ${Math.ceil(chunk[0].ciphertext.length / 1024)} KB`
                : `${chunk.length} 条记录`;

          if (pushRes) {
            const detail = await readResponseErrorDetail(pushRes);
            if (totalPushed > 0) {
              throw new Error(
                `已推送 ${totalPushed} 条正常记录，但后续推送失败（${itemHint}，HTTP ${status}${detail ? `：${detail}` : ''}）`
              );
            }
            throw new Error(`云端推送失败（${itemHint}，HTTP ${status}${detail ? `：${detail}` : ''}）`);
          }

          const netMsg = netErr instanceof Error ? netErr.message : String(netErr ?? '网络请求失败');
          if (totalPushed > 0) {
            throw new Error(`已推送 ${totalPushed} 条正常记录，但后续推送失败（${itemHint}：${netMsg}）`);
          }
          throw new Error(`云端推送失败（${itemHint}：${netMsg}）`);
        }

        if (conflictHit) break;
        if (splitAndContinue) continue;
      }
    }

    if (!conflictHit && pendingObsoleteHashes.size) {
      try {
        const snapshot = await scanCloudPointers(baseUrl, token, fetchFn, options.e2eeKey);
        const live = new Set([...snapshot.items.map(item => item.hash), ...nextPayloadHashes.values()]);
        const hashes = [...pendingObsoleteHashes].filter(hash => !live.has(hash));
        let index = 0;
        while (index < hashes.length) {
          let submitted = 0;
          await postGcWithShrink(baseUrl, token, fetchFn, batchSize => {
            const batch = hashes.slice(index, index + batchSize);
            submitted = batch.length;
            return {action: 'pruneRecordBlobs', baseRev: snapshot.currentRev, hashes: batch};
          });
          index += submitted;
        }
      } catch {
        // Cleanup cannot fail already accepted pushes. Manual GC can retry.
      }
    }

    if (!conflictHit) {
      if (failedOversized.length > 0) {
        if (totalPushed > 0 && state.hydrated && readSyncTransportMode() === 'cloud') {
          await repo.pruneChangesForCloudMode(20).catch(() => 0);
        }
        const first = failedOversized[0];
        if (totalPushed > 0) {
          throw new Error(
            `已推送 ${totalPushed} 条正常记录，但 ${failedOversized.length} 条超大记录分块上传失败（${first.kind}/${first.entityId.slice(0, 8)}：${first.error}）`
          );
        }
        throw new Error(first.error);
      }
      break;
    }
    // On 409 BASE_REV_CONFLICT, loop back to Phase 1 (Pull latest -> merge -> retry push)
    if (attempt === maxRetries - 1) {
      throw new Error('云端并发冲突次数过多，请稍后手动点击同步重试。');
    }
  }

  if (!options.pullOnly && state.hydrated && readSyncTransportMode() === 'cloud') {
    await repo.pruneChangesForCloudMode(20).catch(() => 0);
  }

  return {
    pulled: totalPulled,
    pushed: totalPushed,
    blobsUploaded: totalBlobsUploaded,
    blobsDownloaded: totalBlobsDownloaded,
    blobsFailed: totalBlobsFailed,
    conflictsResolved: totalConflictsResolved,
    currentRev: state.lastRev,
    hydrated: state.hydrated,
  };
  } finally {
    await repo.endCloudSyncLease(syncLeaseId);
  }
}

export interface CloudStorageReport {
  currentRev: number;
  items: {
    count: number;
    deletedCount: number;
    ciphertextBytes: number;
    bloatedCount: number;
  };
  blobs: {
    count: number;
    recordBlobCount: number;
    mediaBlobCount: number;
    totalSizeBytes: number;
    legacyInlineBytes: number;
  };
  chunks: {
    count: number;
    ciphertextBytes: number;
    orphanCount: number;
    orphanBytes: number;
    recordChunkCount: number;
    recordChunkBytes: number;
    mediaChunkCount: number;
    mediaChunkBytes: number;
  };
  recordBlobDetails?: Array<{entityId: string; kind: string; chunkBytes: number; chunkCount: number}>;
  devices: {
    count: number;
  };
  estimatedTotalBytes: number;
  dbSizeLimitBytes: number;
}

export interface CloudGcSummary {
  before: CloudStorageReport;
  after: CloudStorageReport;
  deletedIncompleteChunks: number;
  deletedOrphanChunks: number;
  deletedOrphanBlobs: number;
  compactedItems: number;
  inlinedPointerItems: number;
  deferredPointerItems?: number;
  freedBytes: number;
  storageGrowthBytes?: number;
  vacuumed: boolean;
}

function resolveCloudAuth(options: {syncBaseUrl?: string; deviceToken?: string; fetchImpl?: typeof fetch}) {
  const baseUrl =
    options.syncBaseUrl !== undefined ? normalizeCloudSyncBaseUrl(options.syncBaseUrl) : readCloudSyncBaseUrl();
  const token = options.deviceToken ?? readCloudDeviceToken(baseUrl);
  const fetchFn = options.fetchImpl ?? fetch;
  if (!token) {
    throw new Error('当前设备尚未配对云端令牌，请先完成云端配对。');
  }
  return {baseUrl, token, fetchFn};
}

/** Only structural field sizes leave this function; no payload text or arbitrary field names. */
export function summarizeCloudPayload(kind: string, id: string, payload: unknown, compressedBytes: number) {
  const value = payload && typeof payload === 'object' ? payload as Record<string, unknown> : {};
  const fieldBytes: Record<string, number> = {};
  for (const field of ['text', 'nativeDeliveryReports', 'sourceData', 'replyCandidates', 'arc', 'value']) {
    if (value[field] !== undefined) fieldBytes[field] = new TextEncoder().encode(JSON.stringify(value[field])).byteLength;
  }
  const sourceData = value.sourceData;
  const nestedReports = sourceData && typeof sourceData === 'object'
    ? (sourceData as Record<string, unknown>).nativeDeliveryReports : undefined;
  if (nestedReports !== undefined) {
    fieldBytes.nativeDeliveryReports = new TextEncoder().encode(JSON.stringify(nestedReports)).byteLength;
  }
  return {kind, id: id.slice(0, 8), compressedKB: Math.ceil(compressedBytes / 1024), fieldBytes};
}

interface CloudPointerItem {
  entityId: string; revision: string; kind: string; deleted: boolean; ciphertext: string; hash: string;
}

async function scanCloudPointers(baseUrl: string, token: string, fetchFn: typeof fetch, key: CryptoKey) {
  const items: CloudPointerItem[] = [];
  let afterRev = 0;
  let currentRev: number | undefined;
  while (true) {
    const res = await fetchFn(endpoint(baseUrl, `/api/sync/storage?mode=pointers&afterRev=${afterRev}&limit=200`), {
      headers: {'X-Device-Token': token},
    });
    if (!res.ok) throw new Error(`扫描云端大记录引用失败（HTTP ${res.status}）`);
    const data = await res.json() as {currentRev: number; items: Array<Omit<CloudPointerItem, 'hash'>>; hasMore: boolean; nextAfterRev: number};
    if (currentRev !== undefined && currentRev !== data.currentRev) throw new Error('云端版本在引用扫描期间变化，请重试。');
    currentRev = data.currentRev;
    for (const item of data.items) {
      // Also decodes compressed inline records <= 1024 chars. A decryption error
      // aborts the scan: an unknown encrypted row may contain a live pointer.
      const decoded = await decryptJson<unknown>(key, item.ciphertext, `item:${item.entityId}`);
      if (isCloudPayloadBlobPointer(decoded)) {
        if (decoded.id !== item.entityId) throw new Error('云端指针实体 ID 不匹配。');
        items.push({...item, hash: decoded.hash.toLowerCase()});
      }
    }
    if (!data.hasMore) return {currentRev, items};
    if (data.nextAfterRev <= afterRev) throw new Error('云端引用扫描游标未前进。');
    afterRev = data.nextAfterRev;
  }
}

async function fetchRecordBlobSizes(baseUrl: string, token: string, fetchFn: typeof fetch) {
  const res = await fetchFn(endpoint(baseUrl, '/api/sync/storage?mode=recordBlobs'), {
    headers: {'X-Device-Token': token},
  });
  if (!res.ok) throw new Error(`读取大记录分块明细失败（HTTP ${res.status}）`);
  const data = await res.json() as {items: Array<{hash: string; sizeBytes: number; chunkCount: number; chunkBytes: number}>};
  return new Map(data.items.map(item => [item.hash.toLowerCase(), item]));
}

export async function fetchCloudStorageReport(
  options: {
    syncBaseUrl?: string;
    deviceToken?: string;
    fetchImpl?: typeof fetch;
    e2eeKey?: CryptoKey;
  } = {}
): Promise<CloudStorageReport> {
  const {baseUrl, token, fetchFn} = resolveCloudAuth(options);
  const res = await fetchFn(endpoint(baseUrl, '/api/sync/storage'), {
    method: 'GET',
    headers: {'X-Device-Token': token},
  });
  if (!res.ok) {
    const detail = await readResponseErrorDetail(res);
    throw new Error(`读取云端存储统计失败（HTTP ${res.status}${detail ? `：${detail}` : ''}）`);
  }
  const report = (await res.json()) as CloudStorageReport;
  if (options.e2eeKey) {
    const snapshot = await scanCloudPointers(baseUrl, token, fetchFn, options.e2eeKey);
    const sizes = await fetchRecordBlobSizes(baseUrl, token, fetchFn);
    report.recordBlobDetails = snapshot.items.map(item => ({
      entityId: item.entityId, kind: item.kind,
      chunkBytes: sizes.get(item.hash)?.chunkBytes ?? 0,
      chunkCount: sizes.get(item.hash)?.chunkCount ?? 0,
    })).sort((a, b) => b.chunkBytes - a.chunkBytes).slice(0, 20);
  }
  return report;
}

async function postGcWithShrink<T>(
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
  buildPayload: (batchSize: number) => Record<string, unknown>,
  initialBatchSize = 20
): Promise<T> {
  const ladder = [initialBatchSize, 5, 1].filter((v, idx, arr) => v >= 1 && arr.indexOf(v) === idx);
  for (let i = 0; i < ladder.length; i++) {
    const batchSize = ladder[i];
    const res = await fetchFn(endpoint(baseUrl, '/api/sync/gc'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
      body: JSON.stringify(buildPayload(batchSize)),
    });
    if (res.ok) {
      return (await res.json()) as T;
    }
    const canShrink = i < ladder.length - 1 && (res.status === 507 || res.status === 500 || res.status === 503);
    if (canShrink) {
      continue;
    }
    const detail = await readResponseErrorDetail(res);
    throw new Error(`云端存储清理失败（HTTP ${res.status}${detail ? `：${detail}` : ''}）`);
  }
  throw new Error('云端存储清理失败');
}

export async function compactAndGcCloudStorage(
  repo: Repository,
  options: {
    syncBaseUrl?: string;
    deviceToken?: string;
    e2eeKey: CryptoKey;
    fetchImpl?: typeof fetch;
    onProgress?: (msg: string) => void;
    mediaGraceMs?: number;
    chunkRetryDelayMs?: number;
  }
): Promise<CloudGcSummary> {
  const {baseUrl, token, fetchFn} = resolveCloudAuth(options);
  const onProgress = options.onProgress;

  onProgress?.('正在统计云端存储占用...');
  const before = await fetchCloudStorageReport({syncBaseUrl: baseUrl, deviceToken: token, fetchImpl: fetchFn});

  let deletedIncompleteChunks = 0;
  let deletedOrphanChunks = 0;
  let deletedOrphanBlobs = 0;
  let compactedItems = 0;
  let inlinedPointerItems = 0;
  let deferredPointerItems = 0;
  let freedBytes = 0;

  onProgress?.('正在清理未完成上传残留分块...');
  while (true) {
    const res = await postGcWithShrink<{deletedChunks: number; freedBytes: number; hasMore: boolean}>(
      baseUrl,
      token,
      fetchFn,
      batchSize => ({action: 'pruneIncompleteChunks', batchSize}),
      20
    );
    deletedIncompleteChunks += Number(res.deletedChunks ?? 0);
    freedBytes += Number(res.freedBytes ?? 0);
    if (!res.hasMore || Number(res.deletedChunks ?? 0) === 0) break;
  }

  onProgress?.('正在拉取云端最新目录并扫描有效引用...');
  await cloudSyncRound(repo, {
    syncBaseUrl: baseUrl,
    deviceToken: token,
    e2eeKey: options.e2eeKey,
    pullOnly: true,
    fetchImpl: fetchFn,
    chunkRetryDelayMs: options.chunkRetryDelayMs,
  });

  const keepHashes = new Set<string>();
  const snapshot = await scanCloudPointers(baseUrl, token, fetchFn, options.e2eeKey);
  const currentRev = snapshot.currentRev;
  if (currentRev !== (await readCloudSyncState(repo, baseUrl)).lastRev) {
    throw new Error('云端版本在目录拉取后变化，请重新清理。');
  }
  const sizes = await fetchRecordBlobSizes(baseUrl, token, fetchFn);
  const remainingPointers = new Map(snapshot.items.map(item => [item.entityId, item.hash]));

  const localRecords = await repo.list();
  const pointerLocalMap = new Map(localRecords.map(record => [record.id, record]));
  const pointerUpdates: Array<{entityId: string; revision: string; ciphertext: string; expectedCiphertext: string}> = [];
  onProgress?.('正在将同版本历史大记录指针回缩为内联密文...');
  for (const item of snapshot.items) {
    const local = pointerLocalMap.get(item.entityId);
    if (!local || local.revision !== item.revision || local.kind !== item.kind || Boolean(local.deletedAt) !== item.deleted) continue;
    const compacted = compactRecordSources(local).record;
    const bytes = await encodeCompressedJsonBytes(compacted);
    const ciphertext = await encryptBytes(options.e2eeKey, bytes, `item:${item.entityId}`);
    if (ciphertext.length > 700_000 || ciphertext.length >= (sizes.get(item.hash)?.chunkBytes ?? 0)) continue;
    pointerUpdates.push({entityId: item.entityId, revision: item.revision, ciphertext, expectedCiphertext: item.ciphertext});
  }
  let pointerIndex = 0;
  pointerUpdates.sort((a, b) => a.ciphertext.length - b.ciphertext.length);
  let pointerBatchSize = 5;
  while (pointerIndex < pointerUpdates.length) {
    const items: typeof pointerUpdates = [];
    let batchBytes = 0;
    for (const item of pointerUpdates.slice(pointerIndex, pointerIndex + pointerBatchSize)) {
      const bytes = item.ciphertext.length + item.expectedCiphertext.length + 256;
      if (items.length && batchBytes + bytes > 400_000) break;
      items.push(item);
      batchBytes += bytes;
    }
    const response = await fetchFn(endpoint(baseUrl, '/api/sync/gc'), {
      method: 'POST', headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
      body: JSON.stringify({action: 'compactItems', allowPointerInline: true, items}),
    });
    if (!response.ok) {
      if (items.length > 1 && [413, 500, 503, 507].includes(response.status)) {
        pointerBatchSize = 1;
        continue;
      }
      if (response.status === 507) {
        // Keep this pointer live, but still release already-unreferenced blobs.
        // A later GC pass can retry inlining once the database has free pages.
        deferredPointerItems++;
        pointerIndex += items.length;
        onProgress?.('云端空间不足，暂缓当前指针回缩，继续清理已有孤立分块...');
        continue;
      }
      throw new Error(`云端指针回缩失败（HTTP ${response.status}）`);
    }
    const result = await response.json() as {compactedEntityIds?: string[]; freedBytes?: number};
    const succeeded = new Set(result.compactedEntityIds ?? []);
    for (const item of items) {
      if (!succeeded.has(item.entityId)) continue;
      remainingPointers.delete(item.entityId);
      inlinedPointerItems++;
    }
    freedBytes += Number(result.freedBytes ?? 0);
    pointerIndex += items.length;
  }
  // A hash can be shared: retain it until ALL referencing pointers were inlined.
  for (const hash of remainingPointers.values()) keepHashes.add(hash);
  const gcState = await readCloudSyncState(repo, baseUrl);
  gcState.payloadBlobHashes = Object.fromEntries(remainingPointers);
  await writeCloudSyncState(repo, baseUrl, gcState);
  for (const h of extractBlobHashes(localRecords)) {
    keepHashes.add(h.toLowerCase());
  }
  const uiSettings = await repo.setting<{background?: string}>('uiSettings').catch(() => undefined);
  if (uiSettings?.background) {
    const bgHash = blobHashFromUri(uiSettings.background);
    if (bgHash) keepHashes.add(bgHash.toLowerCase());
  }

  onProgress?.('正在清理历史孤立大记录与过期无引用图片...');
  const keepList = [...keepHashes];
  while (true) {
    const res = await postGcWithShrink<{
      deletedChunks: number;
      deletedBlobs: number;
      freedBytes: number;
      hasMore: boolean;
    }>(
      baseUrl,
      token,
      fetchFn,
      batchSize => ({
        action: 'pruneOrphanBlobs',
        baseRev: currentRev,
        keepHashes: keepList,
        ...(options.mediaGraceMs !== undefined ? {mediaGraceMs: options.mediaGraceMs} : {}),
        batchSize,
      }),
      20
    );
    deletedOrphanChunks += Number(res.deletedChunks ?? 0);
    deletedOrphanBlobs += Number(res.deletedBlobs ?? 0);
    freedBytes += Number(res.freedBytes ?? 0);
    if (!res.hasMore || (Number(res.deletedChunks ?? 0) === 0 && Number(res.deletedBlobs ?? 0) === 0)) break;
  }

  onProgress?.('正在无损重压缩云端历史膨胀记录...');
  const bloatedRes = await fetchFn(endpoint(baseUrl, '/api/sync/storage?mode=bloated&minBytes=50000&limit=500'), {
    method: 'GET',
    headers: {'X-Device-Token': token},
  });
  if (bloatedRes.ok) {
    const bloatedData = (await bloatedRes.json()) as {
      items: Array<{entityId: string; kind: string; revision: string; deleted: boolean; ciphertextBytes: number}>;
    };
    const localMap = new Map(localRecords.map(r => [r.id, r]));
    const compactUpdates: Array<{entityId: string; revision: string; ciphertext: string}> = [];

    for (const item of bloatedData.items ?? []) {
      const local = localMap.get(item.entityId);
      if (!local || local.revision !== item.revision) continue;
      const compacted = compactRecordSources(local).record;
      const bytes = await encodeCompressedJsonBytes(compacted);
      const newCiphertext = await encryptBytes(options.e2eeKey, bytes, `item:${local.id}`);
      if (newCiphertext.length <= 700_000 && newCiphertext.length < Math.floor(item.ciphertextBytes * 0.9)) {
        compactUpdates.push({
          entityId: local.id,
          revision: local.revision,
          ciphertext: newCiphertext,
        });
      }
    }

    let idx = 0;
    let compactBatch = 5;
    while (idx < compactUpdates.length) {
      const slice = compactUpdates.slice(idx, idx + compactBatch);
      const gcRes = await fetchFn(endpoint(baseUrl, '/api/sync/gc'), {
        method: 'POST',
        headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
        body: JSON.stringify({action: 'compactItems', items: slice}),
      });
      if (gcRes.ok) {
        const gcData = (await gcRes.json()) as {compacted?: number; freedBytes?: number};
        compactedItems += Number(gcData.compacted ?? 0);
        freedBytes += Number(gcData.freedBytes ?? 0);
        idx += slice.length;
      } else if (compactBatch > 1) {
        compactBatch = 1;
      } else {
        // Skip single failing item cleanly so GC still completes
        idx += 1;
      }
    }
  }

  onProgress?.('正在尝试回收云端数据库空闲页...');
  let vacuumed = false;
  try {
    const vacRes = await fetchFn(endpoint(baseUrl, '/api/sync/gc'), {
      method: 'POST',
      headers: {'Content-Type': 'application/json', 'X-Device-Token': token},
      body: JSON.stringify({action: 'vacuum'}),
    });
    if (vacRes.ok) {
      const vacData = (await vacRes.json()) as {vacuumed?: boolean};
      vacuumed = Boolean(vacData.vacuumed);
    }
  } catch {
    // Vacuum is best-effort only
  }

  const after = await fetchCloudStorageReport({syncBaseUrl: baseUrl, deviceToken: token, fetchImpl: fetchFn, e2eeKey: options.e2eeKey});
  const netFreedBytes = before.estimatedTotalBytes - after.estimatedTotalBytes;
  return {
    before,
    after,
    deletedIncompleteChunks,
    deletedOrphanChunks,
    deletedOrphanBlobs,
    compactedItems,
    inlinedPointerItems,
    deferredPointerItems,
    freedBytes: Math.max(0, netFreedBytes),
    storageGrowthBytes: Math.max(0, -netFreedBytes),
    vacuumed,
  };
}

/**
 * Battery-friendly background sync scheduler:
 * - Pauses timers when `document.visibilityState === 'hidden'`.
 * - Immediately triggers a sync round when returning to foreground or coming online.
 * - Uses exponential backoff on transient failures.
 */
export function createCloudSyncController(options: {
  run: () => Promise<void>;
  baseIntervalMs?: number;
  maxBackoffMs?: number;
  onError?: (err: unknown) => void;
}) {
  const baseMs = options.baseIntervalMs ?? 20_000;
  const maxMs = options.maxBackoffMs ?? 5 * 60_000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let inFlight = false;
  let failures = 0;

  const isHidden = () =>
    typeof document !== 'undefined' && document.visibilityState === 'hidden';

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const scheduleNext = () => {
    clearTimer();
    if (stopped || isHidden()) return;
    const delay = Math.min(maxMs, baseMs * Math.pow(2, Math.min(failures, 5)));
    timer = setTimeout(() => {
      void tick();
    }, delay);
  };

  const tick = async () => {
    if (stopped || inFlight || isHidden()) return;
    inFlight = true;
    clearTimer();
    try {
      await options.run();
      failures = 0;
    } catch (err) {
      failures++;
      options.onError?.(err);
    } finally {
      inFlight = false;
      scheduleNext();
    }
  };

  const onVisibility = () => {
    if (stopped) return;
    if (isHidden()) {
      clearTimer();
    } else {
      void tick();
    }
  };

  const onOnline = () => {
    if (!stopped && !isHidden()) void tick();
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onVisibility);
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('online', onOnline);
  }

  scheduleNext();

  return {
    triggerNow: () => void tick(),
    stop: () => {
      stopped = true;
      clearTimer();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVisibility);
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener('online', onOnline);
      }
    },
  };
}
