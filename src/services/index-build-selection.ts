import type {RecordEntity} from '../core/models';
import type {Repository} from '../data/repository';
import {DEFAULT_INDEX_REQUEST_BUDGET,previewIndexBuild,type IndexBuildOptions,type IndexSource,type RagConfig} from './rag';
export const INDEX_BUILD_PREFERENCES='indexBuildPreferences';
export interface IndexBuildSelection {mode:'knowledge'|'sessions'|'all';sessionIds:string[];maxRequests:number}
export const defaultIndexBuildSelection:IndexBuildSelection={mode:'knowledge',sessionIds:[],maxRequests:50};
export async function saveIndexBuildSelection(repository:Repository,selection:IndexBuildSelection){await repository.setSetting(INDEX_BUILD_PREFERENCES,indexBuildSelection(selection),false,true);}
export function indexBuildSelection(raw:unknown):IndexBuildSelection{
 if(!raw||typeof raw!=='object')return {...defaultIndexBuildSelection,sessionIds:[]};
 const value=raw as Partial<IndexBuildSelection>;
 const mode=value.mode==='knowledge'||value.mode==='sessions'||value.mode==='all'?value.mode:'knowledge';
 const sessionIds=Array.isArray(value.sessionIds)?[...new Set(value.sessionIds.filter((id):id is string=>typeof id==='string'&&id.length>0))]:[];
 const maxRequests=Number.isSafeInteger(value.maxRequests)&&value.maxRequests!>=1&&value.maxRequests!<=3000?value.maxRequests!:DEFAULT_INDEX_REQUEST_BUDGET;
 return {mode,sessionIds,maxRequests};
}
export function selectedIndexSourceIds(records:RecordEntity[],sources:IndexSource[],selection:IndexBuildSelection):string[]|undefined{
 if(selection.mode==='all')return undefined;
 const messages=new Map(records.flatMap(r=>r.kind==='message'&&!r.deletedAt?[[r.id,r.sessionId] as const]:[])),allowedSessions=new Set(selection.mode==='sessions'?selection.sessionIds:[]);
 return [...new Set(sources.filter(s=>{const id=s.sourceId??s.id,sessionId=messages.get(id);return !sessionId||allowedSessions.has(sessionId);}).map(s=>s.sourceId??s.id))];
}
export async function reviewSelectedIndexBuild(repository:Repository,config:RagConfig,sources:IndexSource[],onlySourceIds:string[],signal?:AbortSignal,maxRequests?:number,confirmFn?:(message:string)=>boolean):Promise<IndexBuildOptions|undefined>{
 const budget=maxRequests??indexBuildSelection(await repository.setting(INDEX_BUILD_PREFERENCES)).maxRequests;
 signal?.throwIfAborted();
 const preview=await previewIndexBuild(repository,config,sources,onlySourceIds,{maxRequests:budget});
 signal?.throwIfAborted();
 const message=`即将为所选范围建立/更新索引：共 ${preview.total} 段，可复用 ${preview.reused} 段，需新生成 ${preview.missing} 段；完成所选范围预计 ${preview.estimatedRequests} 次新增请求，本次最多 ${preview.requestsThisRun} 次（预算 ${preview.maxRequests} 次）。\n\n是否继续？`;
 const ask=confirmFn??(typeof confirm==='function'?confirm:undefined);
 if(ask&&!ask(message))return undefined;
 return {maxRequests:preview.maxRequests,expectedPreview:preview.signature};
}
