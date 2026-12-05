import {freezeEpisodes} from './episodes';
import type {RecordEntity,Session,MemorySnapshot} from '../../core/models';
import {messageSources,memoryGraph,projectMemory,readableMemory} from './frame';
import {eligibleAtCutoff,recoveryRequired} from './policy';
export function frozenMemory(records:RecordEntity[],session:Session,atId?:string):MemorySnapshot {
 const sources=messageSources(records),selected=atId?sources.find(s=>s.id===atId&&s.sessionId===session.id):undefined;
 if(atId&&!selected)throw Error('记忆底本截止消息不存在');
 const base={sessionId:session.id,sessionRevision:session.revision,storySequence:selected?.storySequence??0,mainlineEpoch:session.mainlineEpoch,atMessageId:atId};
 if(!session.conversationType)return {version:2,state:'needs-recovery',capturedAt:Date.now(),base,memories:[]};
 const graph=memoryGraph(records),projection=graph.sessions.find(s=>s.id===session.id)!;
 const memories=readableMemory(records,session.id).filter(m=>session.conversationType==='theatre'&&session.memorySnapshot?.memories.some(p=>p.id===m.id)||eligibleAtCutoff(graph,projectMemory(m,sources),base));
 return {version:2,state:recoveryRequired(graph,projection)?'needs-recovery':'ready',capturedAt:Date.now(),base,memories:structuredClone(memories),episodes:freezeEpisodes(records,session,base)};
}
