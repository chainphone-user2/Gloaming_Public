import type {LogicalSourceIdentity} from '../../core/state-identity';
/** Read-frame projections only. Persist core/memory MemoryRecord and MemorySnapshot. */
export type ConversationType='main'|'theatre';
export type BranchState='active'|'ended'|'archived';
export type MemoryScope='character_canon'|'theatre_branch';
export type MemoryStatus='candidate'|'committed'|'rejected'|'archived';
export type Decision={allowed:boolean;reason:string};
export interface CharacterContract {id:string;revision:string;mainSessionId?:string;mainlineEpoch:number;deleted?:boolean}
export interface SessionContract {
 id:string;revision:string;characterId:string;conversationType?:ConversationType;
 mainlineEpoch?:number;branchState:BranchState;branchOf?:string;branchAt?:string;
 memoryReadMode?:'snapshot';memorySnapshot?:MemorySnapshot;deleted?:boolean;
 psychologyPending?:boolean; // reference-model input; production reuses existing auxiliary recovery helper
}
export interface Position {sessionId:string;storySequence:number;mainlineEpoch?:number}
export interface SourceSnapshot extends Position, LogicalSourceIdentity {
 id:string;revision:string;text:string;role:'user'|'assistant'|'system';speakerName?:string;variant:number;
 origin?:{id:string;revision:string;sessionId:string};
}
export interface MessageContract extends SourceSnapshot {deleted?:boolean;excluded?:boolean;incomplete?:boolean}
export interface MemoryContract {
 memoryVersion:2;id:string;revision:string;characterId:string;scope:MemoryScope;ownerId:string;
 sourceConversationId:string;status:MemoryStatus;text:string;recallMode:'summary'|'verbatim';
 sourceSnapshots:SourceSnapshot[];reviewedSources?:SourceSnapshot[];extractionInputs?:SourceSnapshot[];effectiveAt?:Position;deleted?:boolean;
}
export interface MemoryBase extends Position {sessionRevision:string;atMessageId?:string;candidateId?:string;contentVersion?:string}
export interface MemorySnapshot {
 version:2;state:'ready'|'needs-recovery';capturedAt:number;base?:MemoryBase;
 memories:MemoryContract[]; // frozen payload; never a permission grant
}
export interface GraphContract {characters:CharacterContract[];sessions:SessionContract[];messages:MessageContract[];memories:MemoryContract[]}
export interface QueryFrame {id:string;now:number;policyRevision:string;contextSignature:string}
export interface EchoPlan {generationId:string;sessionId:string;frame:QueryFrame;memoryIds:string[]}
export interface RepositoryGuard {id:string;expectedRevision:string}
export interface TransactionReference {role:'current'|'historical';id:string;revision:string}
export interface TransitionSpec {id:string;action:string;required:string[];effects:string[];forbidden:string[]}

