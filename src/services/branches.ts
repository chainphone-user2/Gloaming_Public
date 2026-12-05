import type {Repository} from '../data/repository';
import {stamp,type Message,type Session} from '../core/models';
import {sessionMessages} from './continuity';
import {buildConversationBase,type BaseNode} from './conversation-base';
import {loadMacroState} from './preset-macro-state';
/** Message branches and custom stories share the same fixed-state constructor. */
export async function branchSession(repository:Repository,session:Session,atId:string,title:string,node:Omit<BaseNode,'atMessageId'>={}){
 if(!title.trim())throw Error('请填写分支名称');
 const records=await repository.list(),live=records.find((r):r is Session=>r.kind==='session'&&r.id===session.id&&!r.deletedAt);
 if(!live||live.revision!==session.revision)throw Error('建立分支期间资料已变化，请重试');
 const macro=await loadMacroState(repository,session.id,'normal',true),child:Session={...session,...stamp('session'),kind:'session',title,branchOf:session.id,branchAt:atId};
 const frame=buildConversationBase(records,live,child,{...node,atMessageId:atId,expectedSessionRevision:session.revision},'transcript',macro.local.value);
 const guards=macro.local.storage?.legacy?[macro.local.storage.legacy]:[];
 await repository.command(current=>{for(const guard of frame.guards)if(current.find(r=>r.id===guard.id)?.revision!==guard.revision)throw Error('建立分支期间资料已变化，请重试');return frame.records;},{guards});
 return (await repository.list()).find((r):r is Session=>r.kind==='session'&&r.id===child.id)!;
}
