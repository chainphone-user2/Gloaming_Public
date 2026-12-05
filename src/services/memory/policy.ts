/** Native scope and provenance policy; called on one immutable repository read frame. */
import type {CharacterContract,SessionContract,SourceSnapshot,Position,MemoryContract,MemoryBase,GraphContract,Decision,EchoPlan,TransactionReference,RepositoryGuard} from './policy-types';
const ok=(reason='allowed'):Decision=>({allowed:true,reason}),no=(reason:string):Decision=>({allowed:false,reason});
const equal=(a:unknown,b:unknown)=>JSON.stringify(a)===JSON.stringify(b);
const session=(g:GraphContract,id:string)=>g.sessions.find(s=>s.id===id);
const actor=(g:GraphContract,id:string)=>g.characters.find(c=>c.id===id&&!c.deleted);
const active=(s:SessionContract)=>!s.deleted&&s.branchState==='active';
export function modeOf(s:SessionContract):'main'|'theatre'|'legacy'{
 if(s.conversationType===undefined)return 'legacy';
 if(!['main','theatre'].includes(s.conversationType))throw Error('invalid conversationType');
 return s.conversationType;
}
export function validateGraph(g:GraphContract){
 const ids=[...g.characters,...g.sessions,...g.messages,...g.memories].map(x=>x.id);if(new Set(ids).size!==ids.length)throw Error('duplicate identity');
 for(const c of g.characters){
  if(c.deleted)continue;
  if(!Number.isSafeInteger(c.mainlineEpoch)||c.mainlineEpoch<0)throw Error('invalid character epoch');
  const live=g.sessions.filter(s=>s.characterId===c.id&&modeOf(s)==='main'&&!s.deleted&&s.branchState!=='archived');
  if(live.length>1)throw Error('multiple primary main sessions');
  const primary=c.mainSessionId?session(g,c.mainSessionId):undefined;
  if(c.mainSessionId&&(!primary||primary.characterId!==c.id||modeOf(primary)!=='main'||primary.mainlineEpoch!==c.mainlineEpoch))throw Error('invalid primary link');
  if(live.some(s=>s.id!==c.mainSessionId))throw Error('unlinked active main session');
  const epochs=g.sessions.filter(s=>s.characterId===c.id&&modeOf(s)==='main').map(s=>s.mainlineEpoch);if(new Set(epochs).size!==epochs.length)throw Error('mainline epoch conflict');
 }
 for(const s of g.sessions){
  if(s.deleted)continue;
  modeOf(s);if(!actor(g,s.characterId))throw Error('unknown character');
  if(modeOf(s)==='main'&&(!Number.isSafeInteger(s.mainlineEpoch)||s.mainlineEpoch!<0||s.branchOf||s.branchAt||s.memoryReadMode!==undefined||s.memorySnapshot))throw Error('invalid main shape');
  if(modeOf(s)==='theatre'&&(s.mainlineEpoch!==undefined||s.memoryReadMode!=='snapshot'||!s.memorySnapshot))throw Error('invalid theatre shape');
  if(s.branchAt&&!s.branchOf)throw Error('plot anchor without parent');
  if(s.branchOf){const parent=session(g,s.branchOf);if(parent&&parent.characterId!==s.characterId)throw Error('cross-character plot parent');const at=g.messages.find(m=>m.id===s.branchAt);if(at&&at.sessionId!==s.branchOf)throw Error('plot anchor belongs elsewhere');}
  const snap=s.memorySnapshot;if(snap){
   if(snap.version!==2||!['ready','needs-recovery'].includes(snap.state)||!Number.isFinite(snap.capturedAt))throw Error('invalid memory snapshot');
   if(!snap.base&&snap.memories.length)throw Error('unbased snapshot cannot grant payload');
   if(snap.base){const base=session(g,snap.base.sessionId);if(base&&base.characterId!==s.characterId)throw Error('cross-character memory base');if(base&&modeOf(base)==='main'&&base.mainlineEpoch!==snap.base.mainlineEpoch)throw Error('base epoch mismatch');if(base&&modeOf(base)==='theatre'&&snap.base.mainlineEpoch!==undefined)throw Error('theatre has no canonical epoch');}
  }
  const walk=(id:string,path:Set<string>)=>{if(path.has(id))throw Error('lineage cycle');const x=session(g,id);if(!x)return;const next=new Set(path).add(id);for(const p of new Set([x.branchOf,x.memorySnapshot?.base?.sessionId].filter((v):v is string=>!!v)))walk(p,next);};walk(s.id,new Set());
 }
 for(const m of g.messages){if(m.deleted)continue;const owner=session(g,m.sessionId);if(!owner||!Number.isSafeInteger(m.storySequence)||m.storySequence<1||m.mainlineEpoch!==owner.mainlineEpoch||!Number.isSafeInteger(m.variant)||m.variant<0)throw Error('invalid message position');}
 const positions=g.messages.filter(m=>!m.deleted).map(m=>JSON.stringify([m.sessionId,m.storySequence]));if(new Set(positions).size!==positions.length)throw Error('duplicate message position');
}
export function sourceValid(g:GraphContract,p:SourceSnapshot):boolean{
 const m=g.messages.find(m=>m.id===p.id),s=session(g,p.sessionId);
 return matchesSource(m,s,p);
}
/** Call-scoped lookup only; discard when this graph/read frame ends. */
export function sourceValidator(g:GraphContract){
 const messages=new Map(g.messages.map(m=>[m.id,m])),sessions=new Map(g.sessions.map(s=>[s.id,s]));
 return (p:SourceSnapshot)=>matchesSource(messages.get(p.id),sessions.get(p.sessionId),p);
}
function matchesSource(m:GraphContract['messages'][number]|undefined,s:SessionContract|undefined,p:SourceSnapshot):boolean{
 const hasDigestIdentity=p.candidateId!==undefined&&typeof p.contentVersion==='string'&&/^sha256:[a-f0-9]{64}$/.test(p.contentVersion);
 const textOk=!!m&&(hasDigestIdentity&&p.text===''?true:m.text===p.text);
 return !!m&&!!s&&!s.deleted&&!m.deleted&&!m.excluded&&!m.incomplete&&m.sessionId===p.sessionId&&m.storySequence===p.storySequence&&s.mainlineEpoch===p.mainlineEpoch&&textOk&&m.role===p.role&&(m.speakerName??'')===(p.speakerName??'')&&(p.candidateId===undefined?m.variant===p.variant:m.candidateId===p.candidateId&&m.contentVersion===p.contentVersion);
 // revision is audit/CAS identity; metadata-only changes do not change logical content.
}
export function memorySourcesValid(g:GraphContract,m:MemoryContract){const origin=session(g,m.sourceConversationId);if(!origin||origin.deleted||origin.characterId!==m.characterId)return false;const position=m.effectiveAt;if(position&&(position.sessionId!==origin.id||position.mainlineEpoch!==origin.mainlineEpoch||!Number.isSafeInteger(position.storySequence)||position.storySequence<0||position.storySequence>Math.max(0,...g.messages.filter(x=>x.sessionId===origin.id).map(x=>x.storySequence))))return false;const sources=[...m.sourceSnapshots,...(m.extractionInputs??[])];if(!sources.length&&!position)return false;if(sources.every(p=>p.sessionId===origin.id&&sourceValid(g,p)))return true;const ids=new Set(sources.map(p=>p.id));return m.recallMode==='summary'&&!!m.reviewedSources&&m.reviewedSources.length===ids.size&&new Set(m.reviewedSources.map(p=>p.id)).size===ids.size&&m.reviewedSources.every(p=>ids.has(p.id)&&p.sessionId===origin.id&&sourceValid(g,p));}
export function eligibleAtCutoff(g:GraphContract,m:MemoryContract,base:MemoryBase):boolean{
 const b=session(g,base.sessionId);if(!b||b.deleted)return false;
 const sources:Position[]=[...m.sourceSnapshots,...(m.extractionInputs??[])];if(m.effectiveAt)sources.push(m.effectiveAt);if(!sources.length)return false;
 return sources.every(p=>{
  const s=session(g,p.sessionId);if(!s||s.deleted||s.characterId!==b.characterId||p.storySequence<0||!Number.isSafeInteger(p.storySequence))return false;
  if(modeOf(b)==='main')return modeOf(s)==='main'&&s.mainlineEpoch===p.mainlineEpoch&&p.mainlineEpoch!==undefined&&base.mainlineEpoch!==undefined&&(p.mainlineEpoch<base.mainlineEpoch||p.mainlineEpoch===base.mainlineEpoch&&p.sessionId===base.sessionId&&p.storySequence<=base.storySequence);
  return p.sessionId===base.sessionId&&p.storySequence<=base.storySequence;
 });
}
export function recoveryRequired(g:GraphContract,s:SessionContract,visited=new Set<string>()):boolean{
 if(modeOf(s)!=='theatre')return false;if(visited.has(s.id)||s.memorySnapshot?.state!=='ready')return true;
 const base=s.memorySnapshot.base;if(!base)return s.memorySnapshot.memories.length>0;
 const parent=session(g,base.sessionId);if(!parent||parent.deleted||parent.characterId!==s.characterId||modeOf(parent)==='legacy'||parent.mainlineEpoch!==base.mainlineEpoch)return true;
 if(base.storySequence>0){const anchor=g.messages.find(m=>m.id===base.atMessageId);if(!anchor||anchor.deleted||anchor.excluded||anchor.incomplete||anchor.sessionId!==parent.id||anchor.storySequence!==base.storySequence||base.candidateId!==undefined&&(anchor.candidateId!==base.candidateId||anchor.contentVersion!==base.contentVersion))return true;}
 return recoveryRequired(g,parent,new Set(visited).add(s.id));
}
export function canWrite(g:GraphContract,sessionId:string,m:MemoryContract):Decision{
 const s=session(g,sessionId),c=s&&actor(g,s.characterId);if(!s||!c||!active(s)||s.psychologyPending||recoveryRequired(g,s))return no('session not writable');
 if(modeOf(s)==='legacy')return no('classification required');
 if(m.memoryVersion!==2||m.characterId!==s.characterId||!['candidate','committed','rejected','archived'].includes(m.status)||!['summary','verbatim'].includes(m.recallMode))return no('memory shape mismatch');const origin=session(g,m.sourceConversationId);if(!origin||origin.deleted||origin.characterId!==s.characterId)return no('memory origin mismatch');
 if(modeOf(s)==='main'&&(c.mainSessionId!==s.id||modeOf(origin)!=='main'||m.scope!=='character_canon'||m.ownerId!==c.id))return no('not the primary memory owner');
 if(modeOf(s)==='theatre'&&(s.memorySnapshot?.state!=='ready'||origin.id!==s.id||m.scope!=='theatre_branch'||m.ownerId!==s.id))return no('theatre cannot write main or siblings');
 if(m.status==='committed'&&!m.sourceSnapshots.length&&!m.effectiveAt)return no('manual effective position required');
 if(!memorySourcesValid(g,m))return no('source changed');
 return ok();
}
function directMainMemory(g:GraphContract,s:SessionContract,m:MemoryContract){const origin=session(g,m.sourceConversationId);return m.scope==='character_canon'&&m.ownerId===s.characterId&&origin?.characterId===s.characterId&&modeOf(origin)==='main';}
export function canRecall(g:GraphContract,sessionId:string,payload:MemoryContract,visited=new Set<string>()):Decision{
 const s=session(g,sessionId);if(!s||s.deleted||!actor(g,s.characterId)||payload.characterId!==s.characterId||visited.has(s.id))return no('invalid reader');
 const current=g.memories.find(m=>m.id===payload.id);if(!current||current.deleted||current.status!=='committed'||payload.status!=='committed'||current.scope!==payload.scope||current.ownerId!==payload.ownerId||current.sourceConversationId!==payload.sourceConversationId)return no('not currently authorized');
 if(!memorySourcesValid(g,payload))return no('source changed or missing');
 if(modeOf(s)==='legacy')return no('classification required');
 if(modeOf(s)==='main')return directMainMemory(g,s,payload)&&equal(payload,current)?ok():no('not main-owned current data');
 if(recoveryRequired(g,s))return no('recovery required');
 if(payload.scope==='theatre_branch'&&payload.ownerId===s.id&&payload.sourceConversationId===s.id)return equal(payload,current)?ok():no('local payload version changed');
 const snap=s.memorySnapshot;if(!snap)return no('snapshot missing');const frozen=snap.memories.find(m=>m.id===payload.id);if(!frozen||!equal(payload,frozen)||!snap.base)return no('outside frozen membership');
 const parent=session(g,snap.base.sessionId);if(!parent||parent.deleted||parent.characterId!==s.characterId)return no('base unavailable');
 const next=new Set(visited).add(s.id);
 if(modeOf(parent)==='main')return directMainMemory(g,parent,payload)&&eligibleAtCutoff(g,payload,snap.base)?ok():no('beyond main cutoff');
 const inherited=parent.memorySnapshot?.memories.find(m=>m.id===payload.id);
 if(parent.memorySnapshot?.state!=='ready')return no('parent recovery required');
 if(inherited&&equal(inherited,payload))return canRecall(g,parent.id,inherited,next);
 return payload.scope==='theatre_branch'&&payload.ownerId===parent.id&&eligibleAtCutoff(g,payload,snap.base)?ok():no('outside parent cutoff');
}
export function readQuote(g:GraphContract,reader:string,m:MemoryContract,ids:string[]):SourceSnapshot[]{
 if(m.recallMode!=='verbatim'||!canRecall(g,reader,m).allowed)throw Error('quote unavailable');
 return ids.map(id=>{const source=m.sourceSnapshots.find(s=>s.id===id);if(!source||!sourceValid(g,source))throw Error('exact source missing');return structuredClone(source);});
}
export function shouldCommitEcho(plan:EchoPlan,event:{kind:'preview'|'failed'|'cancelled'|'saved';generationId:string;sessionId:string},committed:Set<string>){return event.kind==='saved'&&event.generationId===plan.generationId&&event.sessionId===plan.sessionId&&!committed.has(plan.generationId);}
export function remapReference(ref:TransactionReference,final:Record<string,string>):TransactionReference{return ref.role==='current'?{...ref,revision:final[ref.id]??ref.revision}:{...ref};}
export function guardsMatch(guards:RepositoryGuard[],revisions:Record<string,string>){return guards.every(g=>revisions[g.id]===g.expectedRevision);}
export function summaryAvailable(kind:'native'|'legacy-worldbook',sourcesValid:boolean,legacyEntryValid:boolean){return sourcesValid&&(kind==='native'||legacyEntryValid);}
export function migrationClass(version:unknown,mode:string|undefined,scope:string):'ready'|'review-required'{return version===2&&(mode==='main'&&scope==='character_canon'||mode==='theatre'&&scope==='theatre_branch')?'ready':'review-required';}
