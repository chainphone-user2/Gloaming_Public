import type {Message} from '../core/models';
import type {LogicalSourceIdentity} from '../core/state-identity';
import {fallbackSha256} from './chunk-transfer';

export const rawCandidate=(message:Message):unknown=>(message.sourceData as any)?.st?.swipe_id??0;
export function hasValidCandidate(message:Message){const raw=rawCandidate(message);return Number.isSafeInteger(raw)&&(raw as number)>=0&&(!(message.sourceData as any)?.st||((message.sourceData as any).st.swipe_id===undefined||!message.replyIdentity||message.replyIdentity.variant===raw));}
export function candidateVariant(message:Message){if(!hasValidCandidate(message))throw Error('ST消息候选编号无效：'+message.id);return message.replyIdentity?.variant??rawCandidate(message) as number;}
export function validateLogicalIdentity(value:LogicalSourceIdentity){
 if(value.candidateId!==undefined&&(typeof value.candidateId!=='string'||!value.candidateId.length||value.candidateId.length>512))throw Error('回复候选身份无效');
 if(value.contentVersion!==undefined&&(typeof value.contentVersion!=='string'||!/^sha256:[a-f0-9]{64}$/.test(value.contentVersion)))throw Error('消息内容版本无效');
 if((value.candidateId===undefined)!==(value.contentVersion===undefined))throw Error('消息逻辑身份不完整');
}
interface IdentityCacheEntry {
 role:Message['role'];
 speaker:string|null;
 text:string;
 candidateId:string;
 result:Required<LogicalSourceIdentity>;
}
const IDENTITY_CACHE_LIMIT=4096;
const identityCache=new Map<string,IdentityCacheEntry>();
/** Pure projection: ordinary text reads never parse or grant authority to imported ST snapshots. */
export function logicalIdentity(message:Message):Required<LogicalSourceIdentity>{
 const candidateId=message.replyIdentity?.candidateId??'st:'+JSON.stringify(rawCandidate(message));
 const speaker=message.speakerName||null;
 const cacheKey=message.id?`${message.id}\0${candidateId}`:'';
 if(cacheKey){
  const hit=identityCache.get(cacheKey);
  if(hit&&hit.role===message.role&&hit.speaker===speaker&&hit.text===message.text&&hit.candidateId===candidateId){
   identityCache.delete(cacheKey);
   identityCache.set(cacheKey,hit);
   return {...hit.result};
  }
 }
 const payload=JSON.stringify([message.role,speaker,message.text,candidateId]);
 const result:Required<LogicalSourceIdentity>={candidateId,contentVersion:'sha256:'+fallbackSha256(new TextEncoder().encode(payload).buffer as ArrayBuffer)};
 if(cacheKey){
  if(identityCache.has(cacheKey))identityCache.delete(cacheKey);
  if(identityCache.size>=IDENTITY_CACHE_LIMIT){
   const oldest=identityCache.keys().next().value;
   if(oldest!==undefined)identityCache.delete(oldest);
  }
  identityCache.set(cacheKey,{role:message.role,speaker,text:message.text,candidateId,result});
 }
 return {...result};
}
/** Legacy evidence keeps its original text/variant checks; new evidence also checks logical identity. */
export function matchesLogicalIdentity(expected:LogicalSourceIdentity,message:Message){
 validateLogicalIdentity(expected);if(expected.candidateId===undefined)return true;
 const actual=logicalIdentity(message);return expected.candidateId===actual.candidateId&&expected.contentVersion===actual.contentVersion;
}
export function validateReplyIdentity(message:Message){
 const v=message.replyIdentity;if(!v)return;
 if(v.version!==1||typeof v.candidateId!=='string'||!v.candidateId.length||v.candidateId.length>512||!Number.isSafeInteger(v.variant)||v.variant<0)throw Error('回复版本身份无效');
}

export const CHAIN_DIGEST_SOURCE_ID='__chain_digest__';
export const CHAIN_DIGEST_CANDIDATE_ID='chain:v1';
export function isChainDigestSource(s:{id?:string;variant?:number;candidateId?:string;contentVersion?:string}|undefined):boolean{
 return Boolean(s&&s.id===CHAIN_DIGEST_SOURCE_ID&&s.candidateId===CHAIN_DIGEST_CANDIDATE_ID&&typeof s.contentVersion==='string'&&/^sha256:[a-f0-9]{64}$/.test(s.contentVersion)&&Number.isSafeInteger(s.variant)&&(s.variant as number)>=0);
}
export function computeSourcesDigest(items:readonly {variant:number;candidateId?:string;contentVersion?:string}[]):string{
 const payload=JSON.stringify(items.map(s=>[s.variant,s.candidateId,s.contentVersion]));
 return 'sha256:'+fallbackSha256(new TextEncoder().encode(payload).buffer as ArrayBuffer);
}

/** Only call during an explicit human baseline confirmation, never on preview/read. */
export function confirmCandidateIdentity(message:Message):Message{
 const raw=(message.sourceData as any)?.st?.swipe_id;
 if(message.replyIdentity&&Number.isSafeInteger(raw)&&raw>=0&&raw!==message.replyIdentity.variant)return {...message,replyIdentity:{version:1,candidateId:'st:'+raw,variant:raw}};
 return message;
}
