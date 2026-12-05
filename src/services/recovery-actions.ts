import type {Repository} from '../data/repository';
import type {Message,Session} from '../core/models';
import {readTemplateSnapshot} from './auxiliary/read';
import {globalState,saveVariableBaseline,validSources} from './auxiliary/state';
import {sessionMessages} from './continuity';
import {loadMacroState,saveStringMacroBaseline} from './preset-macro-state';
import {savePsychologyBaseline} from './psychology/actions';
import {clearRecovery} from './state-recovery';

/** One-click explicit human confirmation across all pending or stale recovery domains (auxiliary / psychology / macros). */
export async function confirmAllRecoveryBaselines(
 repository:Repository,
 sessionId:string,
 reason='核对后确认沿用当前状态基线',
 options:{forceAuxiliary?:boolean}={},
):Promise<void>{
 const readLive=async()=>{
  const records=await repository.list();
  const live=records.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);
  if(!live)throw Error('会话已不存在');
  return {records,live};
 };
 let {records,live}=await readLive();
 const auxStale=Boolean(live.auxiliary&&!validSources(live.auxiliary.sources,records,live.id));
 if(live.candidateRecovery?.auxiliary||auxStale||(options.forceAuxiliary&&Boolean(live.auxiliary))){
  const global=globalState(records);
  const messages=sessionMessages(records.filter((r):r is Message=>r.kind==='message'&&!r.contextExcluded),live.id);
  const fallback=readTemplateSnapshot(live,messages,[]);
  await saveVariableBaseline(
   repository,
   live,
   live.auxiliary?.local??fallback.scopes?.local??{},
   live.auxiliary?.message??fallback.scopes?.message??{},
   global?.variables??{},
   global?.revision??null,
   reason,
  );
  ({records,live}=await readLive());
 }
 if(live.candidateRecovery?.psychology||(live.psychology?.enabled&&auxStale)){
  if(live.psychology?.enabled){
   await savePsychologyBaseline(repository,live,live.auxiliary?.message?.stat_data,reason);
  }else{
   await repository.command(all=>{
    const current=all.find((r):r is Session=>r.kind==='session'&&r.id===sessionId&&!r.deletedAt);
    if(!current)throw Error('会话已不存在');
    return [{...current,candidateRecovery:clearRecovery(current,'psychology')}];
   });
  }
  ({records,live}=await readLive());
 }
 const macroStale=Boolean(live.presetMacros?.sources&&!validSources(live.presetMacros.sources,records,live.id));
 if(live.candidateRecovery?.macros||macroStale){
  const macros=await loadMacroState(repository,live.id,'normal',true);
  await saveStringMacroBaseline(repository,live.id,macros,macros.local.value.variables,macros.global.value.variables,reason);
 }
}
