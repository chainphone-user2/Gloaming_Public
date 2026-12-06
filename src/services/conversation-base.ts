import {completionUpdates} from './arc/archive';
import {isArcCanonEntry} from './history-book';
import {readConversationEvidence} from './memory/evidence-access';
import {createInitialState,normalizeCoreConfig,normalizeCoreState} from '../psychology-core';
import {freezeTheatreMemoryBook} from './memory/theatre-freeze';
import {inheritArc} from './arc/state';
import {stamp,type Session,type Message,type RecordEntity,type WorldBook,type WorldEntry} from '../core/models';
import type {StringMacroState} from '../core/string-macros';
import {sessionMessages,sceneValid} from './continuity';
import {stateTranscript} from './state-evidence';
import {sourceMatches,validSources,remapAuxiliary} from './auxiliary/state';
import {hasUnresolvedPsychologyRecovery} from './psychology/runtime';
import {frozenMemory} from './memory/freeze';
import {activeSummaries} from './summarization';
import {replyCandidates,projectReplyCandidate} from './reply-candidates';
import {logicalIdentity} from './state-identity';

export interface BaseNode {atMessageId?:string;emptyNode?:boolean;candidateId?:string;expectedSessionRevision?:string;expectedMessageRevision?:string}
export interface ConversationBase {session:Session;records:RecordEntity[];report:string[];guards:{id:string;revision:string}[]}
/** Shared source of fixed state for message branches and custom stories. No host writes or global rewind. */
export function buildConversationBase(records:RecordEntity[],parent:Session,child:Session,node:BaseNode,mode:'transcript'|'evidence',legacyMacros?:StringMacroState):ConversationBase{
 if(node.expectedSessionRevision&&parent.revision!==node.expectedSessionRevision)throw Error('底本会话已变化，请重新选择');
 const original=sessionMessages(records.filter((r):r is Message=>r.kind==='message'),parent.id),at=node.emptyNode?-1:node.atMessageId?original.findIndex(m=>m.id===node.atMessageId):original.length-1;
 if(node.atMessageId&&at<0)throw Error('底本截止消息不存在');
 const actual=original[at];if(node.expectedMessageRevision&&actual?.revision!==node.expectedMessageRevision)throw Error('底本消息已变化，请重新选择');
 let selected=original.slice(0,at+1),selectedNode=actual,missingCandidate=false;
 if(node.candidateId){if(!actual||actual.role!=='assistant')throw Error('该底本节点没有回复版本');const candidate=replyCandidates(actual,parent,records).find(c=>c.identity.candidateId===node.candidateId);if(!candidate)throw Error('底本回复版本不存在');selectedNode=projectReplyCandidate(actual,candidate);selected=selected.map(m=>m.id===actual.id?selectedNode!:m);missingCandidate=candidate.availability!=='complete';}
 const projection=records.map(r=>r.id===selectedNode?.id?selectedNode!:r),prefix=[...(parent.stateBase?.evidence??[]),...selected],scopeRecords=projection.filter(r=>r.kind!=='message'||r.sessionId!==parent.id||selected.some(m=>m.id===r.id));
 const end=at===original.length-1&&(!node.candidateId||!actual||node.candidateId===logicalIdentity(actual).candidateId),report:string[]=[];let invalidHistory=false;let auxiliary:Session['auxiliary'],macros:StringMacroState|undefined;
 for(const message of [...selected].reverse()){
  if(!auxiliary){const manual=message.auxiliaryBaseline,candidate=manual&&sourceMatches(manual.anchor,message)?manual.state:message.auxiliary?.after;if(candidate&&validSources(candidate.sources,scopeRecords,parent.id))auxiliary=structuredClone(candidate);else if(message.auxiliaryBaseline||message.auxiliary)invalidHistory=true;}
  if(!macros){const manual=message.presetMacroBaseline,candidate=manual&&sourceMatches(manual.anchor,message)?manual.state:message.presetMacroReply?.after;if(candidate&&(!candidate.sources||validSources(candidate.sources,scopeRecords,parent.id)))macros=structuredClone(candidate);}
 }
 if(end&&!auxiliary&&parent.auxiliary&&validSources(parent.auxiliary.sources,scopeRecords,parent.id))auxiliary=structuredClone(parent.auxiliary);
 const currentMacros=parent.presetMacros??(legacyMacros&&(Object.keys(legacyMacros.variables).length||legacyMacros.applied.length)?legacyMacros:undefined);if(end&&!macros&&currentMacros&&(!currentMacros.sources||validSources(currentMacros.sources,scopeRecords,parent.id)))macros=structuredClone(currentMacros);
 const unresolvedPsychology=hasUnresolvedPsychologyRecovery(parent)&&!auxiliary?.psychology?.initialized;
 const legacyRoot=(s:Session,seen=new Set<string>()):boolean=>{if(seen.has(s.id))return false;seen.add(s.id);if(!s.conversationType)return true;const base=s.memorySnapshot?.base&&records.find((r):r is Session=>r.kind==='session'&&r.id===s.memorySnapshot!.base!.sessionId);return !!base&&legacyRoot(base,seen);};
 const memoryPending=parent.memorySnapshot?.state==='needs-recovery'&&!legacyRoot(parent);
 const parentCandidatePending=!!parent.candidateRecovery&&!(auxiliary&&(!currentMacros||macros)&&!invalidHistory);
 const inheritedPending=unresolvedPsychology||memoryPending||parentCandidatePending;
 const auxPending=missingCandidate||!!parent.candidateRecovery?.auxiliary&&parentCandidatePending||memoryPending;
 const macroPending=missingCandidate&&!!currentMacros||!!currentMacros&&!macros||!!(parent.sourceData as any)?.presetMacroRecovery&&!macros;
 const psychologyPending=unresolvedPsychology||!!parent.psychology?.enabled&&(missingCandidate||!!parent.candidateRecovery?.psychology&&parentCandidatePending);
 const pending=inheritedPending||invalidHistory||auxPending||macroPending||psychologyPending;
 if(!auxiliary&&(invalidHistory||unresolvedPsychology))auxiliary={version:1,local:{},message:{},sources:[],reason:'分支点历史变量来源失效，已清空；请核对并初始化分支变量。'};
 const nextCharacterStateConfig=parent.characterStateConfig?structuredClone(parent.characterStateConfig):undefined;
 let nextCharacterState:Session['characterState']=undefined;
 if(nextCharacterStateConfig){
  const normalizedCfg=normalizeCoreConfig(nextCharacterStateConfig);
  const lastSnap=[...selected].reverse().find(m=>!!m.characterStateSnapshot?.after);
  if(lastSnap?.characterStateSnapshot?.after)nextCharacterState=normalizeCoreState(lastSnap.characterStateSnapshot.after,normalizedCfg);
  else if(end&&parent.characterState)nextCharacterState=normalizeCoreState(parent.characterState,normalizedCfg);
  else{
   const firstAfterSnap=original.slice(at+1).find(m=>!!m.characterStateSnapshot?.before);
   nextCharacterState=firstAfterSnap?.characterStateSnapshot?.before
    ?normalizeCoreState(firstAfterSnap.characterStateSnapshot.before,normalizedCfg)
    :createInitialState(normalizedCfg);
  }
 }
 const nextSession:Session={...child,arc:undefined,lifecycle:undefined,conversationType:'theatre',mainlineEpoch:undefined,branchState:'active',autoSummary:!node.emptyNode,summaryEvery:parent.summaryEvery??20,autoSummaryStartAfter:undefined,memoryReadMode:'snapshot',memorySnapshot:frozenMemory(projection,parent,selectedNode?.id),psychology:parent.psychology?structuredClone(parent.psychology):undefined,characterStateConfig:nextCharacterStateConfig,characterState:nextCharacterState,auxiliary,presetMacros:macros,sceneState:mode==='transcript'&&parent.sceneState&&sceneValid(parent.sceneState,selected)?structuredClone(parent.sceneState):undefined};
 if(nextSession.memorySnapshot?.base&&selectedNode)Object.assign(nextSession.memorySnapshot.base,logicalIdentity(selectedNode));
 const evidenceMode=mode==='evidence',mapping=new Map<string,string>();
 for(const m of prefix)mapping.set(m.id,stamp('message').id);
 const copied=(evidenceMode?prefix:selected).map(m=>({...structuredClone(m),...stamp('message'),id:mapping.get(m.id)!,sessionId:child.id,kind:'message' as const,replyCandidates:evidenceMode?undefined:m.replyCandidates,characterStateSnapshot:evidenceMode?undefined:m.characterStateSnapshot,auxiliary:evidenceMode?undefined:m.auxiliary,auxiliaryBaseline:evidenceMode?undefined:m.auxiliaryBaseline,presetMacroReply:evidenceMode?undefined:m.presetMacroReply,presetMacroBaseline:evidenceMode?undefined:m.presetMacroBaseline,sourceData:{...(evidenceMode?{st:(m.sourceData as any)?.st?{swipe_id:(m.sourceData as any).st.swipe_id}:undefined}:m.sourceData as object??{}),memoryOriginId:(m.sourceData as any)?.memoryOriginId??m.id}}));
 if(mode==='transcript'&&parent.stateBase){nextSession.stateBase=structuredClone(parent.stateBase);nextSession.stateBase.evidence=nextSession.stateBase.evidence.map(m=>({...m,id:mapping.get(m.id)!,sessionId:child.id}));}
 if(evidenceMode)nextSession.stateBase={version:1,capturedAt:new Date().toISOString(),source:{sessionId:parent.id,revision:parent.revision,atMessageId:selectedNode?.id,...selectedNode?logicalIdentity(selectedNode):{}},evidence:copied,auxiliary:auxiliary?structuredClone(auxiliary):undefined,presetMacros:macros?structuredClone(macros):undefined,state:pending?'needs-recovery':'ready',reason:pending?'来源或历史快照待恢复':undefined};
 const books=records.filter((r):r is WorldBook=>r.kind==='worldBook'&&!r.deletedAt&&r.binding==='session'&&r.targetId===parent.id&&!r.historyForSessionId),bookMap=new Map(books.map(b=>[b.id,stamp('worldBook').id]));
 const entries=records.filter((r):r is WorldEntry=>r.kind==='worldEntry'&&!r.deletedAt&&!r.arcCompletionId&&!isArcCanonEntry(r)&&(bookMap.has(r.bookId??'')||r.sessionId===parent.id)&&r.bookId!==parent.historyBookId),entryMap=new Map(entries.map(e=>[e.id,stamp('worldEntry').id]));
 for(const [id,value] of [...bookMap,...entryMap])mapping.set(id,value);if(nextSession.sceneState)nextSession.sceneState.sources=nextSession.sceneState.sources.map(s=>({...s,id:mapping.get(s.id)!}));
 nextSession.worldIds=parent.worldIds?.map(id=>entryMap.get(id)??id);nextSession.worldBookIds=parent.worldBookIds?.filter(id=>id!==parent.historyBookId).map(id=>bookMap.get(id)??id);nextSession.historyBookId=undefined;
 const output:RecordEntity[]=[nextSession,...evidenceMode?[]:copied];
 for(const book of books)output.push({...book,...stamp('worldBook'),kind:'worldBook',id:bookMap.get(book.id)!,targetId:child.id});
 for(const entry of entries)output.push({...entry,...stamp('worldEntry'),kind:'worldEntry',id:entryMap.get(entry.id)!,bookId:bookMap.get(entry.bookId??'')??entry.bookId,sessionId:entry.sessionId?child.id:undefined});
 const summaryIdMap=new Map<string,string>(),copiedFloorById=new Map(copied.map((m,i)=>[m.id,i+1]));if(!evidenceMode)for(const summary of activeSummaries(records.filter((r):r is import('../core/models').Summary=>r.kind==='summary'&&r.sessionId===parent.id),selected)){const mappedSources=summary.sources.map(s=>({...s,id:mapping.get(s.id)!})),floors=mappedSources.map(s=>copiedFloorById.get(s.id)).filter((n):n is number=>n!==undefined);const copiedSummary={...summary,...stamp('summary'),kind:'summary' as const,sessionId:child.id,from:floors.length?Math.min(...floors):summary.from,to:floors.length?Math.max(...floors):summary.to,sources:mappedSources,memorySources:summary.memorySources?.map(s=>({...s,id:mapping.get(s.id)!,sessionId:child.id,mainlineEpoch:undefined})),supersedes:undefined};summaryIdMap.set(summary.id,copiedSummary.id);output.push(copiedSummary);}if(!evidenceMode&&copied.length>0){const lastCopied=copied[copied.length-1];nextSession.autoSummaryStartAfter={messageId:lastCopied.id,timestamp:lastCopied.createdAt??lastCopied.updatedAt};}output.push(...freezeTheatreMemoryBook(records,projection,parent,nextSession,mapping,summaryIdMap,node.emptyNode,evidenceMode,copiedFloorById));
 nextSession.sourceData={...(child.sourceData as object??{}),auxiliaryHistory:[],presetMacroHistory:[],auxiliaryBranchRecovery:psychologyPending||invalidHistory?{reason:'父底本或所选心理快照待恢复',atId:selectedNode?.id}:undefined,presetMacroRecovery:macroPending?{reason:'所选底本的ST宏快照待恢复',atId:selectedNode?.id}:undefined};
 nextSession.candidateRecovery=auxPending||macroPending||parentCandidatePending||missingCandidate?{messageId:selectedNode?.id??parent.id,candidateId:selectedNode?logicalIdentity(selectedNode).candidateId:'empty',reason:'固定底本存在未恢复来源或缺失快照',auxiliary:auxPending||inheritedPending,psychology:psychologyPending,macros:macroPending}:undefined;
 for(const record of output)remapAuxiliary(record,mapping);
 if (parent.arc && parent.conversationType && !parent.isGroup) {
  if (parent.stateBase?.state === 'needs-recovery' || parent.candidateRecovery || parent.memorySnapshot?.state === 'needs-recovery') {
   nextSession.arc = { ...structuredClone(parent.arc), events: [], processed: [], history: undefined, calls: 0, lastError: undefined, lastRun: undefined };
  } else {
   const rows = readConversationEvidence(projection, { characterId: parent.characterId, sessionId: parent.id });
   const anchor = rows.find(row => row.reference.messageId === selectedNode?.id);
   const cutoff = node.emptyNode ? 0 : anchor?.reference.storySequence
    ?? rows.filter(row => mapping.has(row.reference.messageId)).at(-1)?.reference.storySequence ?? 0;
   inheritArc(projection, parent, nextSession, mapping, cutoff);
   const [updatedChild,...archives] = completionUpdates([...records,...output],nextSession);
   Object.assign(nextSession,updatedChild);
   for(const item of archives){const idx=output.findIndex(r=>r.id===item.id);if(idx>=0)output[idx]=item;else output.push(item);}
  }
 }
 report.push('继承截止：'+(selectedNode?'第'+(at+1)+'楼 · '+selectedNode.text.split(/\r?\n/)[0].slice(0,40):'底本起点'),'记忆底本：'+(nextSession.memorySnapshot?.state==='ready'?'可用':'待恢复'),'辅助变量：'+(auxiliary?'已继承':'尚无历史状态'),'心理状态：'+(nextCharacterStateConfig?.enabled?'已按分支节点继承':auxiliary?.psychology?'已继承':parent.psychology?.enabled?'尚未初始化':'未启用'),'局部ST宏：'+(macros?'已继承':'尚无可用快照'),'全局值保持共享，不随底本回退','世界书按当前资料复制，不按楼层回溯其编辑历史',evidenceMode?'来源只保存为冻结证据，不作为聊天历史重复发送':'保留截止节点内的可见聊天历史');
 return {session:nextSession,records:output,report,guards:[parent,...selected].map(r=>({id:r.id,revision:r.id===selectedNode?.id?actual!.revision:r.revision}))};
}
