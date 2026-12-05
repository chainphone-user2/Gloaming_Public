/** Candidate identity is scoped by message ID; content identity is independent of storage CAS. */
export interface LogicalSourceIdentity {candidateId?:string;contentVersion?:string}
export interface ReplyIdentity {version:1;candidateId:string;variant:number}
export type StateAction='new'|'continue'|'regenerate'|'select'|'branch'|'restore'|'sync';
export interface StateCommitGuard {id:string;revision:string;logical?:LogicalSourceIdentity}
export interface StateCommitContext {version:1;generationId:string;sessionId:string;action:StateAction;guards:StateCommitGuard[];ruleVersion?:string}
