/**
 * M4 P1-2: Application-level Cloud Sync Runtime.
 *
 * Lives at workspace/module scope (independent of Settings modal mount/unmount):
 * - Keeps the unlocked E2EE CryptoKey in memory across modal close/reopen.
 * - Shares a single-flight mutex between manual sync and scheduled polling.
 * - Propagates errors to the backoff scheduler so transient failures actually back off
 *   (20s -> 40s -> 80s -> 160s -> 300s) instead of hammering the server every 20s.
 * - Pauses automatically when `document.visibilityState === 'hidden'`, offline, or when
 *   transport mode switches to `'lan'`.
 */

import type {Repository} from '../data/repository';
import {verifyE2eeCheck} from './cloud-crypto';
import {
  CLOUD_SYNC_MODE_KEY,
  cloudSyncRound,
  compactAndGcCloudStorage,
  fetchCloudStorageReport,
  pairCloudDevice,
  readCloudSyncState,
  readSyncTransportMode,
  revokeCloudDevice,
  unlockCloudE2ee,
  type CloudGcSummary,
  type CloudPairResult,
  type CloudStorageReport,
  type CloudSyncRoundResult,
} from './cloud-sync';
import {
  normalizeCloudSyncBaseUrl,
  readCloudDeviceToken,
  readCloudSyncBaseUrl,
  removeCloudDeviceToken,
  writeCloudSyncBaseUrl,
} from './endpoints';

export function cloudE2eeKeyStorageKey(baseUrl: string): string {
  const normalized = baseUrl ? normalizeCloudSyncBaseUrl(baseUrl) : 'same-origin';
  return `cloudE2eeKey:${normalized}`;
}

function isValidNonExtractableCryptoKey(value: unknown): value is CryptoKey {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<CryptoKey>;
  if (candidate.extractable !== false) return false;
  if (candidate.type !== 'secret') return false;
  if (
    !Array.isArray(candidate.usages) ||
    !candidate.usages.includes('encrypt') ||
    !candidate.usages.includes('decrypt')
  ) {
    return false;
  }
  const alg = candidate.algorithm as {name?: string} | undefined;
  return alg?.name === 'AES-GCM';
}

function isE2eeKeyMismatchError(msg: string): boolean {
  return (
    msg.includes('端到端加密口令与云端不匹配') ||
    msg.includes('端到端加密口令或恢复密钥不正确') ||
    msg.includes('密文解密失败')
  );
}

export interface CloudRuntimeStatus {
  syncBase: string;
  paired: boolean;
  unlocked: boolean;
  rememberedOnDevice: boolean;
  autoPoll: boolean;
  running: boolean;
  lastRev: number;
  lastSyncedAt: string;
  lastSummary: string;
  status: string;
  generatedRecovery: string;
  failures: number;
  nextRetryAt: string;
  /** True when paired but cloud vault has not yet initialized E2EE salt/check */
  needsVaultInit: boolean;
  /** True when the user paired in this page session and masterKey is available in memory for dual-key check */
  hasSessionMasterKey: boolean;
}

export class CloudSyncRuntime {
  private repo: Repository | null = null;
  private e2eeKey: CryptoKey | null = null;
  private e2eeInit: {e2eeSalt: string; e2eeCheck: string} | undefined = undefined;
  private sessionMasterKey: string | null = null;
  private meta: {currentRev: number; e2eeSalt: string | null; e2eeCheck: string | null} = {
    currentRev: 0,
    e2eeSalt: null,
    e2eeCheck: null,
  };
  private fetchImpl: typeof fetch | undefined = undefined;
  private baseIntervalMs = 20_000;
  private maxBackoffMs = 5 * 60_000;

  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<CloudSyncRoundResult | null> | null = null;
  private gcActive = false;
  private unsubscribeRepo: (() => void) | null = null;
  private listeners = new Set<() => void>();
  private boundEvents = false;
  private lockEpoch = 0;

  private state: CloudRuntimeStatus = {
    syncBase: '',
    paired: false,
    unlocked: false,
    rememberedOnDevice: false,
    autoPoll: true,
    running: false,
    lastRev: 0,
    lastSyncedAt: '',
    lastSummary: '',
    status: '',
    generatedRecovery: '',
    failures: 0,
    nextRetryAt: '',
    needsVaultInit: false,
    hasSessionMasterKey: false,
  };

  attach(
    repo: Repository,
    options?: {fetchImpl?: typeof fetch; baseIntervalMs?: number; maxBackoffMs?: number}
  ): void {
    if (options?.fetchImpl !== undefined) this.fetchImpl = options.fetchImpl;
    if (options?.baseIntervalMs !== undefined) this.baseIntervalMs = options.baseIntervalMs;
    if (options?.maxBackoffMs !== undefined) this.maxBackoffMs = options.maxBackoffMs;

    if (this.repo !== repo) {
      this.unsubscribeRepo?.();
      this.repo = repo;
      this.unsubscribeRepo = repo.onChange(() => {
        if (!this.inFlight && this.canAutoPoll()) {
          this.schedule(1500);
        }
      });
    }

    this.bindGlobalEvents();
    void this.refreshFromStorage();
  }

  dispose(): void {
    this.lockEpoch++;
    this.clearTimer();
    this.unsubscribeRepo?.();
    this.unsubscribeRepo = null;
    this.unbindGlobalEvents();
    this.repo = null;
    this.e2eeKey = null;
    this.e2eeInit = undefined;
    this.sessionMasterKey = null;
    this.inFlight = null;
    this.update({
      unlocked: false,
      rememberedOnDevice: false,
      running: false,
      failures: 0,
      nextRetryAt: '',
      hasSessionMasterKey: false,
    });
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): CloudRuntimeStatus {
    return {...this.state};
  }

  /** Returns the in-memory non-extractable E2EE context for on-demand vector cloud sync when unlocked. */
  getUnlockedContext(): {e2eeKey: CryptoKey; syncBaseUrl: string; fetchImpl?: typeof fetch} | null {
    if (!this.e2eeKey || !this.state.paired || !this.state.unlocked) return null;
    return {
      e2eeKey: this.e2eeKey,
      syncBaseUrl: readCloudSyncBaseUrl(),
      fetchImpl: this.fetchImpl,
    };
  }

  private update(patch: Partial<CloudRuntimeStatus>): void {
    this.state = {...this.state, ...patch};
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private isHidden(): boolean {
    return typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }

  private isOffline(): boolean {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  }

  private canAutoPoll(): boolean {
    return Boolean(
      this.repo &&
        this.e2eeKey &&
        this.state.paired &&
        this.state.unlocked &&
        this.state.autoPoll &&
        !this.gcActive &&
        readSyncTransportMode() === 'cloud' &&
        !this.isHidden() &&
        !this.isOffline()
    );
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private schedule(delayMs?: number): void {
    this.clearTimer();
    if (!this.canAutoPoll()) return;
    const ms =
      delayMs !== undefined
        ? delayMs
        : Math.min(this.maxBackoffMs, this.baseIntervalMs * Math.pow(2, Math.min(this.state.failures, 5)));
    if (this.state.failures > 0 && delayMs === undefined) {
      this.update({nextRetryAt: new Date(Date.now() + ms).toISOString()});
    }
    this.timer = setTimeout(() => {
      void this.syncNow({pullOnly: false, fromScheduler: true});
    }, ms);
  }

  private readonly onVisibility = () => {
    if (this.isHidden()) {
      this.clearTimer();
      return;
    }
    if (this.canAutoPoll()) {
      this.schedule(0);
    }
  };

  private readonly onOnline = () => {
    if (this.canAutoPoll()) {
      this.update({failures: 0, nextRetryAt: ''});
      this.schedule(0);
    }
  };

  private readonly onSettingsChanged = (event?: Event) => {
    if (
      event instanceof StorageEvent &&
      event.key !== null &&
      event.key !== CLOUD_SYNC_MODE_KEY
    ) {
      return;
    }
    if (readSyncTransportMode() !== 'cloud') {
      this.clearTimer();
      this.update({nextRetryAt: ''});
      return;
    }
    if (this.canAutoPoll()) {
      this.schedule(0);
    }
  };

  private bindGlobalEvents(): void {
    if (this.boundEvents) return;
    this.boundEvents = true;
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', this.onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('online', this.onOnline);
      window.addEventListener('storage', this.onSettingsChanged);
      window.addEventListener('auto-sync-settings', this.onSettingsChanged);
    }
  }

  private unbindGlobalEvents(): void {
    if (!this.boundEvents) return;
    this.boundEvents = false;
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.onVisibility);
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('online', this.onOnline);
      window.removeEventListener('storage', this.onSettingsChanged);
      window.removeEventListener('auto-sync-settings', this.onSettingsChanged);
    }
  }

  private async persistRememberedKey(base: string, key: CryptoKey): Promise<void> {
    if (!this.repo) return;
    if (!isValidNonExtractableCryptoKey(key)) {
      throw new Error('拒绝持久化可导出或无效的端到端密钥。');
    }
    await this.repo.setSetting(cloudE2eeKeyStorageKey(base), key, true);
  }

  private async clearRememberedKey(base: string): Promise<void> {
    if (!this.repo) return;
    await this.repo.deleteSetting(cloudE2eeKeyStorageKey(base), true).catch(() => {});
  }

  async refreshFromStorage(): Promise<void> {
    const epoch = this.lockEpoch;
    const base = readCloudSyncBaseUrl();
    const paired = Boolean(readCloudDeviceToken(base));
    let lastRev = this.state.lastRev;
    let lastSyncedAt = this.state.lastSyncedAt;
    let restored = false;
    let rememberedOnDevice: boolean | undefined = undefined;
    let invalidatedMessage = '';
    if (this.repo) {
      const st = await readCloudSyncState(this.repo, base);
      lastRev = st.lastRev;
      lastSyncedAt = st.lastSyncedAt ?? '';
      if (st.e2eeSalt && st.e2eeCheck) {
        this.meta = {currentRev: st.lastRev, e2eeSalt: st.e2eeSalt, e2eeCheck: st.e2eeCheck};
      }
      if (paired && !this.e2eeKey && this.lockEpoch === epoch && this.repo) {
        const saved = await this.repo.setting<unknown>(cloudE2eeKeyStorageKey(base), true).catch(() => undefined);
        if (saved !== undefined && this.lockEpoch === epoch && this.repo && !this.e2eeKey) {
          if (!isValidNonExtractableCryptoKey(saved)) {
            await this.clearRememberedKey(base);
            rememberedOnDevice = false;
          } else {
            const checkEnvelope = st.e2eeCheck ?? this.meta.e2eeCheck;
            const valid = checkEnvelope ? await verifyE2eeCheck(saved, checkEnvelope) : true;
            if (this.lockEpoch === epoch && this.repo && !this.e2eeKey) {
              if (valid) {
                this.e2eeKey = saved;
                restored = true;
                rememberedOnDevice = true;
              } else {
                await this.clearRememberedKey(base);
                rememberedOnDevice = false;
                invalidatedMessage = '本机记住的端到端密钥已失效，已自动清除，请重新输入口令解锁。';
              }
            }
          }
        }
      }
    }
    const nextRemembered =
      !paired || !this.e2eeKey
        ? false
        : rememberedOnDevice !== undefined
          ? rememberedOnDevice
          : this.state.rememberedOnDevice;
    this.update({
      syncBase: base,
      paired,
      unlocked: Boolean(this.e2eeKey),
      rememberedOnDevice: nextRemembered,
      lastRev,
      lastSyncedAt,
      needsVaultInit: paired && !this.meta.e2eeSalt,
      hasSessionMasterKey: Boolean(this.sessionMasterKey),
      ...(invalidatedMessage ? {status: invalidatedMessage} : {}),
    });
    if (restored && this.canAutoPoll()) {
      this.schedule(0);
    }
  }

  setAutoPoll(enabled: boolean): void {
    this.update({autoPoll: enabled, nextRetryAt: ''});
    if (enabled && this.canAutoPoll()) {
      this.schedule(0);
    } else {
      this.clearTimer();
    }
  }

  dismissGeneratedRecovery(): void {
    this.update({generatedRecovery: ''});
  }

  async lockKey(): Promise<void> {
    this.lockEpoch++;
    this.clearTimer();
    this.e2eeKey = null;
    this.e2eeInit = undefined;
    const base = readCloudSyncBaseUrl();
    await this.clearRememberedKey(base);
    this.update({
      unlocked: false,
      rememberedOnDevice: false,
      nextRetryAt: '',
      status: '已锁定本机端到端密钥，并已清除本机记住的密钥。',
    });
  }

  async resetPairingUi(): Promise<void> {
    this.lockEpoch++;
    this.clearTimer();
    this.e2eeKey = null;
    this.e2eeInit = undefined;
    this.sessionMasterKey = null;
    const base = readCloudSyncBaseUrl();
    await this.clearRememberedKey(base);
    this.update({
      paired: false,
      unlocked: false,
      rememberedOnDevice: false,
      hasSessionMasterKey: false,
      status: '已清除本机记住的密钥，可重新填写配对主密码以更换令牌。',
    });
  }

  async pair(options: {syncBase: string; masterKey: string; deviceName: string}): Promise<CloudPairResult> {
    if (!this.repo) throw new Error('云同步运行时未初始化。');
    this.update({running: true, status: ''});
    try {
      const savedBase = writeCloudSyncBaseUrl(options.syncBase);
      const res = await pairCloudDevice({
        repo: this.repo,
        masterKey: options.masterKey,
        deviceName: options.deviceName,
        syncBaseUrl: savedBase,
        fetchImpl: this.fetchImpl,
      });
      this.meta = res.meta;
      this.sessionMasterKey = options.masterKey.trim();
      this.update({
        syncBase: savedBase,
        paired: true,
        lastRev: res.meta.currentRev,
        needsVaultInit: !res.meta.e2eeSalt,
        hasSessionMasterKey: true,
        status: res.meta.e2eeSalt
          ? '配对成功！云端已有加密数据，请在下方输入端到端加密口令（或恢复密钥）解锁并拉取。'
          : '配对成功！当前为全新云端保险库，请在下方设置端到端加密口令（须与配对主密码不同）。',
      });
      return res;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.update({status: msg});
      throw err;
    } finally {
      this.update({running: false});
    }
  }

  async unlockAndSync(options: {
    passphrase?: string;
    recoveryKey?: string;
    confirmMasterKey?: string;
    iterations?: number;
    rememberOnDevice?: boolean;
  }): Promise<CloudSyncRoundResult | null> {
    if (!this.repo) throw new Error('云同步运行时未初始化。');
    this.update({running: true, status: ''});
    try {
      const base = readCloudSyncBaseUrl();
      const token = readCloudDeviceToken(base);
      if (!token) throw new Error('请先完成设备配对。');

      // Always probe latest cloud meta when e2eeSalt is unknown so concurrent vault init is detected.
      // P1-3: NEVER swallow probe errors or silently downgrade an existing vault into a new vault!
      if (!this.meta.e2eeSalt) {
        const fetchFn = this.fetchImpl ?? fetch;
        const pullMetaRes = await fetchFn(`${base}/api/sync/pull?afterRev=0&limit=1`, {
          headers: {'X-Device-Token': token},
        });
        const pullMeta = (await pullMetaRes.json().catch(() => ({}))) as {
          error?: string;
          currentRev?: number;
          e2eeSalt?: string | null;
          e2eeCheck?: string | null;
        };
        if (!pullMetaRes.ok) {
          throw new Error(pullMeta.error ?? `无法连接云端校验保险库状态（HTTP ${pullMetaRes.status}），请检查网络或重新配对。`);
        }
        this.meta = {
          currentRev: Number(pullMeta.currentRev ?? 0),
          e2eeSalt: pullMeta.e2eeSalt ?? null,
          e2eeCheck: pullMeta.e2eeCheck ?? null,
        };
      }

      const masterKeyForCheck = options.confirmMasterKey?.trim() || this.sessionMasterKey || '';
      const bundle = await unlockCloudE2ee({
        passphrase: options.passphrase,
        recoveryKey: options.recoveryKey,
        masterKeyForCheck,
        meta: this.meta,
        iterations: options.iterations,
      });

      this.e2eeKey = bundle.key;
      this.e2eeInit = bundle.e2eeInit;
      this.sessionMasterKey = null; // Wipe from memory once dual-key check passed

      let rememberedOnDevice = false;
      if (options.rememberOnDevice) {
        await this.persistRememberedKey(base, bundle.key);
        rememberedOnDevice = true;
      } else {
        await this.clearRememberedKey(base);
      }

      this.update({
        unlocked: true,
        rememberedOnDevice,
        needsVaultInit: false,
        hasSessionMasterKey: false,
        generatedRecovery: bundle.isNewVault && bundle.recoveryKey ? bundle.recoveryKey : this.state.generatedRecovery,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.update({running: false, status: msg});
      throw err;
    }

    // Release running flag and run through the shared mutex syncNow()
    this.update({running: false});
    return this.syncNow({pullOnly: false, fromScheduler: false});
  }

  /**
   * Shared single-flight sync execution used by BOTH manual clicks and periodic polling.
   * Properly increments `failures` and schedules exponential backoff on errors.
   */
  async syncNow(options: {pullOnly?: boolean; fromScheduler?: boolean} = {}): Promise<CloudSyncRoundResult | null> {
    if (!this.repo || !this.e2eeKey || this.gcActive) return null;
    if (options.fromScheduler && !this.canAutoPoll()) return null;

    // Shared mutex: if a sync round is already in flight, reuse/skip cleanly instead of overlapping
    if (this.inFlight) {
      return this.inFlight;
    }

    this.clearTimer();
    const runPromise = (async (): Promise<CloudSyncRoundResult | null> => {
      this.update({running: true});
      const base = readCloudSyncBaseUrl();
      try {
        const result = await cloudSyncRound(this.repo!, {
          syncBaseUrl: base,
          e2eeKey: this.e2eeKey!,
          e2eeInit: this.e2eeInit,
          pullOnly: options.pullOnly,
          fetchImpl: this.fetchImpl,
        });
        this.e2eeInit = undefined;
        const blobWarn = result.blobsFailed > 0 ? ` · 图片待重试 ${result.blobsFailed}` : '';
        const conflictNote = result.conflictsResolved > 0 ? ` · 合并冲突 ${result.conflictsResolved}` : '';
        this.update({
          failures: 0,
          nextRetryAt: '',
          lastRev: result.currentRev,
          lastSyncedAt: new Date().toISOString(),
          lastSummary: `拉取 ${result.pulled} 条 · 推送 ${result.pushed} 条 · 图片↑${result.blobsUploaded}/↓${result.blobsDownloaded}${blobWarn}${conflictNote}`,
          status: `云端同步完成（当前版本 rev ${result.currentRev}）`,
        });
        return result;
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (isE2eeKeyMismatchError(msg)) {
          this.lockEpoch++;
          this.clearTimer();
          this.e2eeKey = null;
          this.e2eeInit = undefined;
          await this.clearRememberedKey(base);
          this.update({
            unlocked: false,
            rememberedOnDevice: false,
            failures: 0,
            nextRetryAt: '',
            status: '云端端到端加密口令已变更或不匹配，已自动清除本机记住的密钥并锁定，请重新输入口令解锁。',
          });
          if (!options.fromScheduler) {
            throw err;
          }
          return null;
        }
        const persisted = this.repo ? await readCloudSyncState(this.repo, base).catch(() => null) : null;
        const nextFailures = this.state.failures + 1;
        this.update({
          failures: nextFailures,
          ...(persisted
            ? {
                lastRev: persisted.lastRev,
                lastSyncedAt: persisted.lastSyncedAt ?? this.state.lastSyncedAt,
              }
            : {}),
          status: `${msg}（第 ${nextFailures} 次失败，已启用退避重试）`,
        });
        if (!options.fromScheduler) {
          throw err;
        }
        return null;
      } finally {
        this.inFlight = null;
        this.update({running: false});
        if (this.canAutoPoll()) {
          this.schedule();
        }
      }
    })();

    this.inFlight = runPromise;
    return runPromise;
  }

  async inspectCloudStorage(): Promise<CloudStorageReport> {
    const base = readCloudSyncBaseUrl();
    return fetchCloudStorageReport({
      syncBaseUrl: base,
      fetchImpl: this.fetchImpl,
      e2eeKey: this.e2eeKey ?? undefined,
    });
  }

  async cleanupCloudStorage(onProgress?: (msg: string) => void): Promise<CloudGcSummary> {
    if (!this.repo || !this.e2eeKey) {
      throw new Error('请先解锁端到端加密后再执行云端存储清理。');
    }
    if (this.inFlight || this.gcActive) {
      throw new Error('正在同步或清理中，请稍候再试。');
    }

    this.gcActive = true;
    this.clearTimer();
    this.update({running: true});
    const base = readCloudSyncBaseUrl();
    try {
      const summary = await compactAndGcCloudStorage(this.repo, {
        syncBaseUrl: base,
        e2eeKey: this.e2eeKey,
        fetchImpl: this.fetchImpl,
        onProgress,
      });
      const persisted = await readCloudSyncState(this.repo, base).catch(() => null);
      const beforeMb = (summary.before.estimatedTotalBytes / (1024 * 1024)).toFixed(2);
      const afterMb = (summary.after.estimatedTotalBytes / (1024 * 1024)).toFixed(2);
      const freedMb = (summary.freedBytes / (1024 * 1024)).toFixed(2);
      const spaceChange = summary.storageGrowthBytes
        ? `估算占用增加约 ${(summary.storageGrowthBytes / (1024 * 1024)).toFixed(2)} MB`
        : `净释放约 ${freedMb} MB`;
      this.update({
        failures: 0,
        nextRetryAt: '',
        ...(persisted
          ? {
              lastRev: persisted.lastRev,
              lastSyncedAt: persisted.lastSyncedAt ?? this.state.lastSyncedAt,
            }
          : {}),
        status: `云端清理完成：估算占用从 ${beforeMb} MB 变为 ${afterMb} MB（${spaceChange}，清理残余分块 ${summary.deletedIncompleteChunks + summary.deletedOrphanChunks} 个、孤立大对象 ${summary.deletedOrphanBlobs} 个、重压缩记录 ${summary.compactedItems} 条、指针回缩 ${summary.inlinedPointerItems} 条）${summary.deferredPointerItems ? `；空间不足，暂缓回缩 ${summary.deferredPointerItems} 条，可稍后再次清理。` : ''}`,
      });
      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.update({status: msg});
      throw err;
    } finally {
      this.gcActive = false;
      this.update({running: false});
      if (this.canAutoPoll()) {
        this.schedule();
      }
    }
  }

  async revokeDevice(targetDeviceId: string, isSelf: boolean): Promise<void> {
    const base = readCloudSyncBaseUrl();
    await revokeCloudDevice({
      deviceId: targetDeviceId,
      isSelf,
      syncBaseUrl: base,
      fetchImpl: this.fetchImpl,
    });
    if (isSelf) {
      this.lockEpoch++;
      this.clearTimer();
      removeCloudDeviceToken(base);
      await this.clearRememberedKey(base);
      this.e2eeKey = null;
      this.e2eeInit = undefined;
      this.sessionMasterKey = null;
      this.update({
        paired: false,
        unlocked: false,
        rememberedOnDevice: false,
        hasSessionMasterKey: false,
        status: '已吊销本机云端令牌并清除本机记住的密钥，如需继续使用请重新配对。',
      });
    } else {
      this.update({status: `已吊销设备 ${targetDeviceId.slice(0, 8)} 的云端访问权限。`});
    }
  }
}

export const cloudSyncRuntime = new CloudSyncRuntime();
