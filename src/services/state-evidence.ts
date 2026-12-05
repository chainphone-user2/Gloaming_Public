import type {RecordEntity,Message,Session} from '../core/models';
import {sessionMessages} from './continuity';
export function evidenceMessages(session:Session){return (session.stateBase?.evidence??[]).filter(m=>!m.deletedAt&&!m.contextExcluded);}
/** Domain provenance may read frozen evidence; model/chat history uses ordinary sessionMessages only. */
export function stateTranscript(records:RecordEntity[],sessionId:string):Message[]{
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId),evidence=session?evidenceMessages(session):[],live=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),sessionId);
 const ids=new Set<string>();for(const row of [...evidence,...live]){if(ids.has(row.id)||row.sessionId!==sessionId)throw Error('固定底本来源身份冲突');ids.add(row.id);}
 return [...evidence,...live];
}
export function stateSourceRecords(records:readonly RecordEntity[],sessionId:string):readonly RecordEntity[]{
 const session=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId);return [...records,...(session?evidenceMessages(session):[])];
}

/** Add deterministic identities for embedded evidence before copy remapping any record. */
export function extendEvidenceMapping(records:readonly RecordEntity[],mapping:Map<string,string>){
 for(const session of records)if(session.kind==='session'&&session.stateBase){const target=mapping.get(session.id)??session.id;for(const m of session.stateBase.evidence)mapping.set(m.id,'base-evidence:'+target+':'+(m.restoredFrom??m.id));}
 return mapping;
}
export function validateStateBase(session:Session){
 const b=session.stateBase;if(!b)return;
 if(b.version!==1||!['ready','needs-recovery'].includes(b.state)||typeof b.capturedAt!=='string'||!b.source||typeof b.source.sessionId!=='string'||typeof b.source.revision!=='string'||!Array.isArray(b.evidence)||b.evidence.length>50000)throw Error('固定状态底本格式无效');
 const ids=new Set<string>();for(const m of b.evidence){if(!m||m.kind!=='message'||typeof m.id!=='string'||typeof m.revision!=='string'||typeof m.text!=='string'||!['user','assistant','system'].includes(m.role)||m.sessionId!==session.id||ids.has(m.id)||m.replyCandidates||m.auxiliary||m.presetMacroReply)throw Error('固定状态底本证据无效');ids.add(m.id);}
}
