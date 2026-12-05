import type {MemorySearchPlan} from './memory-retrieval';
import type {LogicalSourceIdentity} from './state-identity';
import type {Entity,Message} from './models';
export type ConversationType='main'|'theatre';
export type MemoryScope='character_canon'|'theatre_branch';
export interface MemoryPosition {sessionId:string;storySequence:number;mainlineEpoch?:number}
export interface MemorySource extends MemoryPosition, LogicalSourceIdentity {id:string;revision:string;text:string;role:Message['role'];speakerName?:string;variant:number}
export interface MemorySourceVersion extends MemoryPosition, LogicalSourceIdentity {id:string;revision:string;contentKey:string;variant:number}
export interface SummaryLength {mode:'short'|'standard'|'detailed'|'custom';characters?:number}
export interface MemoryRecord extends Entity {
 kind:'memory';memoryVersion:2;characterId:string;scope:MemoryScope;ownerId:string;sourceConversationId:string;
 status:'candidate'|'committed'|'rejected'|'archived';text:string;recallMode:'summary'|'verbatim';tags?:string[];
 sourceSnapshots:MemorySource[];effectiveAt?:MemoryPosition;manualReason?:string;
 sourceReview?:{reviewedAt:string;sources:MemorySourceVersion[]};
 extraction?:{version:2;batchId:string;model:string;trigger:'manual'|'auto';inputs:MemorySourceVersion[]};
 migration?:{version:1;sourceFingerprint:string;sourceId:string;sourceScope?:string;originalConversationId?:string;decision:'verified-sources'|'manual-draft';reason:string;choiceFingerprint:string};
 idempotencyKey?:string;audit?:{id:string;at:string;action:string;actorSessionId:string;before?:Omit<MemoryRecord,'audit'>;after:Omit<MemoryRecord,'audit'>}[];
}
export interface MemoryBase extends MemoryPosition {sessionRevision:string;atMessageId?:string;candidateId?:string;contentVersion?:string}
export interface MemoryEpisode {id:string;revision:string;sessionId:string;type:'summary'|'message';text:string;sources:MemorySource[]}
export interface MemorySnapshot {version:2;state:'ready'|'needs-recovery';capturedAt:number;base?:MemoryBase;memories:MemoryRecord[];episodes?:MemoryEpisode[]}
export interface MemoryPlan {version:1;sessionId:string;query:string;signature:string;frameId:string;now:number;memoryIds:string[];retrieval?:MemorySearchPlan}
