import {validateGenerationParameterLayer} from '../core/generation-parameters';
import {extendEvidenceMapping} from './state-evidence';
import {validatePsychologyRecord} from './psychology/validation';
import {validateAuxiliaryRecord,remapAuxiliary} from './auxiliary/state';
import {compactRecordSources} from './storage-compaction';
import {appendLog} from './app-log';
import {attachHistoryBook} from './history-book';
import {stamp,type Character,type Session,type Message} from '../core/models';import type {Repository} from '../data/repository';
export interface ImportedChat {header:Record<string,unknown>;messages:Record<string,any>[];warnings?:string[]}
export function parseChat(text:string):ImportedChat{
 const clean=text.replace(/^\uFEFF/,'');let raw:unknown;try{raw=JSON.parse(clean);}catch{try{raw=clean.split(/\r?\n/).filter(s=>s.trim()).map(s=>JSON.parse(s));}catch{throw Error('不是有效的ST JSON/JSONL文件，请保留原文件并检查JSON语法');}}
 const container=raw as any;const rows=Array.isArray(raw)?raw:Array.isArray(container?.chat)?container.chat:Array.isArray(container?.messages)?container.messages:container&&typeof container==='object'&&container.chat_metadata&&!('mes'in container)?[container]:null;if(!rows||rows.length>50000)throw Error('需要ST消息数组、chat/messages数组或原生JSONL，最多50000行');
 const first=rows[0],isHeader=first&&typeof first==='object'&&!('mes'in first)&&!('content'in first)&&!('text'in first)&&['chat_metadata','character_name','user_name','create_date'].some(key=>key in first),header=isHeader?first:container?.chat_metadata?{chat_metadata:container.chat_metadata}:{};const warnings:string[]=[];
 const messages=rows.slice(isHeader?1:0).map((row:any,index:number)=>{
  const object=row&&typeof row==='object'&&!Array.isArray(row)?row:{original_value:row};let content=object.mes??object.content??object.text;
  if(Array.isArray(content))content=content.filter(part=>typeof part?.text==='string').map(part=>part.text).join('\n');
  const explicit=object.role;const systemFlag=object.is_system===true||object.isSystem===true;const user=object.is_user??object.isUser;const speakerName=typeof object.name==='string'?object.name.trim():'';const isHiddenDialogue=systemFlag&&explicit!=='system'&&(user===true||user===false&&!!speakerName&&!['system','系统'].includes(speakerName.toLowerCase()));const system=explicit==='system'||systemFlag&&!isHiddenDialogue;const role=system?'system':user===true||explicit==='user'?'user':user===false||['assistant','model'].includes(explicit)?'assistant':undefined;
  const warning=typeof content!=='string'||!role?'第'+(index+1)+'条格式不完整，原始资料保留，默认不送入模型':undefined;if(warning)warnings.push(warning);
  return {...object,raw:structuredClone(row),text:typeof content==='string'?content:JSON.stringify(row),role:role??'system',hiddenByST:isHiddenDialogue,warning};
 });return {header:structuredClone(header),messages,warnings};
}
export interface ExportChatOptions {pureTextOnly?:boolean}
export function exportChat(session:Session,character:Character,messages:Message[],jsonl=true,options:ExportChatOptions={}){
 const ordered=messages.filter(m=>!m.deletedAt&&m.sessionId===session.id).sort((a,b)=>(a.createdAt??a.updatedAt).localeCompare(b.createdAt??b.updatedAt));
 if(options.pureTextOnly){
  const stored=session.sourceData as any;
  const header={user_name:session.userName||'User',character_name:character.name,create_date:stored?.stHeader?.create_date??session.updatedAt};
  const rows=[header,...ordered.filter(m=>!m.contextExcluded).map(message=>{
   const original=(message.sourceData as any)?.st;
   return {
    name:message.speakerName||(message.role==='user'?session.userName||'User':message.role==='system'?'系统':character.name),
    is_user:message.role==='user',
    is_system:message.role==='system',
    send_date:original?.send_date??message.createdAt??message.updatedAt,
    mes:message.text,
   };
  })];
  return jsonl?rows.map(row=>JSON.stringify(row)).join('\n'):JSON.stringify(rows,null,2);
 }
 const compactSession=compactRecordSources(session).record;
 const stored=compactSession.sourceData as any,header={...(stored?.stHeader??{}),user_name:compactSession.userName||'User',character_name:character.name,create_date:stored?.stHeader?.create_date??compactSession.updatedAt,chat_metadata:{...(stored?.stHeader?.chat_metadata??{}),narrative_workbench:{generationParameters:compactSession.generationParameters,title:compactSession.title,background:compactSession.background,sceneState:compactSession.sceneState,auxiliary:compactSession.auxiliary,presetMacros:compactSession.presetMacros,candidateRecovery:compactSession.candidateRecovery,stateBase:compactSession.stateBase,branchState:compactSession.branchState,lifecycle:compactSession.lifecycle,psychology:compactSession.psychology,memoryTransfer:compactSession.conversationType?{version:2,sourceType:compactSession.conversationType,containsNativeMemory:false,notice:'仅导出对话；人物记忆、固定底本和审核记录请使用应用备份。'}:undefined}}};
 const rows=[header,...ordered.map(rawMessage=>{
  const message=compactRecordSources(rawMessage).record;
  const original=(message.sourceData as any)?.st;if(message.contextExcluded&&original!==undefined)return original;
  const row={...(original&&typeof original==='object'?original:{}),name:message.speakerName||(message.role==='user'?compactSession.userName||'User':message.role==='system'?'系统':character.name),is_user:message.role==='user',is_system:message.role==='system',send_date:original?.send_date??message.createdAt??message.updatedAt,mes:message.text,extra:{...(original?.extra??{}),narrative_workbench:{identityVersion:1,speakerName:message.speakerName??null,replyIdentity:message.replyIdentity,presetMacroReply:message.presetMacroReply,presetMacroBaseline:message.presetMacroBaseline,replyCandidates:message.replyCandidates,replyDependencyInvalidated:message.replyDependencyInvalidated,specialMemorySnapshot:message.specialMemorySnapshot,specialMemory:message.specialMemory,memoryText:message.memoryText,incomplete:message.incomplete,auxiliary:message.auxiliary,psychologyReport:message.psychologyReport,characterStateSnapshot:message.characterStateSnapshot,auxiliaryBaseline:message.auxiliaryBaseline,id:message.id}}};
  if('isUser'in row)row.isUser=row.is_user;if('isSystem'in row)row.isSystem=row.is_system;if('role'in row)row.role=message.role;if('content'in row&&typeof row.content==='string')row.content=message.text;
  if(Array.isArray(row.swipes)){row.swipes=[...row.swipes];const index=Number.isInteger(row.swipe_id)&&row.swipe_id>=0?row.swipe_id:0;row.swipes[index]=message.text;}return row;
 })];return jsonl?rows.map(row=>JSON.stringify(row)).join('\n'):JSON.stringify(rows,null,2);
}
export async function importChat(repository:Repository,chat:ImportedChat,character:Character,title:string,worldBookIds:string[]=[]){
 const metadata=(chat.header.chat_metadata as any)?.narrative_workbench;const headerUserName=typeof chat.header.user_name==='string'&&chat.header.user_name.trim()&&chat.header.user_name.trim().toLowerCase()!=='unused'?chat.header.user_name.trim():undefined;const fallbackUserName=headerUserName??chat.messages.find(m=>m.role==='user'&&typeof (m.raw?.name??m.name)==='string'&&(m.raw?.name??m.name).trim()&&(m.raw?.name??m.name).trim().toLowerCase()!=='unused')?.name?.trim();const session:Session={...stamp('session'),kind:'session',characterId:character.id,title,background:typeof metadata?.background==='string'?metadata.background:'',userName:fallbackUserName,worldBookIds,sourceData:{stHeader:chat.header,importWarnings:[...(chat.warnings??[]),...(metadata?.memoryTransfer?['此ST对话不包含完整原生记忆；请使用应用备份恢复记忆，或明确分类后开始新的记忆记录。']:[])],memoryClassificationRequired:!!metadata?.memoryTransfer}};
 const messages:Message[]=chat.messages.map((normalized,index)=>{const row=normalized.raw??normalized,extra=row?.extra?.narrative_workbench;return {...stamp('message'),kind:'message',sessionId:session.id,role:normalized.role??(row.is_system?'system':row.is_user?'user':'assistant'),text:normalized.text??row.mes,createdAt:new Date(Date.UTC(2000,0,1)+index).toISOString(),sourceData:{st:row,originalTimestamp:row?.send_date},speakerName:extra?.identityVersion===1?(typeof extra.speakerName==='string'?extra.speakerName:undefined):typeof row?.name==='string'?row.name:undefined,replyCandidates:extra?.identityVersion===1?extra.replyCandidates:undefined,replyDependencyInvalidated:extra?.identityVersion===1?extra.replyDependencyInvalidated:undefined,replyIdentity:extra?.identityVersion===1?extra.replyIdentity:undefined,specialMemorySnapshot:extra?.identityVersion===1?extra.specialMemorySnapshot:undefined,specialMemory:extra?.specialMemory===true,memoryText:typeof extra?.memoryText==='string'?extra.memoryText:undefined,incomplete:extra?.incomplete===true,contextExcluded:!!normalized.warning||!!normalized.hiddenByST,importWarning:normalized.warning};});
 const mapping=new Map<string,string>();chat.messages.forEach((normalized,index)=>{const id=(normalized.raw??normalized)?.extra?.narrative_workbench?.id;if(typeof id==='string')mapping.set(id,messages[index].id);});
 if(metadata?.branchState!==undefined)session.branchState=metadata.branchState;if(metadata?.lifecycle)session.lifecycle=structuredClone(metadata.lifecycle);
 if(metadata?.stateBase)session.stateBase=structuredClone(metadata.stateBase);
 if(metadata?.candidateRecovery)session.candidateRecovery=structuredClone(metadata.candidateRecovery);
 if(metadata?.generationParameters!==undefined)session.generationParameters=validateGenerationParameterLayer(metadata.generationParameters);
 if(metadata?.presetMacros)session.presetMacros=structuredClone(metadata.presetMacros);
 if(metadata?.psychology)session.psychology=structuredClone(metadata.psychology);
 if(metadata?.auxiliary)session.auxiliary=structuredClone(metadata.auxiliary);
 messages.forEach((message,index)=>{const nw=(chat.messages[index].raw??chat.messages[index])?.extra?.narrative_workbench;const report=nw?.psychologyReport;if(report)message.psychologyReport=structuredClone(report);const charState=nw?.characterStateSnapshot;if(charState)message.characterStateSnapshot=structuredClone(charState);const macros=nw?.presetMacroReply;if(macros)message.presetMacroReply=structuredClone(macros);const macroBase=nw?.presetMacroBaseline;if(macroBase)message.presetMacroBaseline=structuredClone(macroBase);const a=nw?.auxiliary;if(a)message.auxiliary=structuredClone(a);const b=nw?.auxiliaryBaseline;if(b)message.auxiliaryBaseline=structuredClone(b);});
 mapping.set((metadata?.stateBase?.evidence?.[0]?.sessionId??session.id),session.id);extendEvidenceMapping([session],mapping);
 for(const record of [session,...messages]){remapAuxiliary(record,mapping);validateAuxiliaryRecord(record);validatePsychologyRecord(record);}
 const created=attachHistoryBook(session,character.name);await repository.putMany([created.book,compactRecordSources(created.session).record,...messages.map(m=>compactRecordSources(m).record)]);appendLog({level:'success',event:'chat.import',message:'ST 对话导入完成',sessionId:session.id,meta:{title,messages:messages.length,warnings:chat.warnings}});return (await repository.list()).find((record):record is Session=>record.kind==='session'&&record.id===session.id)!;
}
