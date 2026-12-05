import type {RecordEntity} from '../core/models';
import type {Repository} from '../data/repository';
import {fallbackSha256} from './chunk-transfer';
import {indexSources} from './index-sources';
import {
  defaultRag,
  expandIndexSources,
  matchesEmbedding,
  sameSource,
  vectorSourceSignature,
  type IndexSource,
  type RagConfig,
  type VectorIndex,
  type VectorIndexDraft,
  type VectorItem,
} from './rag';
import {embeddingIdentity} from './retrieval-connection';

const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
export const MAX_TRANSFER_VECTOR_ITEMS = 50_000;
export const MAX_TRANSFER_VECTOR_DIMENSIONS = 16_384;

export interface PublishedVectorTransferItem {
  id: string;
  sourceId?: string;
  chunk?: number;
  scope: string;
  sourceSignature: string;
  contentSignature?: string;
  dimensions: number;
  vector: number[];
}

export interface PublishedVectorBundle {
  version: 1;
  model: string;
  embedUrl: string;
  embeddingIdentity: string;
  builtAt: string;
  dimensions: number;
  items: PublishedVectorTransferItem[];
}

export interface VectorBackupPreview {
  available: boolean;
  model: string;
  embedUrl: string;
  embeddingIdentity: string;
  itemCount: number;
  dimensions: number;
  estimatedBytes: number;
  builtAt: string;
  matchesCurrentConfig: boolean;
  hasDraft: boolean;
  draftItemCount: number;
}

export interface VectorMergeStats {
  totalIncoming: number;
  matched: number;
  imported: number;
  reusedLocal: number;
  skippedIncompatibleModel: number;
  skippedIncompatibleDimension: number;
  skippedMissingOrModifiedSource: number;
  skippedInvalidVector: number;
  totalPublishedAfter: number;
  preservedLocalDraft: boolean;
  draftItemCount: number;
}

export interface VectorMergePlan {
  nextIndex: VectorIndex | null;
  willWrite: boolean;
  sourceModel: string;
  targetModel: string;
  stats: VectorMergeStats;
}

const encoder = new TextEncoder();

export function isValidVector(value: unknown): value is number[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= MAX_TRANSFER_VECTOR_DIMENSIONS &&
    value.every(n => typeof n === 'number' && Number.isFinite(n))
  );
}

/** Content-only signature used alongside exact sourceSignature when copy-restore remaps IDs. */
export function vectorContentSignature(source: Pick<IndexSource, 'text' | 'keywords'>): string {
  return fallbackSha256(encoder.encode(JSON.stringify([source.text, source.keywords ?? []])).buffer as ArrayBuffer);
}

export function formatVectorBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

/**
 * Extract a clean, portable bundle from ONLY the published official `vectorIndex`.
 * Never includes API keys, unfinished `vectorIndexDraft`, or invalid/stale entries.
 */
export function buildPublishedVectorBundle(
  records: RecordEntity[],
  publishedIndex: VectorIndex | undefined,
  ragConfig?: RagConfig,
): PublishedVectorBundle | null {
  if (!publishedIndex || !Array.isArray(publishedIndex.items) || !publishedIndex.items.length) {
    return null;
  }
  const liveSources = expandIndexSources(indexSources(records));
  const liveById = new Map(liveSources.map(source => [source.id, source] as const));

  let dimensions: number | undefined;
  const items: PublishedVectorTransferItem[] = [];
  const seen = new Set<string>();

  for (const row of publishedIndex.items) {
    if (!row || typeof row.id !== 'string' || seen.has(row.id)) continue;
    const live = liveById.get(row.id);
    if (!live || !sameSource(row, live) || !isValidVector(row.vector)) continue;
    if (dimensions !== undefined && row.vector.length !== dimensions) continue;
    dimensions ??= row.vector.length;
    seen.add(row.id);
    items.push({
      id: live.id,
      ...(live.sourceId !== undefined ? {sourceId: live.sourceId} : {}),
      ...(live.chunk !== undefined ? {chunk: live.chunk} : {}),
      scope: live.scope,
      sourceSignature: vectorSourceSignature(live),
      contentSignature: vectorContentSignature(live),
      dimensions: row.vector.length,
      vector: [...row.vector],
    });
  }

  if (!items.length || !dimensions) return null;

  const resolvedIdentity =
    publishedIndex.embeddingIdentity ||
    (ragConfig && matchesEmbedding(publishedIndex, ragConfig)
      ? embeddingIdentity(ragConfig)
      : JSON.stringify([publishedIndex.embedUrl, publishedIndex.model, 'ollama', '']));

  return {
    version: 1,
    model: publishedIndex.model,
    embedUrl: publishedIndex.embedUrl,
    embeddingIdentity: resolvedIdentity,
    builtAt: publishedIndex.builtAt || '',
    dimensions,
    items,
  };
}

export function estimateVectorBundleBytes(bundle: PublishedVectorBundle | null): number {
  if (!bundle) return 0;
  return encoder.encode(JSON.stringify(bundle)).byteLength;
}

/**
 * Filter a PublishedVectorBundle to only items whose source belongs to the given records
 * (used by partial/selective backup export so unselected chats/characters are never leaked).
 */
export function filterVectorBundleForRecords(
  bundle: PublishedVectorBundle | undefined,
  records: RecordEntity[],
): PublishedVectorBundle | undefined {
  if (!bundle || !bundle.items.length) return undefined;
  const liveSources = expandIndexSources(indexSources(records));
  const liveById = new Map(liveSources.map(source => [source.id, source] as const));
  const filtered = bundle.items.filter(item => {
    const live = liveById.get(item.id);
    return Boolean(live && live.scope === item.scope && vectorSourceSignature(live) === item.sourceSignature);
  });
  if (!filtered.length) return undefined;
  return {
    ...bundle,
    items: filtered,
  };
}

/**
 * Strictly validate an untrusted PublishedVectorBundle (from local JSON backup).
 */
export function validatePublishedVectorBundle(raw: unknown): PublishedVectorBundle {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('备份中的向量索引格式无效。');
  }
  const value = raw as Partial<PublishedVectorBundle>;
  if (value.version !== 1) {
    throw new Error('不支持的向量索引备份版本。');
  }
  if (
    typeof value.model !== 'string' ||
    !value.model.trim() ||
    typeof value.embedUrl !== 'string' ||
    !value.embedUrl.trim() ||
    typeof value.embeddingIdentity !== 'string' ||
    !value.embeddingIdentity.trim()
  ) {
    throw new Error('备份中的向量模型身份不完整。');
  }
  if (
    typeof value.dimensions !== 'number' ||
    !Number.isInteger(value.dimensions) ||
    value.dimensions <= 0 ||
    value.dimensions > MAX_TRANSFER_VECTOR_DIMENSIONS
  ) {
    throw new Error('备份中的向量维度无效。');
  }
  if (!Array.isArray(value.items) || value.items.length > MAX_TRANSFER_VECTOR_ITEMS) {
    throw new Error('备份中的向量条目列表无效或超过 50000 段上限。');
  }

  const seen = new Set<string>();
  const items: PublishedVectorTransferItem[] = [];
  for (const row of value.items) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      throw new Error('备份中的向量条目格式无效。');
    }
    const item = row as Partial<PublishedVectorTransferItem>;
    if (
      typeof item.id !== 'string' ||
      !item.id ||
      seen.has(item.id) ||
      typeof item.scope !== 'string' ||
      !item.scope ||
      typeof item.sourceSignature !== 'string' ||
      !SHA256_HEX_RE.test(item.sourceSignature)
    ) {
      throw new Error('备份中的向量来源标识或签名无效。');
    }
    if (item.sourceId !== undefined && typeof item.sourceId !== 'string') {
      throw new Error('备份中的向量来源 ID 格式无效。');
    }
    if (item.chunk !== undefined && (!Number.isInteger(item.chunk) || item.chunk < 0)) {
      throw new Error('备份中的向量分块序号无效。');
    }
    if (item.contentSignature !== undefined && (typeof item.contentSignature !== 'string' || !SHA256_HEX_RE.test(item.contentSignature))) {
      throw new Error('备份中的向量正文签名格式无效。');
    }
    if (
      !isValidVector(item.vector) ||
      item.dimensions !== item.vector.length
    ) {
      throw new Error('备份中的向量数值或维度无效。');
    }
    seen.add(item.id);
    items.push({
      id: item.id,
      ...(item.sourceId !== undefined ? {sourceId: item.sourceId} : {}),
      ...(item.chunk !== undefined ? {chunk: item.chunk} : {}),
      scope: item.scope,
      sourceSignature: item.sourceSignature,
      ...(item.contentSignature !== undefined ? {contentSignature: item.contentSignature} : {}),
      dimensions: item.vector.length,
      vector: [...item.vector],
    });
  }

  return {
    version: 1,
    model: value.model,
    embedUrl: value.embedUrl,
    embeddingIdentity: value.embeddingIdentity,
    builtAt: typeof value.builtAt === 'string' && value.builtAt ? value.builtAt : new Date().toISOString(),
    dimensions: value.dimensions,
    items,
  };
}

/**
 * Inspect local published vector index for backup export preview.
 * Reports model, chunk count, dimensions, estimated size, and local unfinished draft warning.
 */
export async function inspectVectorIndexBackupPreview(repository: Repository): Promise<VectorBackupPreview> {
  const [records, ragConfig, publishedIndex, draftState] = await Promise.all([
    repository.list(),
    repository.setting<RagConfig>('ragConfig'),
    repository.setting<VectorIndex>('vectorIndex'),
    repository.indexProgressState<VectorIndexDraft>(),
  ]);
  const effectiveRag = ragConfig ?? defaultRag;
  const draftItemCount = draftState.value?.items?.length ?? 0;
  const bundle = buildPublishedVectorBundle(records, publishedIndex, effectiveRag);

  if (!bundle) {
    return {
      available: false,
      model: publishedIndex?.model ?? effectiveRag.model,
      embedUrl: publishedIndex?.embedUrl ?? effectiveRag.embedUrl,
      embeddingIdentity: publishedIndex?.embeddingIdentity ?? embeddingIdentity(effectiveRag),
      itemCount: 0,
      dimensions: 0,
      estimatedBytes: 0,
      builtAt: publishedIndex?.builtAt ?? '',
      matchesCurrentConfig: Boolean(publishedIndex && matchesEmbedding(publishedIndex, effectiveRag)),
      hasDraft: draftItemCount > 0,
      draftItemCount,
    };
  }

  return {
    available: true,
    model: bundle.model,
    embedUrl: bundle.embedUrl,
    embeddingIdentity: bundle.embeddingIdentity,
    itemCount: bundle.items.length,
    dimensions: bundle.dimensions,
    estimatedBytes: estimateVectorBundleBytes(bundle),
    builtAt: bundle.builtAt,
    matchesCurrentConfig: matchesEmbedding(bundle, effectiveRag),
    hasDraft: draftItemCount > 0,
    draftItemCount,
  };
}

function remapScope(scope: string, identityMap: ReadonlyMap<string, string>): string {
  if (scope === 'world') return 'world';
  if (scope.startsWith('memory:')) {
    const ownerId = scope.slice('memory:'.length);
    return 'memory:' + (identityMap.get(ownerId) ?? ownerId);
  }
  return identityMap.get(scope) ?? scope;
}

function remapSourceId(id: string, identityMap: ReadonlyMap<string, string>): string {
  // Handle optional trailing #chunk:<n>
  const chunkMatch = /^(.*)(#chunk:\d+)$/.exec(id);
  const withoutChunk = chunkMatch ? chunkMatch[1] : id;
  const chunkSuffix = chunkMatch ? chunkMatch[2] : '';

  // Handle scene:<sessionId>
  if (withoutChunk.startsWith('scene:')) {
    const rawSessionId = withoutChunk.slice('scene:'.length);
    const mapped = identityMap.get(rawSessionId) ?? rawSessionId;
    return `scene:${mapped}${chunkSuffix}`;
  }

  // Handle <recordId>#memory-version:<hash>
  const memVerIdx = withoutChunk.indexOf('#memory-version:');
  if (memVerIdx > 0) {
    const base = withoutChunk.slice(0, memVerIdx);
    const suffix = withoutChunk.slice(memVerIdx);
    const mapped = identityMap.get(base) ?? base;
    return `${mapped}${suffix}${chunkSuffix}`;
  }

  return (identityMap.get(withoutChunk) ?? withoutChunk) + chunkSuffix;
}

/**
 * Stage B2 core 6-way validation and safe merge planner.
 * Used identically by both On-Demand Cloud Vector Sync (B1) and Optional Backup Restore (B3).
 *
 * Enforces:
 * 1. Model identity (`embeddingIdentity`)
 * 2. Protocol / endpoint / version compatibility (`matchesEmbedding`)
 * 3. Vector dimension consistency
 * 4. Live source ID (with optional copy-restore ID remapping)
 * 5. Scope exact match
 * 6. Content signature exact match
 *
 * Preserves:
 * - All still-valid local published vectors
 * - Local unfinished `vectorIndexDraft` (never cleared or modified)
 */
export function planVectorMerge(
  records: RecordEntity[],
  localIndex: VectorIndex | undefined,
  incomingBundle: PublishedVectorBundle,
  ragConfig: RagConfig,
  options: {
    identityMap?: ReadonlyMap<string, string>;
    hasDraft?: boolean;
    draftItemCount?: number;
  } = {},
): VectorMergePlan {
  const targetModel = ragConfig.model;
  const sourceModel = incomingBundle.model;
  const hasDraft = Boolean(options.hasDraft);
  const draftItemCount = options.draftItemCount ?? 0;

  const liveSources = expandIndexSources(indexSources(records));
  const liveById = new Map(liveSources.map(source => [source.id, source] as const));
  const liveBySourceAndChunk = new Map<string, IndexSource[]>();
  for (const source of liveSources) {
    const baseId = source.sourceId ?? source.id;
    const key = `${baseId}::${source.chunk ?? -1}::${source.scope}`;
    const list = liveBySourceAndChunk.get(key) ?? [];
    list.push(source);
    liveBySourceAndChunk.set(key, list);
  }

  const localMatches = Boolean(localIndex && matchesEmbedding(localIndex, ragConfig));
  const merged = new Map<string, VectorItem>();
  let targetDimension: number | undefined;

  if (localMatches && localIndex) {
    for (const row of localIndex.items) {
      const live = liveById.get(row.id);
      if (!live || !sameSource(row, live) || !isValidVector(row.vector)) continue;
      if (targetDimension !== undefined && row.vector.length !== targetDimension) continue;
      targetDimension ??= row.vector.length;
      if (!merged.has(live.id)) {
        merged.set(live.id, {...live, vector: [...row.vector]});
      }
    }
  }

  // Checks 1 & 2: Model identity + protocol/endpoint/revision compatibility
  if (!matchesEmbedding(incomingBundle, ragConfig)) {
    return {
      nextIndex: null,
      willWrite: false,
      sourceModel,
      targetModel,
      stats: {
        totalIncoming: incomingBundle.items.length,
        matched: 0,
        imported: 0,
        reusedLocal: 0,
        skippedIncompatibleModel: incomingBundle.items.length,
        skippedIncompatibleDimension: 0,
        skippedMissingOrModifiedSource: 0,
        skippedInvalidVector: 0,
        totalPublishedAfter: merged.size,
        preservedLocalDraft: hasDraft,
        draftItemCount,
      },
    };
  }

  // Check 3 baseline dimension: local valid dimension takes precedence over incoming bundle dimension
  const expectedDimension = targetDimension ?? incomingBundle.dimensions;

  let matched = 0;
  let imported = 0;
  let reusedLocal = 0;
  let skippedIncompatibleDimension = 0;
  let skippedMissingOrModifiedSource = 0;
  let skippedInvalidVector = 0;

  for (const item of incomingBundle.items) {
    if (!isValidVector(item.vector) || item.dimensions !== item.vector.length) {
      skippedInvalidVector++;
      continue;
    }
    if (item.vector.length !== expectedDimension) {
      skippedIncompatibleDimension++;
      continue;
    }

    // Checks 4, 5, 6: Source ID, Scope, and Content Signature against LIVE records
    let live: IndexSource | undefined;

    if (options.identityMap && options.identityMap.size > 0) {
      // Authoritative restore mapping (handles both reused IDs where old -> old and copied IDs where old -> new)
      const rawBaseId =
        item.sourceId ??
        (item.id.startsWith('scene:')
          ? item.id.slice('scene:'.length).split('#')[0]
          : item.id.split('#')[0]);
      if (options.identityMap.has(rawBaseId)) {
        const remappedId = remapSourceId(item.id, options.identityMap);
        const remappedScope = remapScope(item.scope, options.identityMap);
        const candidate = liveById.get(remappedId);
        if (
          candidate &&
          candidate.scope === remappedScope &&
          vectorSourceSignature({...candidate, id: item.id, scope: item.scope}) === item.sourceSignature
        ) {
          live = candidate;
        } else if (item.contentSignature) {
          // Versioned memory view whose #memory-version:<hash> changed due to remapped source message IDs
          const remappedBaseId = options.identityMap.get(rawBaseId);
          if (remappedBaseId) {
            const groupKey = `${remappedBaseId}::${item.chunk ?? -1}::${remappedScope}`;
            const candidates = liveBySourceAndChunk.get(groupKey) ?? [];
            const byContent = candidates.find(c => vectorContentSignature(c) === item.contentSignature);
            if (byContent) {
              live = byContent;
            }
          }
        }
      }
    } else {
      // Direct match (same ID & scope & exact sourceSignature)
      const direct = liveById.get(item.id);
      if (direct && direct.scope === item.scope && vectorSourceSignature(direct) === item.sourceSignature) {
        live = direct;
      }
    }

    if (!live) {
      skippedMissingOrModifiedSource++;
      continue;
    }

    matched++;
    if (merged.has(live.id)) {
      reusedLocal++;
      continue;
    }

    merged.set(live.id, {...live, vector: [...item.vector]});
    imported++;
  }

  const willWrite = imported > 0;
  const nextIndex: VectorIndex | null = willWrite
    ? {
        model: ragConfig.model,
        embedUrl: ragConfig.embedUrl,
        embeddingIdentity: embeddingIdentity(ragConfig),
        builtAt: new Date().toISOString(),
        items: [...merged.values()],
      }
    : null;

  return {
    nextIndex,
    willWrite,
    sourceModel,
    targetModel,
    stats: {
      totalIncoming: incomingBundle.items.length,
      matched,
      imported,
      reusedLocal,
      skippedIncompatibleModel: 0,
      skippedIncompatibleDimension,
      skippedMissingOrModifiedSource,
      skippedInvalidVector,
      totalPublishedAfter: merged.size,
      preservedLocalDraft: hasDraft,
      draftItemCount,
    },
  };
}

export function formatVectorMergeSummary(stats: VectorMergeStats): string {
  const parts: string[] = [];
  if (stats.imported > 0) parts.push(`导入 ${stats.imported} 段新向量`);
  if (stats.reusedLocal > 0) parts.push(`保留本机已有 ${stats.reusedLocal} 段`);
  if (stats.skippedIncompatibleModel > 0) parts.push(`模型或接口不兼容跳过 ${stats.skippedIncompatibleModel} 段`);
  if (stats.skippedIncompatibleDimension > 0) parts.push(`维度不一致跳过 ${stats.skippedIncompatibleDimension} 段`);
  if (stats.skippedMissingOrModifiedSource > 0) parts.push(`来源缺失或正文已改跳过 ${stats.skippedMissingOrModifiedSource} 段`);
  if (stats.skippedInvalidVector > 0) parts.push(`向量格式无效跳过 ${stats.skippedInvalidVector} 段`);
  if (stats.preservedLocalDraft) parts.push(`已保留本机未完成草稿进度（${stats.draftItemCount} 段）`);
  return parts.length ? parts.join('；') : '没有可导入的兼容向量';
}
