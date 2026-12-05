/** Stored with its owning session so existing atomic sync/backup semantics remain authoritative. */
export interface ArcSource {
  characterId: string;
  sessionId: string;
  messageId: string;
  candidateId: string;
  contentVersion: string;
  storySequence: number;
  text: string;
  quote: string;
}
export type ArcStage = 'intention' | 'decision' | 'practice' | 'established' | 'completed' | 'abandoned';
export type ArcEventKind = 'arc' | 'lore';
export type ArcInjectionMode = 'always' | 'recall';
export type ArcClaimLevel = 'fact' | 'claimed';
export interface ArcRule {
  id: string;
  topic: string;
  goal: string;
  conditions: string;
  exclusions: string;
  behavior: string;
  enabled: boolean;
}
export interface ArcEvent {
  id: string;
  key: string;
  topic: string;
  title: string;
  state: string;
  behavior: string;
  stage: ArcStage;
  author: 'system' | 'user';
  status: 'pending' | 'applied' | 'rejected' | 'revoked';
  sources: ArcSource[];
  previousId?: string;
  atMessageId?: string;
  sequence: number;
  createdAt: string;
  decidedAt?: string;
  reason?: string;
  inherited?: boolean;
  ruleFingerprint?: string;
  persistent?: boolean;
  kind?: ArcEventKind;
  injectionMode?: ArcInjectionMode;
  keywords?: string[];
  claimLevel?: ArcClaimLevel;
  promotedWorldEntryId?: string;
}
export interface ArcState {
  version: 1;
  enabled: boolean;
  review: boolean;
  every: number;
  maxCalls: number;
  calls: number;
  profileId?: string;
  analysisDeviceId?: string;
  rules: ArcRule[];
  events: ArcEvent[];
  processed: Array<{ messageId: string; candidateId: string; contentVersion: string }>;
  historyFrom?: number;
  history?: { id: string; remaining: Array<{ messageId: string; candidateId: string; contentVersion: string }>; total: number; done: number; paused: boolean };
  lastError?: string;
  lastRun?: string;
  resetAt?: string;
}
