import type {RecordEntity,Message,Session} from '../../core/models';
import {logicalIdentity} from '../state-identity';
/** Only a frozen reader may resolve an original message through a retained native candidate. */
export function pinnedRecords(records:RecordEntity[],readerId?:string):RecordEntity[]{
 const reader=records.find((r):r is Session=>r.kind==='session'&&r.id===readerId),snap=reader?.conversationType==='theatre'?reader.memorySnapshot:undefined;
 if(!snap||snap.state!=='ready')return records;
 const expected:{id:string;candidateId?:string;contentVersion?:string}[]=[];
 for(const m of snap.memories)expected.push(...m.sourceReview?.sources??[...m.sourceSnapshots,...m.extraction?.inputs??[]]);
 for(const e of snap.episodes??[])expected.push(...e.sources);
 if(snap.base?.atMessageId)expected.push({id:snap.base.atMessageId,candidateId:snap.base.candidateId,contentVersion:snap.base.contentVersion});
 const messages=new Map(records.filter((r):r is Message=>r.kind==='message').map(m=>[m.id,m]));
 const overrides=new Map<string,Message>(),conflicts=new Set<string>();
 for(const v of expected){if(!v.candidateId||!v.contentVersion)continue;const host=messages.get(v.id);if(!host||host.deletedAt||host.contextExcluded||host.replyDependencyInvalidated)continue;
  const active=logicalIdentity(host);if(active.candidateId===v.candidateId&&active.contentVersion===v.contentVersion)continue;
  const c=host.replyCandidates?.find(c=>c.availability==='complete'&&c.identity.candidateId===v.candidateId&&c.contentVersion===v.contentVersion);if(!c)continue;
  const copy:Message={...host,text:c.text,speakerName:c.speakerIdentityVersion===1?c.speakerName:host.speakerName,incomplete:c.incomplete,replyIdentity:c.identity};
  const raw=(host.sourceData as any)?.st;if(raw)copy.sourceData={...(host.sourceData as object),st:{...raw,swipe_id:c.identity.variant}};
  if(logicalIdentity(copy).contentVersion!==v.contentVersion)continue;
  const old=overrides.get(v.id);if(old&&logicalIdentity(old).contentVersion!==v.contentVersion)conflicts.add(v.id);else overrides.set(v.id,copy);
 }
 return records.map(r=>conflicts.has(r.id)?r:overrides.get(r.id)??r);
}
