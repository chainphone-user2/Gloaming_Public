import type {EntityKind, RecordEntity, MemoryRecord, MemorySource} from '../../src/core/models';
import type {Snapshot} from '../../src/services/snapshot';

const at = '2026-11-17T00:00:00.000Z';
function row(kind: EntityKind, id: string, fields: object): RecordEntity {
  return {id, kind, revision: 'rev:' + id, parentRevision: null, updatedAt: at, deletedAt: null, ...fields} as RecordEntity;
}

/** Synthetic selection graph, including optional/missing links and frozen evidence; never user data. */
export function referenceFixture(): Snapshot {
  const source: MemorySource = {id:'m1',sessionId:'s1',storySequence:1,revision:'rev:m1',variant:0,role:'assistant',speakerName:'合成角色',text:'承诺',candidateId:'candidate:1',contentVersion:'body:1'};
  const memory = row('memory','mem1',{memoryVersion:2,characterId:'c1',scope:'theatre_branch',ownerId:'s1',sourceConversationId:'s1',status:'committed',text:'合成记忆',recallMode:'verbatim',sourceSnapshots:[source],extraction:{inputs:[source]},sourceReview:{sources:[source]},effectiveAt:{sessionId:'s1',storySequence:1}}) as MemoryRecord;
  const records = [
    row('character','c1',{name:'合成角色',description:'',mainSessionId:'s1',personaId:'p1',worldBookIds:['b1'],auxiliaryWorldBookIds:['b2'],sourceData:{character_book:{name:'embedded'},data:{character_book:{name:'embedded'}}}}),
    row('character','c2',{name:'第二角色',description:'',personaId:'missing-persona',worldBookIds:['missing-book']}),
    row('session','s1',{characterId:'c1',title:'原会话',background:'',personaId:'p1',worldBookIds:['b1'],worldIds:['w2'],historyBookId:'b2',presetMacros:{version:1,variables:{}},sceneState:{text:'场景',sources:[{id:'m1',text:'承诺'}],updatedAt:at},memoryProfileId:'profile-1',summaryProfileId:'profile-1',sceneProfileId:'profile-1',sourceData:{stHeader:{chat_metadata:{narrative_workbench:{sceneState:{text:'旧场景'}}}}}}),
    row('session','s2',{characterId:'c1',title:'固定底本',background:'',memorySnapshot:{version:2,state:'ready',capturedAt:1,base:{sessionId:'s1',sessionRevision:'rev:s1',storySequence:1,atMessageId:'m1'},memories:[memory],episodes:[{id:'sum1',sessionId:'s1',sources:[source]}]}}),
    row('message','m1',{sessionId:'s1',role:'assistant',text:'承诺',storySequence:1,specialMemory:true,memoryText:'承诺',specialMemorySnapshot:{text:'承诺'},sourceData:{st:{extra:{narrative_workbench:{specialMemory:true,memoryText:'承诺',specialMemorySnapshot:{text:'承诺'}}}}}}),
    row('message','m2',{sessionId:'s2',role:'user',text:'后续',storySequence:1}),
    row('summary','sum1',{sessionId:'s1',text:'摘要',from:1,to:1,model:'synthetic',sources:[{id:'m1',text:'承诺'}],memorySources:[source]}),
    memory,
    row('persona','p1',{name:'作者',description:''}),
    row('worldBook','b1',{title:'绑定书',enabled:true,binding:'character',targetId:'c1'}),
    row('worldBook','b2',{title:'会话书',enabled:true,binding:'session',targetId:'s1'}),
    row('worldBook','b3',{title:'手动书',enabled:true,binding:'manual',targetId:'missing-target'}),
    row('worldEntry','w1',{bookId:'b1',sessionId:'s1',title:'条目',content:'',category:'setting',enabled:true,summaryIds:['sum1'],historySources:[source],historySourceChecks:[source]}),
    row('worldEntry','w2',{bookId:'b2',title:'独立条目',content:'',category:'setting',enabled:true}),
    row('project','pr1',{title:'合成书',outline:'',presetMacros:{version:1,variables:{}},assistantConfig:{characterId:'c2',profileId:'profile-1',analysisProfileId:'profile-1'}}),
    row('chapter','ch1',{projectId:'pr1',title:'章',body:'正文',outline:'',scene:'',foreshadow:'',notes:''}),
    row('writingNote','n1',{projectId:'pr1',title:'书内便签',content:'',color:'yellow'}),
    row('writingNote','n2',{title:'全局便签',content:'',color:'yellow'}),
    row('writingAssistantMessage','am1',{projectId:'pr1',chapterId:'ch1',role:'assistant',text:'建议',createdAt:at,sources:[{id:'n1',text:'便签'}]}),
    row('writingAssistantMemory','mm1',{projectId:'pr1',category:'summary',title:'书内记忆',content:'',sourceMessageIds:['am1','missing-message']}),
    row('auxiliaryState','auxiliary-global-v1',{variables:{}}),
    {...row('message','deleted-m',{sessionId:'s1',role:'assistant',text:'已删'}),deletedAt:at},
    {...row('character','deleted-c',{name:'已删角色',description:'',personaId:'p1'}),deletedAt:at}
  ];
  const chapter = records.find(r => r.id === 'ch1') as Extract<RecordEntity,{kind:'chapter'}>;
  return {format:'narrative-workbench-snapshot',version:1,records,history:[{id:'history1',chapterId:'ch1',savedAt:at,chapter}],settings:{uiSettings:{theme:'sage',fontSize:16}}};
}

export function referenceScaleFixture(count: number): Snapshot {
  const base = referenceFixture();
  const messages = Array.from({length:count},(_,i)=>row('message','scale:'+i,{sessionId:'s1',role:'assistant',text:'合成正文 '+i,storySequence:i+1}));
  const summary = row('summary','scale-summary',{sessionId:'s1',text:'合成摘要',model:'synthetic',from:1,to:count,sources:[],memorySources:messages.map((m,i)=>({id:m.id,sessionId:'s1',storySequence:i+1}))});
  return {...base,records:[...base.records,messages[0],...messages.slice(1),summary]};
}
